import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import TextOperation from 'ot/lib/text-operation.js';
import { mapRange } from './annotation-range.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const fail = (status, message) => Object.assign(new Error(message), { status });
const actors = new Set(['owner', 'editor', 'reviewer']);
const manager = role => role === 'owner' || role === 'editor';
const publicMember = ({ id, name }) => ({ id, name });
const filenameFor = (dir, filename) => path.join(dir, 'reviews-' + hash(filename) + '.json');
const copyText = value => typeof value === 'string' && value.isWellFormed() && !value.includes('\0');

function validChanges(data) {
  if (typeof data.requestId !== 'string' || !/^[\w-]{12,80}$/.test(data.requestId) ||
      !Array.isArray(data.edits) || !data.edits.length || data.edits.length > 512 ||
      typeof data.epoch !== 'string' || !Number.isSafeInteger(data.revision) || data.revision < 0) {
    throw fail(400, '修订需要有效的文件版本和增删范围。');
  }
  let last = -1, bytes = 0;
  return data.edits.map(edit => {
    const { start, end, removed, inserted } = edit || {};
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start <= last || start < 0 ||
        end < start || end > 4 * 1024 * 1024 || !copyText(removed) || !copyText(inserted) ||
        removed.length !== end - start || removed === inserted) throw fail(400, '修订范围或文字无效。');
    bytes += Buffer.byteLength(removed) + Buffer.byteLength(inserted);
    if (bytes > 256 * 1024) throw fail(413, '本次修订超过 256 KiB，请分段提交。');
    last = end;
    return { start, end, removed, inserted };
  });
}

function splitCharacter(text, at) {
  return at > 0 && /[\uD800-\uDBFF]/.test(text[at - 1]) && /[\uDC00-\uDFFF]/.test(text[at] || '');
}

function matches(item, text) {
  return item.start >= 0 && item.end <= text.length && !splitCharacter(text,item.start) &&
    !splitCharacter(text,item.end) && text.slice(item.start, item.end) === item.removed;
}

function moved(item, parts) {
  const { start, end, detached } = mapRange(item.start, item.end, parts);
  return { ...item, start, end, conflict: !!item.conflict || detached };
}

// The metadata written before the atomic source replacement describes both
// outcomes. On the next read, the digest of the actual file selects the result.
function resolveBook(record, digest) {
  if (!record) return { digest, items: [] };
  if (record.next?.digest === digest) return record.next;
  if (record.digest === digest) return { digest, items: record.items };
  return { digest, items: record.items.map(item =>
    item.status === 'pending' ? { ...item, conflict: true } : item) };
}

export class ReviewStore {
  constructor({directory, collaboration, writeJson}) {
    this.directory = directory;
    this.collaboration = collaboration;
    this.writeJson = writeJson;
    this.accepting = new Map();
  }

  filename(project, name) { return filenameFor(this.directory(project), name); }

  async read(file) {
    try { return JSON.parse(await readFile(file, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }

  async list(project, name) {
    const doc = await this.collaboration.get(project, name);
    const record = await this.read(this.filename(project, name));
    const book = resolveBook(record, hash(doc.content));
    return this.view(book, doc);
  }

  view(book, doc) {
    return {epoch:doc.epoch, revision:doc.revision, items:book.items
      .filter(item => item.status === 'pending')
      .map(({ requestId, signature, ...item }) => item)};
  }

  // Called on the same project queue for every source change, including an
  // accepted suggestion, before the replacement source file is published.
  async prepare(project, name, before, after, parts) {
    const file = this.filename(project, name);
    const record = await this.read(file);
    if (!record || before === after) return;
    const book = resolveBook(record, hash(before));
    if (!book.items.some(item => item.status === 'pending')) return;
    const accepted = this.accepting.get(file);
    const items = book.items.map(item => {
      if (item.status !== 'pending') return item;
      if (item.id === accepted?.id) return { ...item, status:'accepted', decidedBy:accepted.by };
      const next = moved(item, parts);
      next.conflict ||= !matches(next, after);
      return next;
    });
    await this.writeJson(file, { ...book, next:{ digest:hash(after), items } });
  }

  async mutate(project, member, data) {
    if (!data || typeof data.path !== 'string' || !data.path || typeof data.action !== 'string') {
      throw fail(400, '修订请求缺少文件或操作。');
    }
    if (!actors.has(member?.role) || (data.action !== 'suggest' && !manager(member.role))) {
      throw fail(403, '当前身份不能执行此修订操作。');
    }
    const name = data.path, file = this.filename(project, name);
    const doc = await this.collaboration.get(project, name);
    const book = resolveBook(await this.read(file), hash(doc.content));
    if (data.action === 'suggest') {
      const edits = validChanges(data);
      const signature = hash(JSON.stringify([data.epoch, data.revision, edits]));
      const previous = book.items.find(item => item.author.id === member.id && item.requestId === data.requestId);
      if (previous) {
        if (previous.signature !== signature) throw fail(409, '该修订编号已用于其他修改。');
        return this.view(book, doc);
      }
      const changes = await this.collaboration.get(project, name, { epoch:data.epoch, revision:data.revision });
      if (!changes.operations) throw fail(409, '起草时的文件版本已过期，请保留草稿并对照最新原文。');
      const sourceLength = changes.operations.length
        ? TextOperation.fromJSON(changes.operations[0].operation).baseLength : doc.content.length;
      const now = Date.now();
      for (let item of edits) {
        if (item.end > sourceLength) throw fail(400, '修订范围超出起草时的文件。');
        for (const entry of changes.operations) item = moved(item, entry.operation);
        if (item.conflict || !matches(item, doc.content)) {
          throw fail(409, '选中的原文在起草后已经改变，请对照原文调整草稿。');
        }
        book.items.push({ ...item, id:randomUUID(), status:'pending', conflict:false, createdAt:now,
          author:publicMember(member), requestId:data.requestId, signature });
      }
      if (JSON.stringify(book).length > 12 * 1024 * 1024) throw fail(413, '此文件的修订记录已超过容量。');
      await this.writeJson(file, book);
      return this.view(book, doc);
    }
    if (!['accept', 'reject'].includes(data.action)) throw fail(400, '未知修订操作。');
    const item = book.items.find(item => item.id === data.id);
    if (!item) throw fail(404, '找不到这条修订。');
    const status = data.action === 'accept' ? 'accepted' : 'rejected';
    if (item.status === status) return this.view(book, doc);
    if (item.status !== 'pending') throw fail(409, '这条修订已被处理。');
    if (status === 'rejected') {
      item.status = status; item.decidedBy = publicMember(member);
      await this.writeJson(file, book);
    } else {
      if (item.conflict || !matches(item, doc.content)) throw fail(409, '原文已变化，请拒绝此条并重新提出修订。');
      const op = new TextOperation().retain(item.start).delete(item.end - item.start)
        .insert(item.inserted).retain(doc.content.length - item.end);
      this.accepting.set(file, {id:item.id, by:publicMember(member)});
      try {
        await this.collaboration.submit(project, name, { ...doc, operation:op.toJSON(),
          clientId:'review-' + item.id, sequence:1 }, 'review-decision');
      } finally { this.accepting.delete(file); }
      // Checkpoint the published outcome. If this write fails, the earlier
      // two-digest record still makes a retry of the same decision idempotent.
      const applied = resolveBook(await this.read(file),hash(op.apply(doc.content)));
      await this.writeJson(file,applied);
    }
    return this.list(project, name);
  }
}
