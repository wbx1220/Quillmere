import {displayOffset, inputOperation} from './collab-client.js';
import {icon} from './icons.js';
import {indexText, scrollToSource} from './source-layout.js';

const canSuggest = role => ['owner','editor','reviewer'].includes(role);
const canDecide = role => role === 'owner' || role === 'editor';
const makeId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,'0')).join('');

export function reviewEdits(base, operation) {
  let pos = 0, change = null;
  const edits = [];
  function finish() {
    if (change && change.removed !== change.inserted) edits.push(change);
    change = null;
  }
  for (const part of operation.ops) {
    if (typeof part === 'number' && part > 0) {
      finish(); pos += part; continue;
    }
    change ??= {start:pos, end:pos, removed:'', inserted:''};
    if (typeof part === 'string') change.inserted += part;
    else { change.end = pos - part; change.removed += base.slice(pos,change.end); pos -= part; }
  }
  finish(); return edits;
}

const element = (tag, text) => {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  return el;
};
function markedSource(source, items) {
  const points = new Map();
  function at(pos) {
    if (!points.has(pos)) points.set(pos, {start:[],end:[],insert:[]});
    return points.get(pos);
  }
  for (const item of items) {
    if (item.conflict || item.end > source.length || source.slice(item.start,item.end) !== item.removed) continue;
    if (item.removed) { at(item.start).start.push(item); at(item.end).end.push(item); }
    if (item.inserted) at(item.start).insert.push(item);
  }
  at(0); at(source.length);
  const output = document.createDocumentFragment(), active = new Set();
  let previous = 0;
  for (const pos of [...points.keys()].sort((a,b) => a-b)) {
    const text = source.slice(previous,pos);
    if (text) {
      if (!active.size) output.append(text);
      else {
        const del = element('del',text);
        del.title = [...active].map(item => item.author.name).join('、');
        output.append(del);
      }
    }
    const event = points.get(pos);
    for (const item of event.end) active.delete(item);
    for (const item of event.insert) {
      const ins = element('ins',item.inserted);
      ins.title = item.author.name; output.append(element('small',item.author.name),ins);
    }
    for (const item of event.start) {
      if (!item.inserted) output.append(element('small',item.author.name));
      active.add(item);
    }
    previous = pos;
  }
  return output;
}
function button(text, action) {
  const el = element('button', text);
  el.type = 'button'; el.dataset.action = action; return el;
}

export function createReviewPanel({root,source,getFile,getMember,getVersion,api,report}) {
  root.innerHTML = `<div class="review-heading"><h3>修订</h3>
    <button id="review-mode" type="button">进入修订模式</button>
    <button id="review-show-marks" type="button">查看增删标记</button>
    <button id="review-submit" type="button" hidden>提交修订</button>
    <button id="review-close" type="button" aria-label="收起修订面板" title="收起修订面板"></button></div>
    <div id="review-status" role="status"></div>
    <div id="review-recovery" hidden><button type="button" id="review-download">下载修订草稿</button>
    <button type="button" id="review-restart">下载草稿并载入最新原文</button></div>
    <div id="review-changes"></div>`;
  const find = sel => root.querySelector(sel), changes = find('#review-changes');
  find('#review-close').append(icon('x'));
  const mode = find('#review-mode'), submit = find('#review-submit'), status = find('#review-status');
  const draftInput = document.createElement('textarea');
  draftInput.id = 'review-source'; draftInput.className = 'source-input review-source';
  draftInput.setAttribute('aria-label','审阅模式 LaTeX 源码');
  draftInput.wrap = source.wrap; draftInput.spellcheck = false; draftInput.autocapitalize = 'off';
  draftInput.hidden = true; source.after(draftInput);
  const markup = element('pre');
  markup.id = 'review-markup'; markup.hidden = true; markup.tabIndex = 0;
  markup.setAttribute('aria-label','带作者标记的原文和修订');
  source.after(markup);
  const drafts = new Map();
  let file = null, role, drafting = false, expanded = false, querying = '', request = 0;
  let results = null, busy = false, closed = false, anchor = null, message = '', composing = false;
  let showMarks = false, drawnResult, drawnText;
  const dirty = state => !!state && !state.operation.isNoop();
  const hasDraft = () => [...drafts.values()].some(dirty);

  function newDraft() {
    const version = getVersion(file);
    if (!version) return null;
    const state = { ...version, base:file.content, current:file.content,
      operation:new globalThis.ot.TextOperation().retain(file.content.length), requestId:makeId() };
    drafts.set(file.path, state);
    return state;
  }

  function currentDraft() {
    if (!file) return null;
    const saved = drafts.get(file.path);
    const version = getVersion(file);
    if (dirty(saved) || saved && version?.epoch === saved.epoch && version.revision === saved.revision) return saved;
    return newDraft();
  }

  function renderInput() {
    const show = drafting && !!file && canSuggest(role);
    draftInput.hidden = !show;
    const marks = showMarks && !show && !!file;
    markup.hidden = !marks;
    if (marks && (drawnResult !== results || drawnText !== file.content)) {
      const version = getVersion(file);
      const items = version?.epoch === results?.epoch && version?.revision === results?.revision ? results?.items : [];
      markup.replaceChildren(markedSource(file.content,items || []));
      indexText(markup, markup.textContent);
      drawnText = file.content; drawnResult = results;
    }
    // Hide the canonical text from keyboard navigation while editing a draft.
    if (show || marks) source.setAttribute('inert',''); else source.removeAttribute('inert');
    if (show) {
      const state = currentDraft();
      draftInput.readOnly = !state || busy || !!state.retry;
      if (state && draftInput.value !== state.current.replace(/\r\n?/g,'\n')) {
        const start = draftInput.selectionStart, end = draftInput.selectionEnd;
        draftInput.value = state.current;
        draftInput.setSelectionRange(start,end);
      }
    }
    root.hidden = !file || !expanded;
    document.getElementById('review-open').setAttribute('aria-expanded',String(!root.hidden));
    source.dispatchEvent(new Event('reviewlayout', {bubbles:true}));
    mode.hidden = !canSuggest(role); mode.disabled = busy;
    mode.textContent = show ? '查看原文' : '进入修订模式';
    mode.setAttribute('aria-pressed', String(show));
    find('#review-show-marks').textContent = marks ? '查看原文' : '查看增删标记';
    find('#review-show-marks').disabled = busy;
    find('#review-show-marks').setAttribute('aria-pressed', String(marks));
    const state = file && drafts.get(file.path);
    submit.hidden = !show;
    submit.textContent = state?.retry ? '重试提交' : '提交修订';
    submit.disabled = busy || composing || !dirty(state);
    find('#review-recovery').hidden = !dirty(state);
    find('#review-restart').hidden = !dirty(state) || !canSuggest(role);
    status.textContent = message || (show && dirty(state) ? '修订草稿待提交。' : '');
  }

  function original() {
    if (!draftInput.hidden && file) {
      const state = drafts.get(file.path);
      if (!dirty(state)) {
        source.setSelectionRange(draftInput.selectionStart,draftInput.selectionEnd,draftInput.selectionDirection);
        source.scrollTop = draftInput.scrollTop; source.scrollLeft = draftInput.scrollLeft;
      }
    }
    drafting = false; showMarks = false; renderInput();
  }

  function locate(item) {
    if (!file || !results || item.conflict) return;
    const version = getVersion(file);
    if (!version || version.epoch !== results.epoch || version.revision !== results.revision) {
      message = '正文正在同步，请稍后定位。'; renderInput(); return;
    }
    original();
    const start = displayOffset(file.content,item.start), end = displayOffset(file.content,item.end);
    source.focus(); source.setSelectionRange(start,end);
    scrollToSource(source,start);
    source.dispatchEvent(new Event('select'));
  }

  function drawList() {
    if (!file || !results) { changes.replaceChildren(); return; }
    const output = document.createDocumentFragment();
    for (const item of results.items) {
      const row = element('article'), header = element('div');
      row.dataset.reviewId = item.id; header.className = 'review-item-header';
      header.append(element('strong',item.author.name));
      const jump = button(item.conflict ? '原文已变化' : '定位原文','locate');
      jump.disabled = !!item.conflict; jump.onclick = () => locate(item); header.append(jump);
      row.append(header);
      if (item.removed) {
        const line = element('div'); line.className = 'review-line review-removed';
        line.append(element('span','删除'), element('del',item.removed)); row.append(line);
      }
      if (item.inserted) {
        const line = element('div'); line.className = 'review-line review-inserted';
        line.append(element('span','新增'), element('ins',item.inserted)); row.append(line);
      }
      if (canDecide(role)) {
        const actions = element('div'); actions.className = 'review-actions';
        for (const [action,text] of [['accept','接受'],['reject','拒绝']]) {
          const el = button(text,action); el.disabled = busy || action === 'accept' && item.conflict;
          el.onclick = () => void decide(item.id,action); actions.append(el);
        }
        row.append(actions);
      }
      output.append(row);
    }
    if (!results.items.length) output.append(element('p','本文件暂无待处理修订。'));
    changes.replaceChildren(output);
  }

  async function load(path, key) {
    const serial = ++request;
    try {
      const result = await api('GET',path);
      if (closed || serial !== request || file?.path !== path) return;
      results = result; drawList(); renderInput();
    } catch (error) {
      if (closed || serial !== request || file?.path !== path) return;
      if (querying === key) querying = '';
      if (expanded) { message = error.message; renderInput(); }
    }
  }
  function refresh(force = false) {
    if (closed) return;
    const next = getFile(), nextRole = getMember()?.role;
    if (next !== file) {
      file = next; results = null; querying = ''; message = ''; request++; anchor = null;
      composing = false; drawnText = undefined; changes.replaceChildren();
    }
    if (nextRole !== role) {
      role = nextRole;
      if (role === 'reviewer') { expanded = true; drafting = true; }
      else if (!canSuggest(role)) drafting = false;
      drawList();
    }
    renderInput();
    if (!file || !role || !expanded) return;
    const version = getVersion(file);
    const key = JSON.stringify([file.path, version?.epoch, version?.revision]);
    if (force || key !== querying) { querying = key; void load(file.path,key); }
  }

  async function decide(id,action) {
    if (busy || !file || !canDecide(role)) return;
    const path = file.path;
    busy = true; renderInput(); drawList();
    try {
      await api('POST',{path,id,action});
      if (file?.path === path) message = action === 'accept' ? '已接受修订。' : '已拒绝修订。';
    } catch (error) { if (file?.path === path) { message = error.message; report?.(error); } }
    finally { if (!closed) { busy = false; refresh(true); drawList(); } }
  }

  draftInput.addEventListener('beforeinput', e => {
    const start = draftInput.selectionStart, end = draftInput.selectionEnd;
    anchor = [start === end && e.inputType === 'deleteContentBackward' ? Math.max(0,start - 1) : start,end];
  });
  draftInput.addEventListener('compositionstart', () => { composing = true; renderInput(); });
  draftInput.addEventListener('compositionend', () => { composing = false; queueMicrotask(renderInput); });
  draftInput.addEventListener('input', () => {
    const state = file && drafts.get(file.path);
    if (!state || !canSuggest(role) || busy) return;
    const op = inputOperation(state.current, draftInput.value, anchor); anchor = null;
    if (!op.isNoop()) {
      state.current = op.apply(state.current);
      state.operation = state.operation.compose(op);
      state.requestId = makeId(); message = '';
    }
    renderInput();
  });

  submit.onclick = async () => {
    const path = file?.path, state = drafts.get(path);
    if (!dirty(state) || busy || composing || !canSuggest(role)) return;
    const edits = reviewEdits(state.base,state.operation);
    if (!edits.length) { drafts.delete(path); refresh(); return; }
    busy = true; renderInput();
    const payload = state.retry || {action:'suggest', path, requestId:state.requestId,
      epoch:state.epoch, revision:state.revision, edits};
    try {
      await api('POST',payload);
      drafts.delete(path);
      if (file?.path === path) message = '已提交 ' + edits.length + ' 条修订。';
    } catch (error) {
      state.retry = !error.status || error.status >= 500 ? payload : null;
      if (error.status === 409) state.stale = true;
      if (file?.path === path) {
        message = state.retry ? '提交结果待确认，请重试同一批修订。' : error.message;
        report?.(error);
      }
    } finally { if (!closed) { busy = false; refresh(true); } }
  };
  draftInput.addEventListener('keydown', e => {
    if (!e.isComposing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault(); e.stopPropagation(); submit.click();
    }
  });
  function download() {
    const state = drafts.get(file?.path);
    if (!state) return;
    const url = URL.createObjectURL(new Blob([state.current],{type:'text/plain;charset=utf-8'}));
    const link = element('a'); link.href = url; link.download = '修订草稿-' + file.path.split('/').at(-1);
    document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url),60000);
  }
  find('#review-download').onclick = download;
  find('#review-restart').onclick = () => {
    if (!getVersion(file)) { message = '正在等待最新原文。'; renderInput(); return; }
    download(); drafts.delete(file.path); message = ''; refresh(true);
  };
  mode.onclick = () => {
    if (drafting) { original(); source.focus(); }
    else {
      drafting = true; showMarks = false; renderInput();
      draftInput.focus(); draftInput.setSelectionRange(source.selectionStart,source.selectionEnd,source.selectionDirection);
      draftInput.scrollTop = source.scrollTop;
    }
  };
  find('#review-show-marks').onclick = () => {
    drafting = false; showMarks = !showMarks; drawnText = undefined; renderInput();
    if (showMarks) { markup.focus(); markup.scrollTop = source.scrollTop; }
    else source.focus();
  };
  find('#review-close').onclick = () => { original(); expanded = false; renderInput(); };
  const warn = e => { if (hasDraft()) { e.preventDefault(); e.returnValue = true; } };
  window.addEventListener('beforeunload',warn);
  return {
    refresh, original, hasDraft,
    changeFile(from, to, recover) {
      const state = drafts.get(from);
      if (!state) return;
      drafts.delete(from);
      if (to) {
        if (state.retry) state.retry.path = to;
        drafts.set(to,state);
      } else if (dirty(state)) recover('修订',state.current);
    },
    open() { expanded = true; refresh(true); },
    close() {
      closed = true; request++; window.removeEventListener('beforeunload',warn);
      source.removeAttribute('inert'); draftInput.remove(); markup.remove(); root.hidden = true;
      document.getElementById('review-open').setAttribute('aria-expanded','false');
    },
  };
}
