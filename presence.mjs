import TextOperation from 'ot/lib/text-operation.js';

const maxOffset = 4 * 1024 * 1024;
const fail = (status, message) => Object.assign(new Error(message), {status});

export function roster(clients) {
  const peers = new Map();
  for (const client of clients || []) {
    const {id, name, role} = client.member;
    const key = id + '/' + client.clientId;
    peers.set(key, {clientId:client.clientId, member:{id, name, role}, cursor:client.cursor || null});
  }
  return {count:peers.size, peers:[...peers.values()]};
}

// Keep a position on the far side of insertions at its boundary, as in the editor.
function advance(offset, operation) {
  let remaining = offset, position = 0;
  for (const part of operation.ops) {
    if (typeof part === 'string') position += part.length;
    else if (part < 0) {
      if (remaining < -part) return position;
      remaining += part;
    } else {
      if (remaining < part) return position + remaining;
      remaining -= part;
      position += part;
    }
  }
  return position;
}

export async function updateCursor(clients, memberId, data, getDocument) {
  const sessions = [...(clients || [])].filter(c => c.member.id === memberId && c.clientId === data?.clientId);
  if (!sessions.length) throw fail(409, '请在编辑器连接后更新光标。');
  if (data.cursor === null) {
    for (const client of sessions) client.cursor = null;
    return;
  }
  const {path, epoch, revision, offset} = data.cursor || {};
  if (typeof path !== 'string' || !path || typeof epoch !== 'string' || !epoch ||
      !Number.isSafeInteger(revision) || revision < 0 ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > maxOffset) {
    throw fail(400, '无效的光标位置。');
  }
  const latest = await getDocument(path, {});
  if (latest.epoch !== epoch || revision > latest.revision) throw fail(409, '光标对应的文件版本已变更。');
  let position = offset;
  if (revision < latest.revision) {
    const delta = await getDocument(path, {epoch, revision});
    if (!delta.operations) throw fail(409, '请在文档同步后更新光标。');
    for (const entry of delta.operations) {
      const op = TextOperation.fromJSON(entry.operation);
      if (position > op.baseLength) throw fail(400, '光标超出文件范围。');
      position = advance(position, op);
    }
  }
  if (position > latest.content.length) throw fail(400, '光标超出文件范围。');
  for (const client of sessions) client.cursor = {path, epoch, revision:latest.revision, offset:position};
}

// Called after a durable text commit and before any subsequent cursor updates.
export function advanceCursors(clients, path, entry) {
  let operation, changed = false;
  for (const client of clients || []) {
    const cursor = client.cursor;
    if (cursor?.path !== path) continue;
    changed = true;
    if (cursor.epoch !== entry.epoch || cursor.revision !== entry.revision - 1) {
      client.cursor = null;
      continue;
    }
    operation ??= TextOperation.fromJSON(entry.operation);
    client.cursor = {...cursor, revision:entry.revision, offset:advance(cursor.offset, operation)};
  }
  return changed;
}
