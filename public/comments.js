import {displayOffset,rawOffset} from './collab-client.js';
import {icon} from './icons.js';
import {scrollToSource} from './source-layout.js';

const commentDate = new Intl.DateTimeFormat('zh-CN', {
  month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit',
});

const excerpt = text => text.length > 240 ? text.slice(0,240) + '…' : text;
const requestId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2,'0')).join('');
const canComment = role => ['owner','editor','reviewer'].includes(role);
function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}
function button(action, text) {
  const el = element('button','comment-action',text);
  el.type = 'button'; el.dataset.action = action;
  return el;
}

function markRanges(items) {
  if (!globalThis.CSS?.highlights || !globalThis.Highlight) return;
  const marks = new Highlight(), active = new Highlight();
  if (items.length) {
    const nodes = document.createTreeWalker(document.getElementById('highlight'), NodeFilter.SHOW_TEXT);
    let node = nodes.nextNode(), base = 0;
    const points = new Map();
    for (const offset of [...new Set(items.flatMap(item => [item.start,item.end]))].sort((a,b)=>a-b)) {
      while (node && offset > base + node.length) { base += node.length; node = nodes.nextNode(); }
      if (node) points.set(offset,[node,offset-base]);
    }
    for (const item of items) {
      if (!points.has(item.start) || !points.has(item.end)) continue;
      const range = document.createRange();
      range.setStart(...points.get(item.start)); range.setEnd(...points.get(item.end));
      (item.active ? active : marks).add(range);
    }
  }
  CSS.highlights.set('moye-comment',marks);
  CSS.highlights.set('moye-comment-active',active);
}

export function createComments({source, panel, toggle, getFile, getMember, getSession, request, report}) {
  panel.innerHTML = `<div class="comments-header"><h3>选区评论</h3>
    <label><input type="checkbox" id="comments-resolved"> 显示已解决</label>
    <button id="comments-close" type="button" aria-label="收起评论面板" title="收起评论面板"></button></div>
    <form id="comment-form"><p id="comment-selection"></p>
      <textarea id="comment-body" rows="1" maxlength="12000" aria-label="新评论" aria-describedby="comment-selection" placeholder="评论选中的原文"></textarea>
      <button id="comment-add" type="submit" class="secondary-button">发表评论</button></form>
    <div id="comment-list"></div><p class="comment-notice" role="status"></p>`;
  toggle.setAttribute('aria-controls',panel.id); toggle.setAttribute('aria-expanded','false');
  const form = panel.querySelector('#comment-form'), body = panel.querySelector('#comment-body');
  const selection = panel.querySelector('#comment-selection'), add = panel.querySelector('#comment-add');
  const list = panel.querySelector('#comment-list'), resolved = panel.querySelector('#comments-resolved');
  const notice = panel.querySelector('.comment-notice');
  const close = panel.querySelector('#comments-close');
  close.append(icon('x'));
  close.onclick = () => { toggle.click(); toggle.focus(); };
  const drafts = new Map(), replies = new Map();
  let path = null, data = null, focusedThread = null, roleKey = '', lastVersion = '';
  let stopped = false, loading = false, reloadAgain = false, sending = false, frame = 0;
  function draft() {
    if (!drafts.has(path)) drafts.set(path,{body:'',pin:null,id:requestId()});
    return drafts.get(path);
  }
  function version() {
    const file = getFile();
    return file && getSession()?.cursorVersion(file);
  }
  function matching() {
    const v = version();
    return v && data?.path === path && v.epoch === data.epoch && v.revision === data.revision;
  }
  function visible() {
    return data?.threads.filter(thread => !thread.resolved || resolved.checked) ?? [];
  }
  function paint() {
    frame = 0;
    const file = getFile(), ranges = [];
    if (!panel.hidden && file?.path === path && matching()) {
      for (const thread of visible()) {
        if (thread.range.detached) continue;
        ranges.push({start:displayOffset(file.content,thread.range.start),end:displayOffset(file.content,thread.range.end),
          active:thread.id === focusedThread});
      }
    }
    markRanges(ranges);
  }
  function schedulePaint() { if (!frame) frame = requestAnimationFrame(paint); }
  function controls() {
    if (panel.hidden) return;
    const writable = canComment(getMember()?.role), online = !!version();
    form.hidden = !writable || !path;
    const d = path && draft();
    selection.textContent = d?.pin ? d.pin.quote : '选中源码中的文字即可发表评论。';
    selection.classList.toggle('has-quote', !!d?.pin);
    body.readOnly = sending;
    for (const input of list.querySelectorAll('[data-reply]')) input.readOnly = sending;
    add.disabled = !writable || !online || !d?.pin || !d.body.trim() || sending;
    for (const el of list.querySelectorAll('[data-action]')) {
      if (el.dataset.action !== 'locate') el.disabled = !writable || !online || sending;
      else el.disabled = !matching() || el.dataset.detached === 'true';
    }
  }
  function pinSelection() {
    const file = getFile(), v = version();
    if (!path || file?.path !== path || !v || source.selectionStart === source.selectionEnd) return;
    const start = rawOffset(file.content,source.selectionStart), end = rawOffset(file.content,source.selectionEnd);
    draft().pin = {...v,start,end,quote:excerpt(file.content.slice(start,end))};
    controls();
  }
  function locate(thread) {
    if (!matching() || thread.range.detached) return;
    const file = getFile(), start = displayOffset(file.content,thread.range.start), end = displayOffset(file.content,thread.range.end);
    focusedThread = thread.id;
    source.focus({preventScroll:true}); source.setSelectionRange(start,end);
    scrollToSource(source,start,true);
    schedulePaint();
  }
  function render() {
    if (panel.hidden) return;
    const oldFocus = document.activeElement;
    const focusedReply = oldFocus?.dataset?.reply;
    const caret = focusedReply && [oldFocus.selectionStart,oldFocus.selectionEnd];
    const out = document.createDocumentFragment(), member = getMember();
    for (const thread of visible()) {
      const row = element('article','comment-thread');
      row.dataset.threadId = thread.id;
      const top = element('div','comment-heading'), jump = button('locate', thread.currentQuote || thread.quote);
      jump.title = thread.currentQuote || thread.quote;
      jump.setAttribute('aria-label','定位评论原文：' + jump.textContent);
      jump.dataset.detached = String(thread.range.detached);
      jump.onclick = () => locate(thread);
      top.append(jump);
      if (thread.range.detached || thread.resolved) {
        top.append(element('small','comment-state',[thread.range.detached && '原文已移除',thread.resolved && '已解决'].filter(Boolean).join(' · ')));
      }
      row.append(top);
      for (const msg of thread.messages) {
        const post = element('div','comment-post');
        post.append(element('b','',msg.author.name));
        if (Number.isFinite(msg.at)) {
          const date = new Date(msg.at), time = element('time','',commentDate.format(date));
          time.dateTime = date.toISOString(); time.title = date.toLocaleString('zh-CN');
          post.append(time);
        }
        post.append(element('p','',msg.body)); row.append(post);
      }
      if (member && canComment(member.role)) {
        const actions = element('div','comment-actions');
        if (!thread.resolved) {
          const reply = element('textarea','comment-reply'); reply.rows = 1;
          reply.maxLength = 12000; reply.dataset.reply = thread.id;
          reply.placeholder = '写回复'; reply.setAttribute('aria-label','回复评论');
          reply.value = replies.get(thread.id)?.body ?? '';
          reply.oninput = () => {
            const previous = replies.get(thread.id);
            replies.set(thread.id,{id:previous?.id ?? requestId(),path,body:reply.value});
          };
          const send = button('reply','回复');
          send.onclick = () => {
            const d = replies.get(thread.id);
            if (!d?.body.trim()) { reply.focus(); return; }
            void submit({action:'reply',threadId:thread.id,body:d.body,requestId:d.id},
              () => replies.delete(thread.id));
          };
          actions.append(reply,send);
        }
        if (member.role !== 'reviewer' || thread.messages[0].author.id === member.id) {
          const action = thread.resolved ? 'reopen' : 'resolve';
          const control = button(action,thread.resolved ? '重新打开' : '解决');
          control.onclick = () => void submit({action,threadId:thread.id});
          actions.append(control);
        }
        row.append(actions);
      }
      out.append(row);
    }
    if (!out.childNodes.length) out.append(element('p','comment-empty',path ? (resolved.checked ? '此文件暂无评论。' : '暂无待处理评论。') : '请打开一个文本文件。'));
    list.replaceChildren(out);
    if (focusedReply) {
      const editor = [...list.querySelectorAll('[data-reply]')].find(el => el.dataset.reply === focusedReply);
      if (editor) { editor.focus({preventScroll:true}); editor.setSelectionRange(...caret); }
    }
    controls(); schedulePaint();
  }
  async function submit(payload, onSuccess) {
    if (sending || !path || stopped) return;
    const target = path;
    sending = true; controls();
    try {
      const next = await request('POST',target,{path:target,...payload});
      if (stopped) return;
      onSuccess?.();
      if (target === path) {
        data = next; body.value = draft().body;
        notice.textContent = ({create:'评论已发表。',reply:'回复已发表。',resolve:'评论已解决。',reopen:'评论已重新打开。'})[payload.action];
        render();
      }
      void reload();
    } catch (error) {
      if (!stopped && target === path) { notice.textContent = error.message; report?.(error); }
    } finally { sending = false; if (!stopped) controls(); }
  }
  async function reload() {
    if (stopped || panel.hidden || !path) return;
    reloadAgain = true;
    if (loading) return;
    loading = true;
    try {
      while (reloadAgain && !stopped && !panel.hidden && path) {
        reloadAgain = false;
        const target = path, next = await request('GET',target);
        if (!stopped && target === path) { data = next; render(); }
      }
    } catch (error) { if (!stopped) notice.textContent = error.message; }
    finally { loading = false; }
  }
  function refresh() {
    if (stopped) return;
    const file = getFile(), next = file?.path ?? null;
    if (!file && !panel.hidden) {
      panel.hidden = true;
      toggle.setAttribute('aria-expanded','false');
      schedulePaint();
    }
    const v = version(), key = v ? v.epoch + '/' + v.revision : '';
    const member = getMember(), permission = member?.id + '/' + member?.role;
    if (next !== path) {
      path = next; data = null; focusedThread = null; notice.textContent = '';
      body.value = path ? draft().body : '';
      render(); void reload();
    } else if (v && key !== lastVersion) void reload();
    if (roleKey !== permission) { roleKey = permission; render(); }
    lastVersion = key; controls();
    if (!panel.hidden) schedulePaint();
  }
  function togglePanel() {
    panel.hidden = !panel.hidden;
    toggle.setAttribute('aria-expanded',String(!panel.hidden));
    if (!panel.hidden) { refresh(); pinSelection(); render(); void reload(); }
    else schedulePaint();
  }
  function capture() {
    if (!panel.hidden && document.activeElement === source) pinSelection();
  }
  body.oninput = () => { if (path) { draft().body = body.value; controls(); } };
  form.onsubmit = event => {
    event.preventDefault();
    const target = path, d = draft();
    if (!d.pin || !d.body.trim()) return;
    void submit({action:'create',...d.pin,body:d.body,requestId:d.id}, () => drafts.delete(target));
  };
  resolved.onchange = render;
  toggle.addEventListener('click',togglePanel);
  source.addEventListener('pointerup',capture);
  source.addEventListener('keyup',capture);
  source.addEventListener('select',capture);
  panel.hidden = true;
  const hasDraft = () => [...drafts.values(), ...replies.values()].some(item => item.body.trim().length > 0);
  function changeFile(from, to, recover) {
    const d = drafts.get(from);
    if (d) {
      drafts.delete(from);
      if (to) drafts.set(to,d);
      else if (d.body.trim()) recover('评论',d.body);
    }
    for (const [id,reply] of replies) {
      if (reply.path !== from) continue;
      if (to) reply.path = to;
      else {
        if (reply.body.trim()) recover('评论回复',reply.body);
        replies.delete(id);
      }
    }
  }
  return {refresh,reload,hasDraft,changeFile,close() {
    stopped = true; cancelAnimationFrame(frame);
    toggle.removeEventListener('click',togglePanel);
    source.removeEventListener('pointerup',capture); source.removeEventListener('keyup',capture); source.removeEventListener('select',capture);
    panel.hidden = true; panel.replaceChildren(); toggle.setAttribute('aria-expanded','false');
    markRanges([]);
  }};
}
