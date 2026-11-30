import {resetHistory, transformHistory} from './edit-history.js';

const TextOperation = globalThis.ot.TextOperation;
export const sourceReadOnly = member => member?.role === 'reviewer' || member?.role === 'viewer';

// Use the original UTF-16 offsets on the wire. Textareas display CRLF as LF.
export function rawOffset(text, displayOffset) {
  if (!text.includes('\r')) return displayOffset;
  let raw = 0;
  for (let i = 0; i < displayOffset && raw < text.length; i++) {
    if (text[raw] === '\r' && text[raw + 1] === '\n') raw++;
    raw++;
  }
  return raw;
}
export function displayOffset(text, raw) {
  return text.slice(0, raw).replace(/\r\n/g, '\n').length;
}
function splitsPair(text, pos) {
  return pos > 0 && /[\uD800-\uDBFF]/.test(text[pos - 1]) && /[\uDC00-\uDFFF]/.test(text[pos] || '');
}
function changedRange(before, after, anchor) {
  let start = 0, left = before.length, right = after.length;
  // A repeated character on either side of a caret is otherwise ambiguous.
  const limit = Math.min(left, right, anchor?.[0] ?? Infinity);
  while (start < limit && before[start] === after[start]) start++;
  const endLimit = Math.max(start, anchor?.[1] ?? start);
  while (left > endLimit && right > start && before[left - 1] === after[right - 1]) { left--; right--; }
  // Backspace, forward delete and browser undo can extend outside the selection.
  while (start < left && start < right && before[start] === after[start]) start++;
  if (splitsPair(before, start) || splitsPair(after, start)) start--;
  if (splitsPair(before, left) || splitsPair(after, right)) { left++; right++; }
  return [start, left, right];
}
export function inputOperation(before, displayed, anchor, defaultLineEnding = '\n') {
  const normalized = before.replace(/\r\n?/g, '\n');
  if (normalized === displayed) return new TextOperation().retain(before.length);
  const [start, end, insertedEnd] = changedRange(normalized, displayed, anchor);
  const first = rawOffset(before, start), last = rawOffset(before, end);
  const lineEnding = before.match(/\r\n|\r|\n/)?.[0] ?? defaultLineEnding;
  const inserted = displayed.slice(start, insertedEnd).replace(/\n/g, () => lineEnding);
  return new TextOperation().retain(first).delete(last - first).insert(inserted).retain(before.length - last);
}
function replacement(before, after) {
  const [start, end, insertedEnd] = changedRange(before, after);
  return new TextOperation().retain(start).delete(end - start).insert(after.slice(start, insertedEnd)).retain(before.length - end);
}
export function transformOffset(position, op, afterInsertion = true) {
  let source = 0, result = 0;
  for (const item of op.ops) {
    if (typeof item === 'string') {
      if (source < position || source === position && afterInsertion) result += item.length;
    } else if (item > 0) {
      if (position < source + item) return result + position - source;
      source += item; result += item;
    } else {
      if (position < source - item) return result;
      source -= item;
    }
  }
  return result;
}
function clientId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = bytes[6] & 15 | 64; bytes[8] = bytes[8] & 63 | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2,'0')).join('');
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join('-');
}

export function createCollaboration({base, api, guest, me, findFile, onRemote, onState, onMetadata, onPresence, onAccess}) {
  const id = clientId(), docs = new Map();
  let sequence = 0, stopped = false, revoked = false;
  let connection = 'connecting', count = 0, checkingAccess = false;
  const stream = new EventSource(base + '/events?clientId=' + id);
  function changed() { if (!stopped) onState({connection, count, revoked}); }
  function setAccess(next) {
    if (!next || stopped || revoked) return;
    me = next;
    const readOnly = sourceReadOnly(me);
    for (const doc of docs.values()) {
      const file = doc.file;
      file.readOnly = readOnly;
      if (readOnly && dirty(file)) {
        // A POST might already have reached the server. Preserve the local
        // document separately and get an authoritative snapshot for viewing.
        file.permissionDraft = file.content;
        doc.accessRevision++;
        doc.pending = doc.buffer = null;
        doc.conflict = file.conflict = false;
        resetHistory(file);
        file.collabReady = false;
        doc.pull = true;
        schedule(doc,0);
      }
    }
    onAccess?.(me);
    changed();
  }
  function dirty(file) {
    const doc = docs.get(file?.path);
    return Boolean(doc && (doc.pending || doc.buffer || doc.conflict)) || file?.content !== file?.saved;
  }
  function revoke() {
    if (revoked || stopped) return;
    revoked = true; connection = 'revoked'; stream.close();
    for (const doc of docs.values()) clearTimeout(doc.timer);
    changed();
  }
  function updateContent(file, op) {
    if (op.isNoop()) return;
    const previous = file.content;
    file.content = op.apply(previous);
    transformHistory(file, op);
    onRemote(file, previous, op);
  }
  function snapshot(doc, next, discard = false) {
    const {file} = doc;
    // When the operation log is missing, identical text can still have a
    // different author. A whole-document diff cannot reconstruct authorship.
    if (discard || file.collabReady && (doc.epoch !== next.epoch || doc.revision !== next.revision)) resetHistory(file);
    if (!discard && (doc.pending || doc.buffer) && file.content !== next.content) {
      // History may have lost our acknowledgement. Only an unchanged base is
      // safe to replay without asking the author to recover their local text.
      if (doc.pending || file.saved !== next.content) {
        doc.conflict = file.conflict = true; return;
      }
    } else {
      updateContent(file, replacement(file.content, next.content));
      doc.buffer = null;
    }
    doc.pending = null; doc.conflict = file.conflict = false;
    file.saved = next.content; doc.epoch = next.epoch; doc.revision = next.revision;
    file.collabReady = true;
  }
  function consume(doc, data) {
    if (typeof data.content === 'string') { snapshot(doc, data); return; }
    if (data.epoch !== doc.epoch) throw new Error('文件版本已更换，需要重新同步');
    const {file} = doc;
    for (const entry of data.operations) {
      if (entry.revision <= doc.revision) continue;
      if (entry.revision !== doc.revision + 1) throw new Error('同步记录不连续');
      let visible = TextOperation.fromJSON(entry.operation);
      const nextBase = visible.apply(file.saved);
      if (entry.clientId === id && (!entry.memberId || entry.memberId === me?.id) &&
          entry.sequence === doc.pending?.request.sequence) {
        if (!visible.equals(doc.pending.op)) throw new Error('服务器确认的修改与本地记录不一致');
        doc.pending = null;
      } else {
        let pending = doc.pending?.op, buffer = doc.buffer;
        if (pending) [visible,pending] = TextOperation.transform(visible,pending);
        if (buffer) [visible,buffer] = TextOperation.transform(visible,buffer);
        updateContent(file, visible);
        if (doc.pending) doc.pending.op = pending;
        doc.buffer = buffer;
      }
      doc.revision = entry.revision; file.saved = nextBase;
    }
  }
  function schedule(doc, delay = 100) {
    clearTimeout(doc.timer);
    if (stopped || revoked || doc.detached || doc.conflict || doc.file.composing) return;
    doc.timer = setTimeout(() => { void pump(doc).catch(() => {}); }, delay);
  }
  async function work(doc) {
    while (!stopped && !revoked && !doc.detached && !doc.conflict && !doc.file.composing) {
      const {file} = doc;
      const accessRevision = doc.accessRevision;
      let data;
      try {
        if (doc.pull || !file.collabReady) {
          doc.pull = false;
          const query = new URLSearchParams({path:file.path});
          if (file.collabReady) { query.set('epoch',doc.epoch); query.set('revision',doc.revision); }
          data = await api(base + '/document?' + query);
        } else {
          if (sourceReadOnly(me)) break;
          if (!doc.pending) {
            if (!doc.buffer || doc.buffer.isNoop()) { doc.buffer = null; break; }
            const op = doc.buffer;
            const request = {path:file.path, epoch:doc.epoch, revision:doc.revision, clientId:id, sequence:++sequence, operation:op.toJSON()};
            doc.pending = {op,request}; doc.buffer = null;
          }
          // Keep the original wire operation across reconnects, even if its
          // local representation has since been transformed by a remote edit.
          data = await api(base + '/ops', 'POST', doc.pending.request);
        }
      } catch (error) {
        if (stopped || revoked || doc.detached) return;
        if (doc.accessRevision !== accessRevision) continue;
        if (guest && error.code === 'READ_ONLY') {
          setAccess(error.me || {...me, role:'viewer'});
          continue;
        }
        if (error.status === 404) {
          // The file can disappear while an operation or snapshot is in flight.
          // Refresh the tree before deciding whether the invitation itself expired.
          if (guest) {
            try { await api(base); }
            catch (probe) { if ([401,403,404,410].includes(probe.status)) { revoke(); throw probe; } }
          }
          doc.error = error.message; doc.pull = true;
          onMetadata('files', {}); schedule(doc,2000); throw error;
        }
        if (guest && [401,403,410].includes(error.status)) { revoke(); throw error; }
        if (error.status === 409 && error.snapshot) {
          if (!file.composing) snapshot(doc, error.snapshot);
          else doc.pull = true;
          if (!doc.conflict && !file.composing) continue;
        } else if (error.status >= 400 && error.status < 500 && doc.pending) {
          doc.conflict = file.conflict = true;
        } else {
          doc.pull = true; schedule(doc, 2000);
        }
        doc.error = error.message; throw error;
      }
      if (stopped || revoked || doc.detached) return;
      if (doc.accessRevision !== accessRevision) continue;
      if (file.composing) { doc.pull = true; break; }
      try { consume(doc, data); }
      catch (error) {
        doc.conflict = file.conflict = true; doc.error = error.message; throw error;
      }
      doc.error = ''; changed();
    }
  }
  function pump(doc) {
    if (!doc.running) {
      doc.running = work(doc).finally(() => { doc.running = null; changed(); });
    }
    return doc.running;
  }
  function watch(file) {
    let doc = docs.get(file.path);
    if (!doc) {
      if (me) file.readOnly = sourceReadOnly(me);
      doc = {file, revision:0, accessRevision:0, pull:true}; docs.set(file.path,doc);
      schedule(doc, 0);
    }
    return doc;
  }
  stream.addEventListener('operation', event => {
    const {path,revision,epoch} = JSON.parse(event.data);
    const file = findFile(path);
    if (typeof file?.content !== 'string') return;
    const doc = watch(file);
    if (epoch === doc.epoch && revision <= doc.revision) return;
    doc.pull = true; schedule(doc, 0);
  });
  stream.addEventListener('sync', event => {
    setAccess(JSON.parse(event.data).me);
    connection = 'online'; changed();
    for (const doc of docs.values()) { doc.pull = true; schedule(doc, 0); }
    onMetadata('sync');
  });
  stream.addEventListener('access', event => setAccess(JSON.parse(event.data).me));
  stream.addEventListener('presence', event => {
    const payload = JSON.parse(event.data); count = payload.count;
    onPresence?.(payload); changed();
  });
  stream.addEventListener('revoked', revoke);
  for (const type of ['pdf','files','comments','reviews','project-name']) stream.addEventListener(type, event => onMetadata(type, JSON.parse(event.data)));
  stream.onerror = async () => {
    if (stopped || revoked) return;
    connection = 'offline'; changed();
    if (!guest || checkingAccess) return;
    checkingAccess = true;
    try { await api(base); }
    catch (error) { if ([401,403,404,410].includes(error.status)) revoke(); }
    finally { checkingAccess = false; }
  };
  return {
    id, watch, dirty, setAccess,
    forget(file) {
      const doc = docs.get(file.path);
      if (!doc) return;
      doc.detached = true; clearTimeout(doc.timer);
      docs.delete(file.path);
    },
    cursorVersion(file) {
      const doc = docs.get(file?.path);
      if (connection !== 'online' || !doc?.file.collabReady || doc.conflict || file.composing || doc.pending || doc.buffer) return null;
      return {epoch:doc.epoch, revision:doc.revision};
    },
    cursorOffset(file, cursor) {
      const doc = docs.get(file?.path);
      if (connection !== 'online' || !doc?.file.collabReady || doc.conflict || file.composing || !cursor ||
          cursor.path !== file.path || doc.epoch !== cursor.epoch || doc.revision !== cursor.revision ||
          !Number.isSafeInteger(cursor.offset) || cursor.offset < 0 || cursor.offset > file.saved.length) return null;
      let offset = cursor.offset;
      if (doc.pending) offset = transformOffset(offset,doc.pending.op);
      if (doc.buffer) offset = transformOffset(offset,doc.buffer);
      return offset;
    },
    local(file, op) {
      const doc = watch(file);
      doc.buffer = doc.buffer ? doc.buffer.compose(op) : op;
      if (doc.buffer.isNoop()) doc.buffer = null;
      if (sourceReadOnly(me)) { setAccess(me); return; }
      schedule(doc); changed();
    },
    compositionEnd(file) { const doc = docs.get(file.path); if (doc) schedule(doc,0); },
    async flush(file) {
      const queue = file ? [docs.get(file.path)].filter(Boolean) : docs.values();
      for (const doc of queue) {
        while (!doc.detached && dirty(doc.file)) {
          if (sourceReadOnly(me)) break;
          if (revoked) throw new Error('邀请已撤销，请下载本地草稿');
          if (doc.conflict) throw new Error('请先处理文件的本地草稿：' + doc.file.path);
          if (doc.file.composing) throw new Error('请先完成当前输入');
          await pump(doc);
        }
      }
    },
    async useLatest(file) {
      const doc = docs.get(file.path);
      if (!doc?.conflict || revoked) return;
      const next = await api(base + '/document?' + new URLSearchParams({path:file.path}));
      if (stopped || revoked) return;
      snapshot(doc,next,true); doc.error = ''; doc.pull = true; schedule(doc,0); changed();
    },
    error(file) { return docs.get(file?.path)?.error; },
    close() {
      stopped = true; stream.close();
      for (const doc of docs.values()) clearTimeout(doc.timer);
    },
  };
}
