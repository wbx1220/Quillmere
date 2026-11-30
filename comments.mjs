import { createHash, randomUUID } from 'node:crypto';
import { open, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { mapRange } from './annotation-range.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const excerpt = text => text.length > 240 ? text.slice(0, 240) + '…' : text;
const fail = (status, message) => Object.assign(new Error(message), {status});
const splitSurrogate = (text, i) => i > 0 && /[\uD800-\uDBFF]/.test(text[i-1]) && /[\uDC00-\uDFFF]/.test(text[i] || '');
const writer = role => ['owner', 'editor', 'reviewer'].includes(role);
const commentBudget = 8 * 1024 * 1024;
const stagedBudget = 2 * commentBudget;

// The source and the discussions are distinct files. Stage both sets of anchor
// coordinates before a source write, then use its actual digest to select them.
// This also works after a failed write or a process restart.
function reconcile(doc, digest) {
  if (doc.next?.hash === digest) {
    const positions = new Map(doc.next.positions.map(({id, range}) => [id, range]));
    for (const thread of doc.threads) thread.range = positions.get(thread.id) ?? thread.range;
  } else if (doc.hash !== digest) {
    for (const thread of doc.threads) thread.range = {start:0, end:0, detached:true};
  }
  doc.hash = digest;
  delete doc.next;
}

function message(body, member, requestId) {
  if (typeof body !== 'string' || !body.trim() || body.length > 12000) {
    throw fail(400, '请填写 1 到 12000 个字符的评论。');
  }
  return {id:randomUUID(), requestId, author:{id:member.id, name:member.name}, at:Date.now(), body:body.trim()};
}

/** All calls for the same project must use the existing project edit queue. */
export class CommentStore {
  constructor({directory, getDocument}) {
    this.directory = directory;
    this.getDocument = getDocument;
  }
  filename(id) { return path.join(this.directory(id), 'comments.json'); }
  async read(id) {
    let file;
    try {
      file = await open(this.filename(id),'r');
      if ((await file.stat()).size > stagedBudget) throw fail(413, '评论文件超过 16 MiB，请从备份检查评论数据。');
      return JSON.parse(await file.readFile('utf8'));
    }
    catch (error) { if (error.code === 'ENOENT') return {files:[]}; throw error; }
    finally { await file?.close(); }
  }
  async write(id, book, limit = stagedBudget, dest = this.filename(id)) {
    const encoded = JSON.stringify(book);
    if (Buffer.byteLength(encoded) > limit) throw fail(413, limit === commentBudget ?
      '此项目的讨论已达到 8 MiB 上限。' : '评论锚点文件达到 16 MiB 上限。');
    const temp = dest + '.' + randomUUID();
    try {
      await writeFile(temp, encoded, {flag:'wx'});
      await rename(temp, dest);
    } finally { await rm(temp, {force:true}); }
  }
  async stageRelocation(id, oldPath, newPath, destination) {
    const book = await this.read(id);
    if (!book.files?.some(doc => doc.path === oldPath || doc.path === newPath)) return;
    const doc = book.files.find(item => item.path === oldPath);
    book.files = book.files.filter(item => item.path !== oldPath && item.path !== newPath);
    if (doc && newPath) book.files.push({...doc, path: newPath});
    await this.write(id, book, stagedBudget, destination);
  }
  async prepareWrite(id, filename, before, after, operation) {
    if (before === after) return;
    const book = await this.read(id);
    const doc = book.files.find(item => item.path === filename);
    if (!doc) return;
    reconcile(doc, hash(before));
    const positions = doc.threads.map(({id, range}) => ({
      id, range:range.detached ? range : mapRange(range.start, range.end, operation),
    }));
    doc.next = {hash:hash(after), positions};
    await this.write(id, book);
  }
  async state(id, filename) {
    const snap = await this.getDocument(id, filename, {});
    const book = await this.read(id);
    let doc = book.files.find(item => item.path === filename);
    if (doc) reconcile(doc, hash(snap.content));
    else {
      doc = {path:filename, hash:null, threads:[]};
      book.files.push(doc);
    }
    return {snap, book, doc};
  }
  result({doc, snap}) {
    return {path:doc.path, epoch:snap.epoch, revision:snap.revision, threads:doc.threads.map(thread => ({
      ...thread, currentQuote:thread.range.detached ? '' : excerpt(snap.content.slice(thread.range.start, thread.range.end)),
    }))};
  }
  async list(id, filename) {
    return this.result(await this.state(id, filename));
  }
  async selection(id, data, snap) {
    let {start, end} = data;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end ||
        !Number.isSafeInteger(data.revision) || data.revision < 0 || typeof data.epoch !== 'string') {
      throw fail(400, '请先选中要评论的文字。');
    }
    if (data.epoch !== snap.epoch || data.revision > snap.revision) throw fail(409, '文档版本已变，请重新选择原文。');
    if (snap.revision !== data.revision) {
      const delta = await this.getDocument(id, data.path, {epoch:data.epoch, revision:data.revision});
      if (!delta.operations) throw fail(409, '选区所在版本已过期，请重新选择原文。');
      for (const item of delta.operations) {
        const length = item.operation.reduce((n, part) => typeof part === 'number' ? n + Math.abs(part) : n, 0);
        if (end > length) throw fail(400, '选区超出文档范围。');
        const moved = mapRange(start, end, item.operation);
        if (moved.detached) throw fail(409, '选中的原文已删除，请重新选取。');
        ({start, end} = moved);
      }
    }
    if (end > snap.content.length || splitSurrogate(snap.content,start) || splitSurrogate(snap.content,end)) {
      throw fail(400, '选区超出文档范围或文字边界。');
    }
    const quote = excerpt(snap.content.slice(start,end));
    if (data.quote !== quote) throw fail(409, '选区内容已变，请重新选择原文。');
    return {range:{start, end, detached:false}, quote};
  }
  async change(id, data, member) {
    if (!writer(member?.role)) throw fail(403, '当前成员仅可阅读评论。');
    if (!data || typeof data.path !== 'string') throw fail(400, '请指定评论所属的文件。');
    const state = await this.state(id, data.path);
    const {snap, doc, book} = state;
    const {action, requestId} = data;
    if (action === 'create' || action === 'reply') {
      if (typeof requestId !== 'string' || !/^[\w-]{1,100}$/.test(requestId)) throw fail(400, '评论编号无效。');
      const duplicate = doc.threads.some(t => t.messages.some(m => m.requestId === requestId && m.author.id === member.id));
      if (duplicate) return this.result(state);
    }
    if (action === 'create') {
      const {range, quote} = await this.selection(id, data, snap);
      doc.threads.push({id:randomUUID(), range, quote, resolved:false, messages:[message(data.body, member, requestId)]});
    } else {
      const thread = doc.threads.find(t => t.id === data.threadId);
      if (!thread) throw fail(404, '评论不存在。');
      if (action === 'reply') {
        if (thread.resolved) throw fail(409, '请先重新打开已解决的评论。');
        thread.messages.push(message(data.body, member, requestId));
      } else if (action === 'resolve' || action === 'reopen') {
        if (member.role === 'reviewer' && thread.messages[0].author.id !== member.id) throw fail(403, '只能处理自己发起的评论。');
        thread.resolved = action === 'resolve';
      } else throw fail(400, '未知的评论操作。');
    }
    doc.hash ??= hash(snap.content);
    await this.write(id, book, action === 'create' || action === 'reply' ? commentBudget : stagedBudget);
    return this.result(state);
  }
}
