import { createHash, randomUUID } from 'node:crypto';
import TextOperation from 'ot/lib/text-operation.js';
const maxTextBytes = 4 * 1024 * 1024;
const digest = value => createHash('sha256').update(value).digest('hex');
const isRevision = value => Number.isSafeInteger(value) && value >= 0;

function problem(status, message, snapshot) {
  return Object.assign(new Error(message), { status, snapshot });
}

function decodeOperation(parts) {
  if (!Array.isArray(parts) || parts.length > 65_536) throw problem(400, '文本操作的格式或长度无效。');
  let insertedBytes = 0;
  for (const part of parts) {
    if (typeof part === 'string') {
      if (!part.length || part.includes('\0')) throw problem(400, '插入的内容应为非空文本。');
      insertedBytes += Buffer.byteLength(part);
      if (insertedBytes > maxTextBytes) throw problem(413, '单次编辑超过 4 MiB。');
    } else if (!Number.isSafeInteger(part) || part === 0 || Math.abs(part) > maxTextBytes) {
      throw problem(400, '文本操作包含无效的字符数量。');
    }
  }
  const operation = TextOperation.fromJSON(parts);
  if (operation.baseLength > maxTextBytes) throw problem(400, '文本操作的起始长度无效。');
  if (operation.targetLength > maxTextBytes) throw problem(413, '单个可编辑文本不能超过 4 MiB。');
  return operation;
}

function snapshot(doc, content) {
  return { epoch: doc.epoch, revision: doc.revision, content };
}

function canCatchUp(doc, epoch, revision) {
  return epoch === doc.epoch && isRevision(revision) && revision <= doc.revision &&
    revision >= doc.revision - doc.history.length;
}

function changesSince(doc, revision) {
  return doc.history.slice(doc.history.length - (doc.revision - revision));
}

/**
 * The caller serializes get/submit alongside its other file IO for each project.
 * Disk is authoritative. Eviction, external changes and restarts start a new epoch.
 */
export class Collaboration {
  constructor({ read, write, onCommit, maxHistory = 128, maxDocuments = 64,
    maxHistoryBytes = 1024 * 1024 }) {
    this.read = read;
    this.write = write;
    this.onCommit = onCommit;
    this.maxHistory = maxHistory;
    this.maxDocuments = maxDocuments;
    this.maxHistoryBytes = maxHistoryBytes;
    this.documents = new Map();
  }

  relocate(projectId, oldPath, newPath) {
    const key = projectId + '\0';
    const doc = this.documents.get(key + oldPath);
    this.documents.delete(key + oldPath);
    if (newPath) {
      this.documents.delete(key + newPath);
      if (doc) this.documents.set(key + newPath, doc);
    }
  }

  async load(projectId, path) {
    const content = await this.read(projectId, path);
    if (typeof content !== 'string') throw problem(415, '此文件不支持文本协作。');
    const hash = digest(content);
    const key = projectId + '\0' + path;
    let doc = this.documents.get(key);
    this.documents.delete(key);
    if (!doc || doc.hash !== hash) {
      doc = { epoch: randomUUID(), revision: 0, hash, history: [], historyBytes: 0,
        clientHeads: new Map(), writing: false };
    }
    this.documents.set(key, doc);
    // An in-flight write for another project keeps its epoch until it is committed.
    if (this.documents.size > this.maxDocuments) {
      for (const [otherKey, other] of this.documents) {
        if (other !== doc && !other.writing) this.documents.delete(otherKey);
        if (this.documents.size <= this.maxDocuments) break;
      }
    }
    return { doc, content };
  }

  async get(projectId, path, { epoch, revision } = {}) {
    const { doc, content } = await this.load(projectId, path);
    if (!canCatchUp(doc, epoch, revision)) return snapshot(doc, content);
    return { epoch, revision: doc.revision, operations: changesSince(doc, revision).map(r => r.entry) };
  }

  async submit(projectId, path, request, memberId = '') {
    const { epoch, revision, clientId, sequence, operation: wire } = request ?? {};
    if (typeof epoch !== 'string' || !isRevision(revision) ||
        typeof clientId !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(clientId) ||
        !Number.isSafeInteger(sequence) || sequence < 1) {
      throw problem(400, '协作版本或编辑编号无效。');
    }
    const incoming = decodeOperation(wire);
    const { doc, content } = await this.load(projectId, path);
    const conflict = message => problem(409, message, snapshot(doc, content));
    if (!canCatchUp(doc, epoch, revision)) throw conflict('共享文本已更新，请重新同步。');

    const backlog = changesSince(doc, revision);
    const entries = backlog.map(r => r.entry);
    const signature = digest(JSON.stringify([revision, incoming.toJSON()]));
    const session = memberId + '/' + clientId;
    if (sequence <= (doc.clientHeads.get(session) ?? 0)) {
      const previous = backlog.find(r => r.session === session && r.entry.sequence === sequence);
      if (previous?.signature !== signature) throw conflict('编辑编号已使用，请重新同步。');
      return { epoch, revision: doc.revision, operations: entries };
    }
    const baseLength = backlog.length ? backlog[0].operation.baseLength : content.length;
    if (incoming.baseLength !== baseLength) throw conflict('编辑的起始内容长度与版本不符。');
    let operation = incoming;
    for (const accepted of backlog) {
      // For concurrent insertions at the same position the committed text comes first.
      operation = TextOperation.transform(accepted.operation, operation)[1];
    }
    const updated = operation.apply(content);
    if (Buffer.byteLength(updated) > maxTextBytes) throw problem(413, '合并后文本超过 4 MiB。');
    if (!updated.isWellFormed()) throw conflict('合并会拆分一个 Unicode 字符，请重新同步。');

    doc.writing = true;
    try {
      if (updated !== content) await this.write(projectId, path, updated, content, operation.toJSON());
    } finally {
      doc.writing = false;
    }
    const entry = { revision: ++doc.revision, memberId, clientId, sequence, operation: operation.toJSON() };
    doc.hash = digest(updated);
    doc.clientHeads.set(session, sequence);
    const size = operation.ops.reduce((total, part) => total +
      (typeof part === 'string' ? 16 + part.length * 2 : 8), 256 + session.length * 2);
    doc.history.push({ operation, entry, session, signature, size });
    doc.historyBytes += size;
    while (doc.history.length > this.maxHistory || doc.historyBytes > this.maxHistoryBytes) {
      doc.historyBytes -= doc.history.shift().size;
    }
    // A request older than this window will already require a new snapshot. Its
    // original revision cannot be applied twice, even after its receipt is gone.
    if (doc.clientHeads.size > Math.max(128, this.maxHistory * 2)) {
      doc.clientHeads = new Map(doc.history.map(record => [record.session, record.entry.sequence]));
    }
    if (this.onCommit) {
      try { this.onCommit(projectId, path, { epoch, ...entry }); }
      catch (error) { console.error('协作通知发送失败', error); }
    }
    entries.push(entry);
    return { epoch, revision: doc.revision, operations: entries };
  }
}
