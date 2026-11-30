import {escapeVisualText, parseVisualSource} from './visual-model.js';
import {icon} from './icons.js';

const textKinds = new Set(['text', 'heading', 'bold', 'italic']);
const names = {text:'正文', heading:'标题', bold:'粗体正文', italic:'斜体正文', math:'公式', citation:'文献引用', reference:'交叉引用'};
const mathEnvironments = {align:'aligned', alignat:'aligned', flalign:'aligned', eqnarray:'aligned', gather:'gathered', multline:'gathered'};
let renderer;
const mathCache = new Map();

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderMath(node, expression, token) {
  node.textContent = expression;
  if (!expression) return;
  const cacheKey = JSON.stringify([token.environment, !!token.display, expression]);
  function cached() {
    if (!mathCache.has(cacheKey)) return false;
    const math = mathCache.get(cacheKey);
    if (math) node.replaceChildren(math.cloneNode(true));
    else node.classList.add('visual-math-source');
    return true;
  }
  if (cached()) return;
  renderer ??= import('/vendor/katex/katex.mjs');
  const paint = katex => {
    if (!node.isConnected || node.textContent !== expression || cached()) return;
    const environment = mathEnvironments[token.environment?.replace(/\*$/, '')];
    const tex = environment ? '\\begin{' + environment + '}' + expression + '\\end{' + environment + '}' : expression;
    try {
      katex.render(tex, node, {output:'mathml', displayMode:!!token.display, trust:false, throwOnError:true});
    } catch {
      node.textContent = expression;
      node.classList.add('visual-math-source');
      node.title = '此公式的最终排版见编译后的 PDF';
    }
    if (expression.length <= 4096) {
      if (mathCache.size >= 160) mathCache.delete(mathCache.keys().next().value);
      mathCache.set(cacheKey,node.firstElementChild?.cloneNode(true) || null);
    }
  };
  renderer.then(module => paint(module.default)).catch(() => { node.classList.add('visual-math-source'); });
}

function localSelection(host) {
  const selection = window.getSelection();
  if (!selection.rangeCount || !host.contains(selection.anchorNode) || !host.contains(selection.focusNode)) return null;
  const range = selection.getRangeAt(0);
  const prefix = document.createRange();
  prefix.selectNodeContents(host);
  prefix.setEnd(range.startContainer, range.startOffset);
  const start = prefix.toString().length;
  return {from:start, to:start + range.toString().length};
}

function placeSelection(host, start, end = start) {
  host.focus({preventScroll:true});
  const text = host.firstChild || host.appendChild(document.createTextNode(''));
  const range = document.createRange();
  range.setStart(text, Math.min(text.length, Math.max(0,start)));
  range.setEnd(text, Math.min(text.length, Math.max(0,end)));
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

// Keep untouched characters as retains in the editor's collaborative operation.
function difference(before, after, anchor) {
  let start = 0, oldEnd = before.length, newEnd = after.length;
  const startLimit = Math.min(oldEnd, newEnd, anchor?.from ?? Infinity);
  while (start < startLimit && before[start] === after[start]) start++;
  const endLimit = Math.max(start,anchor?.to ?? start);
  while (oldEnd > endLimit && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) { oldEnd--; newEnd--; }
  while (start < oldEnd && start < newEnd && before[start] === after[start]) start++;
  const lowSurrogate = value => !!value && /[\uDC00-\uDFFF]/.test(value);
  if (start && (lowSurrogate(before[start]) || lowSurrogate(after[start]))) start--;
  if (lowSurrogate(before[oldEnd]) || lowSurrogate(after[newEnd])) { oldEnd++; newEnd++; }
  return {start, oldEnd, newEnd};
}

function attachCandidates(field, keys, multiple) {
  const list = element('div','visual-key-list');
  list.id = 'visual-candidates';
  list.setAttribute('role','listbox');
  list.setAttribute('aria-label',multiple ? '项目文献键' : '项目标签');
  field.setAttribute('role','combobox');
  field.setAttribute('aria-autocomplete','list');
  field.setAttribute('aria-controls',list.id);
  field.autocomplete = 'off';
  let matches = [], highlight = -1;
  function close() {
    highlight = -1; list.hidden = true;
    field.removeAttribute('aria-activedescendant');
    field.setAttribute('aria-expanded','false');
  }
  function prefix() {
    const comma = multiple ? field.value.lastIndexOf(',') : -1;
    const start = comma + 1;
    const space = field.value.slice(start).match(/^\s*/)[0];
    return field.value.slice(0,start) + space;
  }
  function choose(key) {
    if (field.readOnly) return;
    field.value = prefix() + key;
    close(); field.focus();
    field.setSelectionRange(field.value.length,field.value.length);
  }
  function show(all = false) {
    if (field.readOnly) { close(); return; }
    const before = prefix();
    const used = new Set(before.split(',').map(key => key.trim()).filter(Boolean));
    const query = all ? '' : field.value.slice(before.length).toLowerCase();
    matches = keys.filter(key => !used.has(key) && key.toLowerCase().includes(query)).slice(0,12);
    highlight = -1; field.removeAttribute('aria-activedescendant');
    list.replaceChildren(...matches.map((key,i) => {
      const choice = element('button','visual-key-choice',key);
      choice.type = 'button'; choice.tabIndex = -1; choice.value = key;
      choice.id = 'visual-key-' + i; choice.setAttribute('role','option');
      choice.setAttribute('aria-selected','false');
      choice.addEventListener('mousedown',event => event.preventDefault());
      choice.onclick = () => choose(key);
      return choice;
    }));
    list.hidden = !matches.length;
    field.setAttribute('aria-expanded', String(!list.hidden));
  }
  field.addEventListener('input',() => show());
  field.addEventListener('keydown',event => {
    if (event.isComposing || event.ctrlKey || event.metaKey || field.readOnly) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (list.hidden) show(true);
      if (!matches.length) return;
      event.preventDefault();
      if (highlight !== -1) list.children[highlight].setAttribute('aria-selected','false');
      const step = event.key === 'ArrowDown' ? 1 : -1;
      highlight = highlight === -1 ? (step > 0 ? 0 : matches.length - 1) : (highlight + step + matches.length) % matches.length;
      const active = list.children[highlight];
      active.setAttribute('aria-selected','true');
      field.setAttribute('aria-activedescendant',active.id);
      active.scrollIntoView({block:'nearest'});
    } else if (event.key === 'Enter' && !list.hidden && highlight >= 0) {
      event.preventDefault(); event.stopPropagation(); choose(matches[highlight]);
    } else if (event.key === 'Escape' && !list.hidden) {
      event.preventDefault(); event.stopPropagation(); close();
    }
  });
  show(true);
  return list;
}

export function createVisualEditor({root, getSource, replace, getKeys, openSource, select, history, composition, report}) {
  const paper = element('article', 'visual-paper');
  paper.setAttribute('aria-label','可视化文稿');
  const viewport = element('div','visual-scroll');
  viewport.append(paper);
  root.replaceChildren(viewport);
  let rendered, enabled = false, readOnly = true, writing = false, editingIME = null, panel = null;
  let fields = [], selected = {from:0,to:0}, tokenOf = new WeakMap(), inputAnchor = null;

  const source = () => getSource() ?? '';
  const slice = token => rendered.slice(token.from,token.to);
  const newline = () => rendered?.match(/\r\n|\r|\n/)?.[0] || '\n';
  const encode = plain => escapeVisualText(plain).replace(/\r\n?|\n/g,newline());
  const fail = message => { report?.(message); return false; };
  const blank = pos => ({kind:'text', start:pos,end:pos,from:pos,to:pos});

  function notify(from, to = from) {
    selected = {from,to};
    select?.(from,to);
  }

  function rememberSelection() {
    if (!enabled || writing || editingIME) return;
    const host = document.activeElement;
    const token = tokenOf.get(host);
    if (!token || !textKinds.has(token.kind)) return;
    const range = localSelection(host);
    if (range) notify(token.from + range.from, token.from + range.to);
  }

  function textField(token, label = names[token.kind]) {
    const host = element('span','visual-text',slice(token));
    host.dataset.kind = token.kind;
    host.setAttribute('role','textbox');
    host.setAttribute('aria-label', label);
    host.setAttribute('aria-readonly', String(readOnly));
    host.contentEditable = readOnly ? 'false' : 'plaintext-only';
    host.spellcheck = true;
    if (token.from === token.to) { host.classList.add('visual-empty'); host.tabIndex = -1; }
    fields.push(host);
    tokenOf.set(host,token);
    return host;
  }

  function object(token) {
    const button = element('button','visual-object');
    button.type = 'button';
    button.dataset.kind = token.kind;
    const content = slice(token);
    if (token.kind === 'raw') {
      button.classList.add('visual-raw');
      if (token.literal) { button.classList.add('visual-literal'); button.textContent = token.literal; }
      else { button.append(icon('code'), element('span','',token.label || rendered.slice(token.start,token.end))); }
      button.title = '在源码中打开';
      button.setAttribute('aria-label', (token.label || 'LaTeX 源码') + '，在源码中打开');
    } else if (token.kind === 'math') {
      const formula = element('span','visual-math');
      button.append(formula);
      button.classList.toggle('visual-display',!!token.display);
      renderMath(formula, content, token);
      button.setAttribute('aria-label','公式 ' + content);
      button.title = '编辑公式';
    } else {
      button.textContent = token.kind === 'citation' ? '[' + content + ']' : token.command === 'eqref' ? '(' + content + ')' : content;
      button.title = names[token.kind];
      button.setAttribute('aria-label',names[token.kind] + ' ' + content);
    }
    tokenOf.set(button,token);
    button.addEventListener('click', () => {
      if (panel && !commitPending()) return;
      if (rendered !== source()) { redraw(); return; }
      if (token.kind === 'raw') { openSource(token.start); return; }
      notify(token.from,token.to);
      openPanel(token);
    });
    return button;
  }

  function focusAt(from, to = from, reveal = false) {
    const containing = fields.find(host => {
      const token = tokenOf.get(host);
      return token.from <= from && from <= token.to;
    });
    if (!containing) {
      const atom = [...paper.querySelectorAll('.visual-object')].find(button => {
        const token = tokenOf.get(button);
        return token.start <= from && from < token.end;
      });
      if (atom) {
        atom.focus({preventScroll:true});
        if (reveal) atom.scrollIntoView({block:'nearest'});
      }
      return;
    }
    const token = tokenOf.get(containing);
    if (!readOnly) placeSelection(containing, from - token.from, Math.min(to,token.to) - token.from);
    if (reveal) containing.scrollIntoView({block:'nearest'});
  }

  function redraw(options = {}) {
    if (!enabled || editingIME || writing) return;
    const wasEditing = !!document.activeElement?.closest('.visual-text, .visual-object');
    if (Number.isSafeInteger(options.offset)) selected = {from:options.offset,to:options.endOffset ?? options.offset};
    rendered = source();
    const result = parseVisualSource(rendered);
    fields = []; tokenOf = new WeakMap();
    const fragment = document.createDocumentFragment();
    let paragraph, lastToken, lastInline, bodyStart, hasBody = false;
    function finish() {
      if (paragraph && lastInline && !textKinds.has(lastInline.kind)) paragraph.append(textField(blank(lastInline.end)));
      paragraph = null; lastInline = null;
    }
    function inline(token) {
      if (!paragraph) { paragraph = element('p','visual-paragraph'); fragment.append(paragraph); }
      const text = textKinds.has(token.kind);
      if (!text && (!lastInline || !textKinds.has(lastInline.kind))) paragraph.append(textField(blank(token.start)));
      paragraph.append(text ? textField(token) : object(token));
      lastInline = token; hasBody = true;
    }
    for (const [index,token] of result.entries()) {
      if (token.kind === 'break') {
        if (lastToken?.kind === 'break') finish();
        else if (paragraph) paragraph.append(document.createTextNode(' '));
        const next = result[index + 1];
        if (selected.from === token.end && (!next || next.kind === 'break' || next.display)) {
          finish(); inline(blank(token.end));
        }
      } else if (token.kind === 'heading') {
        finish();
        const heading = element('h' + Math.min(6,Math.max(1,token.level || 2)), 'visual-heading');
        heading.append(textField(token)); fragment.append(heading); hasBody = true;
      } else if (token.command === 'maketitle' && token.fields?.title) {
        finish();
        const title = element('header','visual-title');
        for (const [key,tag,label] of [['title','h1','论文题目'],['author','p','作者'],['date','p','日期']]) {
          const field = token.fields[key];
          if (!field || !slice(field)) continue;
          const line = element(tag,'visual-title-' + key);
          line.append(textField(field,label)); title.append(line);
        }
        fragment.append(title); hasBody = true;
      } else if (token.environment === 'abstract' && token.kind === 'raw') {
        finish();
        if (token.opening) {
          const heading = element('h2','visual-abstract-heading','摘要');
          fragment.append(heading);
        }
      } else if (token.display) {
        finish();
        if (token.boundary === 'preamble') bodyStart = token.end;
        if (token.boundary === 'end' && !hasBody) { inline(blank(token.start)); finish(); }
        const row = element('div', token.kind === 'math' ? 'visual-equation' : 'visual-source-block');
        row.append(object(token)); fragment.append(row);
      } else inline(token);
      lastToken = token;
    }
    finish();
    if (!hasBody && !(result.length === 1 && lastToken?.boundary === 'preamble')) inline(blank(bodyStart ?? rendered.length));
    const scroll = viewport.scrollTop;
    paper.replaceChildren(fragment);
    viewport.scrollTop = scroll;
    if (options.focus || wasEditing) focusAt(selected.from, selected.to, options.focus);
  }

  function write(edit, nextCaret, {restore = true} = {}) {
    if (readOnly) return false;
    if (edit.base !== source()) return fail('正文已更新，请核对当前原文再应用修改。');
    writing = true;
    let ok;
    try { ok = replace(edit) !== false; } finally { writing = false; }
    if (!ok) return false;
    selected = {from:nextCaret,to:nextCaret};
    redraw();
    if (restore) focusAt(nextCaret);
    notify(nextCaret);
    return true;
  }

  function applyText(host, inputType) {
    const token = tokenOf.get(host);
    if (!token) return;
    if (readOnly) { redraw(); return; }
    const original = slice(token);
    const value = host.innerText;
    if (value === original) return;
    const anchor = inputAnchor?.host === host ? inputAnchor.range : null;
    inputAnchor = null;
    if (anchor && anchor.from === anchor.to && value.length < original.length) {
      const removed = original.length - value.length;
      if (inputType === 'deleteContentBackward') anchor.from = Math.max(0,anchor.from - removed);
      if (inputType === 'deleteContentForward') anchor.to += removed;
    }
    const {start,oldEnd,newEnd} = difference(original,value,anchor);
    const from = token.from + start, to = token.from + oldEnd;
    const text = encode(value.slice(start,newEnd));
    const localCaret = localSelection(host)?.to ?? newEnd;
    const caret = token.from + (localCaret <= start ? localCaret : localCaret <= newEnd ?
      start + encode(value.slice(start,localCaret)).length : start + text.length + localCaret - newEnd);
    if (!write({from,to,expected:rendered.slice(from,to),base:rendered,text,
      caret:Math.max(0, Math.min(text.length,caret - from)),inputType}, caret)) redraw();
  }

  function changeSelection(text, inputType, wrap) {
    const {from,to} = selected;
    const expected = rendered.slice(from,to);
    return write({from,to,expected,base:rendered,text,caret:text.length,inputType,wrap}, from + text.length);
  }

  function paragraphBreak(host, soft = false) {
    rememberSelection();
    const token = tokenOf.get(host), eol = newline();
    if (host.closest('.visual-title')) {
      const next = fields[fields.indexOf(host) + 1];
      if (next) placeSelection(next,0);
      return;
    }
    if (token.kind === 'heading' || token.start < token.from) notify(token.end);
    changeSelection(soft ? '\\\\' + eol : eol + eol, 'insertParagraph');
  }

  function deleteBoundary(host, backward) {
    const token = tokenOf.get(host);
    if (!token || !textKinds.has(token.kind)) return false;
    const local = localSelection(host);
    if (!local || local.from !== local.to || local.from !== (backward ? 0 : host.textContent.length)) return false;
    const at = backward ? token.start : token.end;
    const separator = backward
      ? rendered.slice(0,at).match(/(?:(?:\r\n|[\r\n])[ \t]*)?(?:\r\n|[\r\n])$/)?.[0]
      : rendered.slice(at).match(/^(?:\r\n|[\r\n])(?:[ \t]*(?:\r\n|[\r\n]))?/)?.[0];
    let from = at, to = at;
    if (separator) {
      if (backward) from -= separator.length; else to += separator.length;
    } else {
      const neighbor = [...paper.querySelectorAll('.visual-object')].map(node => tokenOf.get(node))
        .find(item => (backward ? item.end : item.start) === at && (item.literal || item.kind !== 'raw'));
      if (!neighbor) return false;
      from = neighbor.start; to = neighbor.end;
    }
    return write({from,to,base:rendered,expected:rendered.slice(from,to),text:'',caret:0,
      inputType:backward ? 'deleteContentBackward' : 'deleteContentForward'}, from);
  }

  function closePanel() {
    panel?.form.remove(); panel = null;
    paper.removeAttribute('inert');
  }

  function hasPending() {
    return !!editingIME || !!panel && (panel.inserting ? !!panel.field.value.trim() : panel.field.value !== panel.initial);
  }

  function commitPending(restore = false) {
    if (editingIME) return fail('请先确认正在输入的文字。');
    if (!panel) return true;
    const {token,base,field,initial,inserting} = panel;
    if (readOnly && hasPending()) {
      panel.message.textContent = '当前为只读。请复制要保留的修改，再取消编辑。';
      field.focus(); return false;
    }
    if (readOnly || (!inserting && field.value === initial) || (inserting && !field.value.trim())) {
      closePanel(); return true;
    }
    let value = field.value.replace(/\r\n?|\n/g,newline());
    if (token.kind !== 'math') {
      const keys = value.split(',').map(key => key.trim());
      if ((token.kind === 'reference' && keys.length !== 1) || keys.some(key => !key || /[\s{},%\\]/u.test(key))) {
        panel.message.textContent = token.kind === 'reference' ? '请输入一个标签名。' : '请输入文献键，多条文献用逗号分开。';
        field.focus(); return false;
      }
    }
    if (!value.trim()) { panel.message.textContent = '请输入' + names[token.kind] + '。'; field.focus(); return false; }
    if (base !== source()) {
      panel.message.textContent = '原文已更新。请复制此处修改，然后取消并重新打开。';
      field.focus(); return false;
    }
    const from = token.from, to = token.to;
    if (inserting) {
      if (token.kind === 'math') value = '$' + value + '$';
      else value = '\\' + (token.kind === 'citation' ? 'cite' : 'ref') + '{' + value + '}';
    }
    const ok = write({from,to,expected:base.slice(from,to),base,text:value,caret:value.length,inputType:'visualObject'},
      from + value.length, {restore:false});
    if (!ok) { panel.message.textContent = '修改尚未应用，请核对原文或权限。'; return false; }
    closePanel();
    if (restore) focusAt(from + value.length);
    return true;
  }

  function openPanel(token, inserting = false) {
    if (panel) closePanel();
    const form = element('form','visual-inspector');
    const heading = element('label','visual-inspector-title',names[token.kind]);
    const field = element(token.kind === 'math' ? 'textarea' : 'input','visual-field');
    field.id = 'visual-object-value';
    heading.htmlFor = field.id;
    field.spellcheck = false;
    field.readOnly = readOnly;
    field.value = inserting && token.kind !== 'math' ? '' : slice(token);
    if (token.kind === 'math') field.rows = token.display ? 3 : 2;
    const initial = field.value;
    const actions = element('div','visual-inspector-actions'), apply = element('button','visual-apply','应用');
    const cancel = element('button','visual-cancel', readOnly ? '关闭' : '取消');
    cancel.type = 'button'; apply.type = 'submit'; apply.hidden = readOnly;
    actions.append(cancel,apply);
    const message = element('div','visual-validation'); message.setAttribute('role','status');
    form.append(heading,field);
    if (token.kind === 'math') {
      const preview = element('div','visual-formula-preview');
      preview.setAttribute('aria-label','公式预览');
      const paint = () => { preview.classList.remove('visual-math-source'); renderMath(preview,field.value,token); };
      field.addEventListener('input',paint); form.append(preview);
      root.append(form); paint();
    } else {
      const keys = [...new Set(getKeys?.(token.kind) || [])];
      form.append(attachCandidates(field,keys,token.kind === 'citation'));
      root.append(form);
    }
    form.append(message,actions);
    panel = {form, field, token, base:rendered, initial, message, inserting};
    paper.setAttribute('inert','');
    form.onsubmit = event => { event.preventDefault(); commitPending(true); };
    cancel.onclick = () => { closePanel(); focusAt(token.from); };
    form.onkeydown = event => {
      if (event.isComposing) return;
      if (event.key === 'Escape') { event.preventDefault(); cancel.click(); }
      else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        if (!commitPending(true)) event.stopPropagation();
      }
    };
    field.focus({preventScroll:true});
    if (!readOnly) field.select();
  }

  paper.addEventListener('focusin', event => {
    const token = tokenOf.get(event.target);
    if (token && !textKinds.has(token.kind)) notify(token.from,token.to);
  });
  document.addEventListener('selectionchange', rememberSelection);
  paper.addEventListener('input', event => {
    if (!editingIME && !event.isComposing && tokenOf.has(event.target)) applyText(event.target,event.inputType || 'insertText');
  });
  paper.addEventListener('compositionstart', event => {
    if (readOnly || !tokenOf.has(event.target)) return;
    inputAnchor = {host:event.target,range:localSelection(event.target)};
    editingIME = event.target; composition?.(true);
  });
  paper.addEventListener('compositionend', () => {
    if (!editingIME) return;
    const host = editingIME;
    editingIME = null;
    try { applyText(host,'insertCompositionText'); } finally { composition?.(false); }
  });
  paper.addEventListener('beforeinput', event => {
    if (readOnly || event.isComposing) return;
    inputAnchor = {host:event.target,range:localSelection(event.target)};
    if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
      event.preventDefault(); history?.(event.inputType === 'historyRedo');
    } else if (event.inputType === 'deleteContentBackward' || event.inputType === 'deleteContentForward') {
      if (deleteBoundary(event.target, event.inputType === 'deleteContentBackward')) event.preventDefault();
    } else if (event.inputType === 'insertParagraph' || event.inputType === 'insertLineBreak') {
      const token = tokenOf.get(event.target);
      if (!token) return;
      event.preventDefault(); paragraphBreak(event.target);
    }
  });
  paper.addEventListener('paste', event => {
    if (readOnly || editingIME || !event.clipboardData || !tokenOf.has(event.target)) return;
    event.preventDefault(); rememberSelection();
    changeSelection(encode(event.clipboardData.getData('text/plain')), 'insertFromPaste');
  });
  paper.addEventListener('keydown',event => {
    if (event.isComposing || editingIME || event.altKey) return;
    const key = event.key.toLowerCase();
    const command = event.ctrlKey || event.metaKey;
    if (!command && key === 'enter' && textKinds.has(tokenOf.get(event.target)?.kind) && !readOnly) {
      event.preventDefault(); paragraphBreak(event.target,event.shiftKey);
    } else if (!command && (key === 'backspace' || key === 'delete') && !readOnly) {
      if (deleteBoundary(event.target,key === 'backspace')) event.preventDefault();
    } else if (command && (key === 'b' || key === 'i') && !readOnly) {
      event.preventDefault(); rememberSelection(); insert(key === 'b' ? 'bold' : 'italic');
    } else if (command && (key === 'z' || key === 'y')) {
      event.preventDefault();
      if (!readOnly) history?.(key === 'y' || event.shiftKey);
    } else if (key === 'arrowleft' || key === 'arrowright') {
      const host = event.target, range = localSelection(host);
      const token = tokenOf.get(host);
      if (!token || !range || range.from !== range.to || event.shiftKey || event.ctrlKey || event.metaKey) return;
      const previous = key === 'arrowleft';
      if (previous ? range.from !== 0 : range.to !== host.textContent.length) return;
      const items = [...paper.querySelectorAll('.visual-text,.visual-object')];
      const target = items[items.indexOf(host) + (previous ? -1 : 1)];
      if (!target) return;
      event.preventDefault();
      if (target.classList.contains('visual-text')) placeSelection(target,previous ? target.textContent.length : 0);
      else target.focus();
    }
  });

  function insert(kind) {
    if (!enabled || readOnly || !commitPending()) return;
    const {from,to} = selected;
    const host = fields.find(node => {
      const token = tokenOf.get(node);
      return token.from <= from && to <= token.to;
    });
    if (!host) { fail('请先把光标放在可编辑的正文或标题中。'); return; }
    if (kind === 'bold' || kind === 'italic') {
      const prefix = kind === 'bold' ? '\\textbf{' : '\\textit{', suffix = '}';
      const expected = rendered.slice(from,to), text = prefix + expected + suffix;
      const offset = from + prefix.length + expected.length;
      write({from,to,expected,base:rendered,text,caret:offset - from,inputType:kind,wrap:{prefix,suffix}}, offset);
      return;
    }
    if (kind === 'math' || kind === 'citation' || kind === 'reference') openPanel({kind,start:from,end:to,from,to},true);
  }

  return {
    show({offset = 0, endOffset = offset, focus = false} = {}) { enabled = true; root.hidden = false; redraw({offset,endOffset,focus}); },
    hide() {
      enabled = false;
      if (editingIME) { editingIME = null; composition?.(false); }
      root.hidden = true; closePanel();
    },
    refresh(options = {}) { if (source() !== rendered) redraw(options); },
    setReadOnly(value) {
      if (value === readOnly) return;
      readOnly = value;
      if (panel) {
        panel.field.readOnly = value;
        panel.form.querySelector('.visual-apply').disabled = value;
        panel.form.querySelector('.visual-apply').hidden = value;
        panel.field.dispatchEvent(new Event('input'));
      }
      redraw();
    },
    focus() { focusAt(selected.from,selected.to,true); },
    pendingText() { return editingIME ? editingIME.textContent : panel?.field.value; },
    insert, commitPending, hasPending,
  };
}
