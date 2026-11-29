import {displayOffset, rawOffset, inputOperation, transformOffset} from './collab-client.js';
import {beginComposition, canChangeHistory, finishComposition, historyEdit, recordEdit} from './edit-history.js';
import {drawLineNumbers, indexText, scrollToSource, textGeometry} from './source-layout.js';

function createEditor({onChange, onCompositionEnd, onPosition}) {
  const $ = id => document.getElementById(id);
  const src = $('source'), highlighted = $('highlight'), nums = $('line-numbers');
  const commandButtons = document.querySelectorAll('[data-editor-command]');
  const pane = $('editor-pane'), wrapButton = $('source-wrap-toggle');
  const draftMeasure = document.createElement('code');
  draftMeasure.className = 'draft-measure';
  highlighted.after(draftMeasure);
  let draftValue = null;
  const wrappers = {bold:['\\textbf{','}'], italic:['\\textit{','}'], math:['$','$']};
  let file = null, busy = false, anchor = null, compositionFile = null;
  function updateCommands() {
    for (const button of commandButtons) {
      const action = button.dataset.editorCommand;
      button.disabled = !file || src.readOnly || src.inert || !!file.composing ||
        (action === 'undo' || action === 'redo') && !canChangeHistory(file, action === 'redo');
    }
  }
  function updateLock() {
    src.readOnly = busy || !file?.collabReady || !!file?.readOnly || !!file?.conflict || !!file?.revoked;
    updateCommands();
  }
  new MutationObserver(updateCommands).observe(src, {attributes:true, attributeFilter:['inert']});
  const esc = text => text.replace(/[&<>]/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;'}[c]));
  const pattern = /%[^\r\n]*|\\(?:begin|end)\{[a-zA-Z*@-]+\}|\\(?:[a-zA-Z@]+[*]?|[^\n])|[{}[\]]|\${1,2}/g;
  function paint() {
    const value = src.value;
    let last = 0, html = '';
    for (const match of value.matchAll(pattern)) {
      html += esc(value.slice(last, match.index));
      const token = match[0];
      const css = token[0] === '%' ? 'comment' : token[0] === '\\' ? 'cmd' : token[0] === '$' ? 'math' : 'brace';
      const split = token.indexOf('{');
      if (css === 'cmd' && split > 0) {
        html += '<span class="tok-cmd">' + esc(token.slice(0, split)) + '</span><span class="tok-arg">' + esc(token.slice(split)) + '</span>';
      } else {
        html += '<span class="tok-' + css + '">' + esc(token) + '</span>';
      }
      last = match.index + token.length;
    }
    highlighted.innerHTML = html + esc(value.slice(last)) + '\n';
    indexText(highlighted, value);
  }
  function syncPosition() {
    if (!file) return;
    const cursor = src.selectionDirection === 'backward' ? src.selectionStart : src.selectionEnd;
    const head = src.value.slice(0, cursor);
    const line = head.split('\n').length;
    const col = head.length - head.lastIndexOf('\n');
    $('cursor').textContent = `行 ${line}，列 ${col}`;
    const y = textGeometry()?.point(cursor).y;
    if (y !== undefined) $('active-line').style.top = (y - src.scrollTop) + 'px';
    file.selection = [src.selectionStart, src.selectionEnd, src.selectionDirection];
    file.scroll = [src.scrollLeft, src.scrollTop];
    onPosition?.(line, col);
  }
  function refreshGutter() {
    const draft = $('review-source'), markup = $('review-markup');
    const active = draft && !draft.hidden ? draft : markup && !markup.hidden ? markup : src;
    if (!active.clientWidth) return;
    pane.style.setProperty('--source-width', active.clientWidth + 'px');
    if (active === draft) {
      if (draftValue !== draft.value) {
        draftValue = draft.value; draftMeasure.textContent = draftValue + '\n';
        indexText(draftMeasure, draftValue);
      }
      drawLineNumbers(nums, draft, textGeometry(draftMeasure));
    } else if (active === markup) {
      drawLineNumbers(nums, markup, textGeometry(markup));
    } else {
      drawLineNumbers(nums, src, textGeometry());
    }
  }
  function syncScroll() {
    highlighted.style.transform = `translate(${-src.scrollLeft}px,${-src.scrollTop}px)`;
    refreshGutter();
    syncPosition();
  }
  function setWrap(enabled) {
    pane.toggleAttribute('data-soft-wrap', enabled);
    src.wrap = enabled ? 'soft' : 'off';
    if ($('review-source')) $('review-source').wrap = src.wrap;
    wrapButton.setAttribute('aria-pressed', String(enabled));
    syncScroll();
  }
  let wrap = true;
  try { wrap = localStorage.getItem('moye.source.wrap') !== 'off'; } catch {}
  setWrap(wrap);
  wrapButton.onclick = () => {
    setWrap(src.wrap !== 'soft');
    try { localStorage.setItem('moye.source.wrap', src.wrap); } catch {}
    const menu = wrapButton.closest('details');
    menu.open = false;
    menu.querySelector('summary').focus();
  };
  pane.addEventListener('reviewlayout', refreshGutter);
  pane.addEventListener('scroll', event => {
    if (event.target.id === 'review-source' || event.target.id === 'review-markup') refreshGutter();
  }, true);
  new ResizeObserver(syncScroll).observe(src);
  document.fonts?.addEventListener('loadingdone', syncScroll);
  function show(next, isMain) {
    file = next;
    src.disabled = !file;
    updateLock();
    $('find-toggle').disabled = !file;
    src.value = file?.content ?? '';
    $('active-filename').textContent = file?.path.split('/').at(-1) ?? '打开文件';
    $('active-filename').title = file?.path ?? '';
    $('main-tag').hidden = !isMain;
    paint();
    if (file) {
      const pos = file.selection ?? [0, 0, 'none'];
      const scroll = file.scroll ?? [0, 0];
      src.setSelectionRange(...pos);
      src.scrollLeft = scroll[0];
      src.scrollTop = scroll[1];
    }
    syncScroll();
    $('find-result').textContent = '';
  }

  function goLine(line) {
    if (!file) return;
    const lines = src.value.split('\n');
    const n = Math.min(lines.length, Math.max(1, line));
    const start = n === 1 ? 0 : lines.slice(0,n - 1).join('\n').length + 1;
    src.focus({preventScroll:true});
    src.setSelectionRange(start, start);
    scrollToSource(src,start);
    syncScroll();
  }
  function setFind(open) {
    if (!file) return;
    $('find-bar').hidden = !open;
    $('find-toggle').setAttribute('aria-expanded', String(open));
    if (open) { $('find-input').focus(); $('find-input').select(); }
    else { src.focus(); }
  }
  function find(next) {
    const query = $('find-input').value;
    const matches = [];
    if (query) {
      for (let index = 0; index <= src.value.length - query.length;) {
        const match = src.value.indexOf(query, index);
        if (match < 0) break;
        matches.push(match);
        index = match + query.length;
      }
    }
    if (!matches.length) {
      $('find-result').textContent = query ? '无匹配' : '';
      return;
    }
    let m = matches.findIndex(index => index >= (next ? src.selectionEnd : 0));
    if (m < 0) m = 0;
    const index = matches[m];
    src.setSelectionRange(index, index + query.length);
    scrollToSource(src,index);
    $('find-result').textContent = `${m + 1} / ${matches.length}`;
    syncScroll();
  }

  function changeHistory(redo) {
    if (!file || src.readOnly || file.composing) return;
    const op = historyEdit(file,redo);
    if (!op) {
      // Some input methods issue a non-cancelable native history event.
      if (src.value !== file.content.replace(/\r\n?/g,'\n')) src.value = file.content;
      return;
    }
    file.content = op.apply(file.content);
    src.value = file.content;
    let position = 0, lastChange = 0;
    for (const item of op.ops) {
      if (typeof item === 'string') { position += item.length; lastChange = position; }
      else if (item < 0) lastChange = position;
      else position += item;
    }
    const caret = displayOffset(file.content,lastChange);
    src.setSelectionRange(caret,caret);
    paint(); syncScroll(); onChange(file,op);
  }
  const historyInput = type => type === 'historyUndo' || type === 'historyRedo';
  function rawSelection(from, to = from) {
    if (!file) return;
    src.setSelectionRange(displayOffset(file.content,from), displayOffset(file.content,to));
    syncPosition();
  }
  function focusSelection() {
    if (!file) return;
    src.focus({preventScroll:true});
    scrollToSource(src,src.selectionStart,true);
    syncScroll();
  }
  function replaceRange({from,to,expected,text,caret = text.length,inputType,base}) {
    if (!file || src.readOnly || src.inert || (base !== undefined && file.content !== base) ||
        !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from ||
        to > file.content.length || file.content.slice(from,to) !== expected) return false;
    const previous = file.content;
    const op = new globalThis.ot.TextOperation().retain(from);
    const normalized = text.replace(/\r\n?/g,'\n');
    const eol = previous.match(/\r\n|\r|\n/)?.[0] ?? '\n';
    const wrapper = Object.values(wrappers).find(([left,right]) => expected && text === left + expected + right);
    if (wrapper) {
      op.insert(wrapper[0]).retain(expected.length).insert(wrapper[1]);
    } else {
      // Limit the diff to this occurrence. Other occurrences, comments and markup retain their identity.
      const changed = inputOperation(expected,normalized,undefined,eol);
      for (const part of changed.ops) {
        if (typeof part === 'string') op.insert(part);
        else if (part < 0) op.delete(-part);
        else op.retain(part);
      }
    }
    op.retain(previous.length - to);
    if (!op.isNoop()) {
      recordEdit(file,op,previous,inputType);
      file.content = op.apply(previous);
      src.value = file.content;
      paint();
    }
    const result = file.content.slice(from, file.content.length - (previous.length - to));
    rawSelection(from + rawOffset(result,displayOffset(text,caret)));
    if (!op.isNoop()) onChange(file,op);
    return true;
  }
  function visualComposition(start) {
    if (start) {
      if (src.readOnly || src.inert || !file || file.composing) return;
      compositionFile = file;
      file.composing = true; beginComposition(file);
    } else if (compositionFile) {
      const finished = compositionFile;
      compositionFile = null;
      finishComposition(finished); finished.composing = false; onCompositionEnd(finished);
    }
    updateCommands();
  }
  function command(action) {
    if (!file || src.readOnly || src.inert || file.composing) return;
    src.focus({preventScroll:true});
    if (action === 'undo' || action === 'redo') { changeHistory(action === 'redo'); return; }
    const wrapper = wrappers[action];
    if (!wrapper) return;
    const [prefix,suffix] = wrapper;
    const {selectionStart:start, selectionEnd:end, selectionDirection:direction, scrollTop, scrollLeft} = src;
    const first = rawOffset(file.content,start), last = rawOffset(file.content,end);
    // Retain the selected text so comments, suggestions, and remote cursors stay anchored.
    const op = new globalThis.ot.TextOperation().retain(first).insert(prefix)
      .retain(last - first).insert(suffix).retain(file.content.length - last);
    recordEdit(file,op,file.content,action);
    file.content = op.apply(file.content);
    src.value = file.content;
    src.setSelectionRange(start + prefix.length, end + prefix.length, direction);
    src.scrollTop = scrollTop; src.scrollLeft = scrollLeft;
    paint(); syncScroll(); onChange(file,op);
  }
  src.addEventListener('beforeinput', event => {
    if (historyInput(event.inputType) && !event.isComposing) {
      if (event.cancelable) { event.preventDefault(); changeHistory(event.inputType === 'historyRedo'); }
      return;
    }
    const start = src.selectionStart, end = src.selectionEnd;
    anchor = [start === end && event.inputType === 'deleteContentBackward' ? Math.max(0,start - 1) : start,end];
  });
  src.addEventListener('compositionstart', () => {
    compositionFile = file;
    if (file) { file.composing = true; beginComposition(file); }
    updateCommands();
  });
  src.addEventListener('compositionend', () => {
    const finished = compositionFile;
    compositionFile = null;
    if (finished) queueMicrotask(() => {
      finishComposition(finished); finished.composing = false; onCompositionEnd(finished); updateCommands();
    });
  });
  src.addEventListener('input', event => {
    if (!file) return;
    if (src.readOnly) { src.value = file.content; return; }
    if (historyInput(event.inputType) && !event.isComposing) {
      changeHistory(event.inputType === 'historyRedo');
      return;
    }
    const op = inputOperation(file.content, src.value, anchor);
    anchor = null;
    if (op.isNoop()) return;
    recordEdit(file,op,file.content,event.inputType);
    file.content = op.apply(file.content);
    paint(); syncScroll(); onChange(file,op);
  });
  function remote(target, before, op) {
    const current = target === file;
    const selection = current ? [src.selectionStart,src.selectionEnd,src.selectionDirection] : target.selection;
    if (selection) {
      const [start,end,direction] = selection;
      const moved = (pos, after) => displayOffset(target.content, transformOffset(rawOffset(before,pos),op,after));
      target.selection = [moved(start,true),moved(end,start === end),direction];
    }
    if (!current) return;
    const left = src.scrollLeft, top = src.scrollTop;
    src.value = target.content;
    src.setSelectionRange(...target.selection);
    src.scrollLeft = left; src.scrollTop = top;
    paint(); syncScroll();
  }
  src.addEventListener('scroll', syncScroll, {passive:true});
  src.addEventListener('click', syncPosition);
  src.addEventListener('keyup', syncPosition);
  src.addEventListener('select', syncPosition);
  document.addEventListener('selectionchange', () => { if (document.activeElement === src) syncPosition(); });
  src.addEventListener('keydown', event => {
    const key = event.key.toLowerCase();
    if (!event.altKey && !event.isComposing && !file?.composing && (event.ctrlKey || event.metaKey) &&
        (key === 'z' || key === 'y' && !event.shiftKey)) {
      event.preventDefault(); changeHistory(key === 'y' || event.shiftKey);
      return;
    }
    if (event.key === 'Tab' && !src.readOnly && !event.isComposing && !event.shiftKey) {
      event.preventDefault();
      if (!document.execCommand('insertText', false, '  ')) {
        src.setRangeText('  ', src.selectionStart, src.selectionEnd, 'end');
        src.dispatchEvent(new Event('input'));
      }
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault(); setFind(true);
    }
  });
  $('find-toggle').onclick = () => setFind($('find-bar').hidden);
  $('find-close').onclick = () => setFind(false);
  $('find-input').oninput = () => find(false);
  $('find-next').onclick = () => find(true);
  $('find-input').onkeydown = e => {
    if (e.key === 'Enter') { e.preventDefault(); find(true); }
    if (e.key === 'Escape') setFind(false);
  };
  return {show, goLine, remote, command, updateLock, replaceRange, rawSelection, focusSelection,
    visualComposition, history:changeHistory,
    caret() { return file ? rawOffset(file.content,src.selectionDirection === 'backward' ? src.selectionStart : src.selectionEnd) : 0; },
    selection() {
      return {offset:rawOffset(file.content,src.selectionStart), endOffset:rawOffset(file.content,src.selectionEnd)};
    },
    lock(value) { busy = value; updateLock(); }};
}

export {createEditor};

