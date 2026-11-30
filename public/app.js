import {icon, populateIcons} from './icons.js';
import {createPreview} from './preview.js';
import {createEditor} from './editor.js';
import {createTransfers} from './transfers.js';
import {api, importProjectZip} from './api.js';
import {createCollaboration,sourceReadOnly} from './collab-client.js';
import {createComments} from './comments.js';
import {createReviewPanel} from './review.js';
import {bindSyncTeX} from './synctex.js';
import {createMemberPanel} from './members.js';
import {createCursors} from './cursors.js';
import {createWorkbench} from './workbench.js';
import {createVisualEditor} from './visual-editor.js';
import {bibliographyKeys, bibitemKeys, labelKeys} from './visual-model.js';

populateIcons();
const $ = id => document.getElementById(id);
const workbench = createWorkbench();
const preview = createPreview();
const members = createMemberPanel({root:$('share-members'), api});
let projects = [], project = null, active = null;
let transitioning = false, compiling = false, saving = false, saveFailure = '';
let saveQueue = Promise.resolve(), toastTimer, dialogKind, submitting = false;
let selectedDir = '';
const initialHash = location.hash;
const guestMode = initialHash.startsWith('#join=');
const invitation = guestMode && /^#join=([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_-]+)$/.exec(location.hash);
if (guestMode) {
  document.body.classList.add('guest');
  const brand = $('project-home');
  if (brand) {
    brand.removeAttribute('href');
    brand.removeAttribute('title');
    brand.removeAttribute('aria-label');
  }
}
const folds = new Set();
function remember(key, value) {
  try { localStorage.setItem('moye.' + key,value); } catch {}
}
function recalled(key) {
  try { return localStorage.getItem('moye.' + key); } catch { return null; }
}
const editor = createEditor({onChange(file,op) {
  project.revision++;
  project.session.local(file,op);
  saveFailure = '';
  renderStatus();
  renderOutline();
}, onCompositionEnd(file) { project?.session.compositionEnd(file); },
onPosition() { project?.cursors?.refresh(); }});

let visualMode = false, preferVisual = recalled('visual-mode') === 'true';
const visual = createVisualEditor({
  root:$('visual-editor'), getSource:() => active?.content ?? '',
  replace:change => visualMode && !sourceReadOnly(project?.me) && editor.replaceRange(change),
  getKeys(kind) {
    const keys = new Set();
    for (const file of project?.files.values() ?? []) {
      if (!isText(file)) continue;
      if (kind === 'citation' && /\.bib$/i.test(file.path)) {
        for (const key of bibliographyKeys(file.content)) keys.add(key);
      } else if (/\.(?:tex|ltx)$/i.test(file.path)) {
        const scan = kind === 'citation' ? bibitemKeys : labelKeys;
        for (const key of scan(file.content)) keys.add(key);
      }
    }
    return [...keys].sort();
  },
  select:(from,to) => editor.rawSelection(from,to),
  openSource(offset) {
    if (!leaveVisual()) return;
    editor.rawSelection(offset); editor.focusSelection();
  },
  history(redo) {
    if (!visual.commitPending()) return;
    editor.history(redo); visual.refresh({offset:editor.caret()});
  },
  composition:enabled => editor.visualComposition(enabled),
  report:message => report(message),
});

function supportsVisual() { return isText(active) && /\.(?:tex|ltx)$/i.test(active.path); }
function displayMode(next, focus = false) {
  visualMode = next;
  $('source-mode').setAttribute('aria-pressed',String(!next));
  $('visual-mode').setAttribute('aria-pressed',String(next));
  $('visual-mode').hidden = !supportsVisual();
  $('source-mode').disabled = !isText(active);
  $('source-wrap-toggle').disabled = next || !isText(active);
  $('visual-references').hidden = !next;
  $('editor-body').hidden = next || !isText(active);
  $('visual-editor').hidden = !next;
  $('editor-pane').setAttribute('aria-label',next ? '可视化编辑' : isText(active) ? '源码编辑' : '资源预览');
  if (next) {
    visual.setReadOnly($('source').readOnly || sourceReadOnly(project?.me));
    visual.show({...editor.selection(),focus});
  } else {
    visual.hide();
    if (focus) editor.focusSelection();
  }
}
function finishVisualEdit() { return !visualMode || visual.commitPending(); }
function leaveVisual(focus = false) {
  if (!visualMode) return true;
  if (!finishVisualEdit()) return false;
  displayMode(false,focus);
  return true;
}
$('source-mode').onclick = () => {
  if (!leaveVisual(true)) return;
  preferVisual = false; remember('visual-mode','false');
};
$('visual-mode').onclick = () => {
  if (visualMode || !supportsVisual() || active.composing) return;
  if (!$('find-bar').hidden) $('find-close').click();
  if (!$('comments-panel').hidden) $('comments-toggle').click();
  if (!$('review-panel').hidden) $('review-close').click();
  preferVisual = true; remember('visual-mode','true');
  displayMode(true,true);
};
$('visual-editor').addEventListener('keydown',event => {
  if (!event.isComposing && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
    event.preventDefault(); $('find-toggle').click();
  }
});
$('visual-insert-reference').onchange = event => {
  const action = event.target.value;
  event.target.value = '';
  if (action && visualMode) visual.insert(action);
};

function endpoint(p, suffix = '') {
  if (guestMode) {
    if (!invitation || p.id !== invitation[1]) throw new Error('邀请链接格式不正确');
    return '/api/shared/' + encodeURIComponent(p.id) + '/' + invitation[2] + suffix;
  }
  return '/api/projects/' + encodeURIComponent(p.id) + suffix;
}
function previewUrl(p,data) {
  return data.pdfUrl ? endpoint(p,'/pdf') + new URL(data.pdfUrl,location.origin).search : null;
}
function report(error) {
  $('toast').textContent = error?.message || String(error);
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5000);
}
function isText(file) { return typeof file?.content === 'string'; }
function dirty(p = project) { return !!p && [...p.files.values()].some(f => isText(f) && p.session?.dirty(f)); }
function renderStatus() {
  const hasDirty = dirty();
  const issue = saveFailure || project?.session?.error(active);
  const loading = isText(active) && !active.collabReady && !project.revoked;
  const viewOnly = sourceReadOnly(project?.me);
  const label = active?.conflict ? '有本地草稿' : viewOnly ? (project.me.role === 'reviewer' ? '审阅' : '只读') : loading ? (issue ? '重试同步中' : '正在载入') :
    saving ? '保存中' : issue && hasDirty ? '待同步' : hasDirty ? '待保存' : '已保存';
  $('save-label').textContent = project ? label : '未打开';
  $('save').dataset.saveState = project && label === '已保存' ? 'saved' : 'pending';
  $('save').classList.toggle('has-error', !!issue && hasDirty);
  $('save').setAttribute('aria-label', `保存全部文件 · ${label}`);
  $('save').disabled = !project || transitioning || project.revoked || viewOnly;
  $('dirty-dot').hidden = !isText(active) || !project.session?.dirty(active);
  $('share-open').disabled = !project || transitioning;
  const annotationsAvailable = isText(active) && !transitioning && !project?.revoked;
  $('comments-toggle').disabled = $('review-open').disabled = !annotationsAvailable;
  $('sync-to-pdf').disabled = !annotationsAvailable;
  $('compile').disabled = guestMode || !project?.main || compiling || transitioning;
  $('compile').title = project ? `编译 ${project.main} (Ctrl / ⌘ + Enter)` : '编译主文档';
  $('compile').setAttribute('aria-busy', String(compiling));
  $('compile-label').textContent = compiling ? '编译中' : project?.pdfUrl ? '重新编译' : '编译';
  $('quick-compile').disabled = $('compile').disabled;
  $('project-picker').disabled = guestMode || transitioning || compiling;
  $('add-file').disabled = !project || transitioning || compiling;
  $('upload-images').disabled = !project || transitioning || compiling;
  $('choose-main').disabled = !project || transitioning || compiling;
  $('new-project').disabled = transitioning || compiling;
  $('import-project').disabled = transitioning || compiling;
  $('export-project').disabled = !project || transitioning || compiling;
  for (const proxy of document.querySelectorAll('[data-trigger]')) {
    const target = $(proxy.dataset.trigger);
    proxy.disabled = target.disabled || target.hidden;
  }
  const failed = project?.compileOk === false;
  const status = compiling ? '正在编译…' : failed ? (project.pdfUrl ? '编译失败，预览为上次成功版本' : '编译失败，请查看日志') :
    project && project.compiledRevision !== project.revision ? '有未编译更改' :
    project?.compileOk ? (project.buildSummary || '编译成功') : '';
  $('compile-status').textContent = guestMode && project ? (project.pdfUrl ? '项目发起人最近编译的 PDF' : '等待项目发起人编译') : status;
  $('compile-status').classList.toggle('failed', failed && !compiling);
  const online = project?.connection === 'online';
  $('collab-status').classList.toggle('online',online && !project?.revoked);
  $('collab-status').textContent = !project ? '' : project.revoked ? '邀请已撤销' : online ?
    `${project.count || 1} 个编辑窗口在线` : project.connection === 'offline' ? '连接中断 · 正在重连' : '正在连接';
  const permissionDraft = typeof active?.permissionDraft === 'string';
  const recover = isText(active) && (active.conflict || permissionDraft || (project?.revoked || !online || issue) && project.session.dirty(active));
  $('draft-bar').hidden = !recover;
  $('draft-message').textContent = active?.conflict ? '此文件需要手动合并，请先下载本地草稿。' :
    permissionDraft ? '权限变更前的未同步修改已留在此窗口，可下载草稿。' :
    project?.revoked ? '邀请已撤销，本次未同步的修改可下载。' : '修改保留在此窗口，等待同步。';
  $('use-latest').hidden = !active?.conflict || !!project?.revoked;
  editor.updateLock();
  $('visual-insert-reference').disabled = $('source').readOnly || $('source').inert;
  if (visualMode) visual.setReadOnly($('source').readOnly || sourceReadOnly(project?.me));
}
function saveAll(p = project) {
  if (!p) return Promise.resolve();
  if (p === project && !finishVisualEdit()) return Promise.reject(new Error('请先完成当前可视化编辑。'));
  const run = async () => {
    if (!dirty(p)) return;
    if (project === p) { saving = true; renderStatus(); }
    try {
      await p.session.flush();
      if (p === project) saveFailure = '';
    } catch (error) {
      if (p === project) saveFailure = error.message;
      throw error;
    } finally {
      if (p === project) { saving = false; renderStatus(); }
    }
  };
  saveQueue = saveQueue.catch(() => {}).then(run);
  return saveQueue;
}
function menu(open) {
  $('project-menu').hidden = !open;
  $('project-picker').setAttribute('aria-expanded',String(open));
}
function label(text, cls) {
  const item = document.createElement('span');
  item.textContent = text;
  if (cls) item.className = cls;
  return item;
}
function renderProjectList() {
  const focusedId = document.activeElement?.dataset.projectId;
  const items = projects.map(p => {
    const button = document.createElement('button');
    button.dataset.projectId = p.id;
    button.append(icon('folder'), label(p.name));
    if (p.id === project?.id) { button.className = 'selected'; button.append(icon('check')); }
    button.onclick = () => { menu(false); if (p.id !== project?.id) void openProject(p.id).catch(report); };
    return button;
  });
  $('project-list').replaceChildren(...items);
  if (focusedId) (items.find(item => item.dataset.projectId === focusedId) || $('project-picker')).focus();
}
function showProjectName(name) {
  project.name = name;
  $('project-name').textContent = name;
  document.title = name + ' · Quillmere';
  preview.setFilename(name);
  const listed = projects.find(item => item.id === project.id);
  if (listed) listed.name = name;
  renderProjectList();
}
function setView(next) {
  workbench.reveal(next);
  document.querySelector('.workspace').dataset.view = next;
  document.querySelectorAll('.mobile-tabs button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === next)));
}
function directoryOf(path) { return path.slice(0, Math.max(0, path.lastIndexOf('/'))); }
function relativeToMain(path) {
  const base = project.main.split('/').slice(0, -1);
  const target = path.split('/');
  let shared = 0;
  while (shared < base.length && base[shared] === target[shared]) shared++;
  return [...base.slice(shared).map(() => '..'), ...target.slice(shared)].join('/');
}
function showActive(forceSource = false) {
  const asset = active && !isText(active);
  const assetIcon = active?.kind === 'image' ? 'image' : 'file';
  const directory = directoryOf(active?.path || '');
  $('active-directory').hidden = !directory;
  $('active-directory').textContent = directory ? directory + ' /' : '';
  $('active-directory').title = directory;
  if (isText(active)) project.session.watch(active);
  editor.show(asset ? null : active, active?.path === project.main);
  project.cursors.refresh();
  project.comments.refresh();
  project.review.refresh();
  $('asset-view').hidden = !asset;
  $('editor-title').textContent = asset ? '资源预览' : '源码';
  $('editor-kind').replaceChildren(icon(asset ? assetIcon : 'code'));
  $('editor-pane').toggleAttribute('data-asset',!!asset);
  displayMode(!forceSource && preferVisual && supportsVisual() && !$('source').inert);
  $('find-toggle').hidden = !!asset;
  document.querySelector('.cursor-info').hidden = !!asset;
  $('tab-icon').replaceChildren(icon(asset ? assetIcon : 'texFile'));
  const image = $('asset-image');
  image.hidden = true;
  image.removeAttribute('src');
  if (!asset) return;
  $('find-bar').hidden = true;
  $('find-toggle').setAttribute('aria-expanded', 'false');
  const name = active.path.split('/').at(-1);
  const url = endpoint(project, '/asset?') + new URLSearchParams({path:active.path});
  $('active-filename').textContent = name; $('active-filename').title = active.path;
  $('asset-name').textContent = name;
  $('asset-path').value = active.path;
  $('asset-download').href = url; $('asset-download').download = name;
  $('asset-note').hidden = true;
  const reference = relativeToMain(active.path);
  const figure = /\.(?:png|jpe?g|pdf)$/i.test(active.path) && !/[#%{}~^]/.test(reference);
  $('asset-figure').hidden = !figure;
  if (figure) $('asset-reference').value = '\\includegraphics{' + reference + '}';
  if (active.kind === 'image') {
    image.alt = name;
    image.onerror = () => {
      image.hidden = true;
      $('asset-note').textContent = '图片预览失败，可以下载原文件查看。';
      $('asset-note').hidden = false;
    };
    image.hidden = false; image.src = url;
  }
}
function selectFile(path, {forceSource = false} = {}) {
  const next = project?.files.get(path);
  if (!next || transitioning || !leaveVisual()) return false;
  active = next;
  selectedDir = directoryOf(path);
  remember('file.' + project.id,path);
  setView('edit');
  showActive(forceSource);
  renderTree(); renderOutline(); renderStatus();
  return true;
}
function goToSourceLine(path,line) {
  if (!selectFile(path,{forceSource:true})) return;
  project.review.original(); editor.goLine(line);
}
function treeItem(kind, text, level, path) {
  const button = document.createElement('button');
  button.className = `tree-row ${kind}`;
  button.style.setProperty('--depth',level);
  button.title = path || text;
  if (kind !== 'file') {
    const collapsed = folds.has(path);
    button.setAttribute('aria-expanded',String(!collapsed));
    button.append(icon(collapsed ? 'chevronRight':'chevronDown','twisty'),icon(collapsed?'folder':'folderOpen'),label(text));
    button.onclick = () => { selectedDir = path.replace(/\/$/, ''); if (collapsed) folds.delete(path); else folds.add(path); renderTree(); };
  } else {
    button.setAttribute('aria-current',path === active?.path ? 'page' : 'false');
    const file = project.files.get(path);
    button.append(icon(file.kind === 'image' ? 'image' : isText(file) && path.toLowerCase().endsWith('.tex') ? 'texFile' : 'file'),label(text));
    button.onclick = () => selectFile(path);
  }
  return button;
}
function renderTree() {
  if (!project) return;
  const root = {dirs:new Map(), files:[]};
  function directoryNode(parts) {
    let node = root;
    for (const part of parts) {
      if (!node.dirs.has(part)) node.dirs.set(part,{dirs:new Map(),files:[]});
      node = node.dirs.get(part);
    }
    return node;
  }
  for (const dir of project.directories) directoryNode(dir.split('/'));
  for (const file of project.files.values()) {
    const parts = file.path.split('/');
    const node = directoryNode(parts.slice(0,-1));
    node.files.push([parts.at(-1),file.path]);
  }
  const out = document.createDocumentFragment();
  out.append(treeItem('root', project.name, 0, ''));
  function walk(node, level, prefix) {
    for (const [name, dir] of [...node.dirs].sort(([a],[b])=>a.localeCompare(b))) {
      const path = prefix + name + '/';
      out.append(treeItem('dir',name,level,path));
      if (!folds.has(path)) walk(dir,level+1,path);
    }
    for (const [name,path] of node.files.sort((a,b) => a[0].localeCompare(b[0]))) {
      out.append(treeItem('file',name,level,path));
    }
  }
  if (!folds.has('')) walk(root,1,'');
  $('file-tree').replaceChildren(out);
}
function renderOutline() {
  const out = document.createDocumentFragment();
  const levels = ['part','chapter','section','subsection','subsubsection'];
  let base = levels.length;
  const entries = [];
  const visited = new Set();
  function scan(path) {
    const file = project?.files.get(path);
    if (!isText(file) || visited.has(path)) return;
    visited.add(path);
    for (const [idx, line] of file.content.split('\n').entries()) {
      const code = line.replace(/(?<!\\)%.*/, '');
      for (const m of code.matchAll(/\\(part|chapter|section|subsection|subsubsection|input|include|subfile)\*?(?:\[[^\]]*\])?\{([^{}]+)\}/g)) {
        const level = levels.indexOf(m[1]);
        if (level === -1) {
          const ref = m[2].trim().replace(/^\.\//, '');
          const name = /\.[^/]+$/.test(ref) ? ref : ref + '.tex';
          const dirs = [directoryOf(project.main), directoryOf(path), ''];
          for (const dir of dirs) {
            const parts = [];
            for (const part of [dir,name].filter(Boolean).join('/').split('/')) {
              if (part === '..') parts.pop();
              else if (part !== '.' && part) parts.push(part);
            }
            const refPath = parts.join('/');
            if (project.files.has(refPath)) { scan(refPath); break; }
          }
        } else {
          base = Math.min(base,level);
          entries.push({level, text:m[2], path, line:idx + 1});
        }
      }
    }
  }
  scan(project?.main);
  if (active && !visited.has(active.path)) scan(active.path);
  for (const ent of entries) {
    const b = document.createElement('button');
    b.className = 'outline-row'; b.title = ent.text;
    b.style.setProperty('--depth', ent.level - base);
    const marker = label('§','outline-mark'); marker.setAttribute('aria-hidden','true');
    b.append(marker, label(ent.text));
    b.onclick = () => goToSourceLine(ent.path,ent.line);
    out.append(b);
  }
  if (!entries.length) out.append(label('文档暂无章节','outline-empty'));
  $('outline-items').replaceChildren(out);
}
function setLog(open) {
  $('log-drawer').hidden = !open;
  $('log-toggle').setAttribute('aria-expanded',String(open));
}
function showLog(log = '', errors = []) {
  $('log-text').textContent = log || '尚无编译记录。';
  const out = document.createDocumentFragment();
  for (const error of errors) {
    const candidate = String(error.file || project.main).replaceAll('\\','/').replace(/^\.\//,'');
    const file = project.files.has(candidate) ? candidate : [...project.files.keys()].find(p=>candidate.endsWith('/'+p));
    const line = Number(error.line);
    const canJump = isText(project.files.get(file)) && Number.isInteger(line) && line > 0;
    const row = document.createElement(canJump ? 'button' : 'div');
    row.className = 'error-item';
    row.textContent = (candidate ? candidate + (line > 0 ? ':'+line : '') + '  ' : '') + error.message;
    if (canJump) {
      row.title = '定位到错误行';
      row.onclick = () => goToSourceLine(file,line);
    }
    out.append(row);
  }
  $('error-list').replaceChildren(out);
}
function attachSession(p) {
  const getFile = () => p === project && isText(active) ? active : null;
  const getMember = () => p === project && !p.revoked ? p.me : null;
  const source = $('source');
  p.comments = createComments({source, panel:$('comments-panel'),toggle:$('comments-toggle'), getFile, getMember,
    getSession:() => p.session, report,
    request:(method, path, body) => api(endpoint(p,'/comments') + (method === 'GET' ? '?' + new URLSearchParams({path}) : ''),method,body)});
  p.review = createReviewPanel({root:$('review-panel'),source,getFile,getMember,
    getVersion:file => p.session?.cursorVersion(file), report,
    api:(method, arg) => method === 'GET' ? api(endpoint(p,'/reviews?') + new URLSearchParams({path:arg}))
      : api(endpoint(p,'/reviews'), method, arg)});
  p.cursors = createCursors({source:$('source'), roster:$('online-members'),
    getFile,
    getMemberId:() => p.me?.id,
    getSession:() => p.session,
    send:body => api(endpoint(p,'/cursor'),'POST',body)});
  let refreshing = false, refreshAgain = false, reloadPdf = false;
  async function refresh(type, data) {
    if (p !== project || p.revoked) return;
    if (type === 'comments' || type === 'reviews') {
      if (!data?.path || data.path === active?.path) {
        if (type === 'comments') p.comments.reload();
        else p.review.refresh(true);
      }
      return;
    }
    if (type === 'sync') { p.comments.reload(); p.review.refresh(true); }
    reloadPdf ||= type === 'pdf';
    refreshAgain = true;
    if (refreshing) return;
    refreshing = true;
    try {
      while (refreshAgain && p === project && !p.revoked) {
        const forcePdf = reloadPdf;
        refreshAgain = reloadPdf = false;
        const data = await api(endpoint(p));
        if (p !== project || p.revoked) return;
        for (const item of data.files) {
          if (!p.files.has(item.path)) p.files.set(item.path, isText(item) ? {...item,saved:item.content,readOnly:sourceReadOnly(p.me)} : item);
        }
        for (const dir of data.directories || []) p.directories.add(dir.replace(/\/$/, ''));
        if (data.name !== p.name) showProjectName(data.name);
        p.main = data.main; p.engine = data.engine || p.engine;
        $('main-tag').hidden = active?.path !== p.main;
        renderTree(); renderOutline();
        const pdf = previewUrl(p,data);
        if (!compiling && (pdf !== p.pdfUrl || forcePdf && pdf)) {
          p.pdfUrl = pdf;
          if (pdf) void preview.open(pdf,p.name).catch(report);
          else preview.reset();
        }
        renderStatus();
      }
    } catch (error) { if (p === project && !p.revoked && error.status >= 500) report(error); }
    finally { refreshing = false; }
  }
  p.session = createCollaboration({
    base:endpoint(p), api, guest:guestMode, me:p.me,
    findFile:path => p.files.get(path), onMetadata:refresh,
    onPresence(data) { if (p === project) p.cursors.presence(data); },
    onAccess(me) {
      if (p !== project) return;
      p.me = me;
      for (const file of p.files.values()) file.readOnly = sourceReadOnly(me);
      p.comments.refresh(); p.review.refresh();
      renderStatus();
    },
    onRemote(file, before, op) {
      if (p !== project) return;
      p.revision++; editor.remote(file,before,op); renderOutline();
      if (visualMode && file === active) visual.refresh(editor.selection());
    },
    onState({connection,count,revoked}) {
      if (p !== project) return;
      Object.assign(p,{connection,count,revoked});
      p.cursors.connection(connection);
      p.comments.refresh(); p.review.refresh();
      if (revoked) {
        for (const file of p.files.values()) file.revoked = true;
        preview.reset(); preview.empty('邀请已撤销', '请联系项目发起人获取新的邀请链接');
      }
      if (!dirty(p)) saveFailure = '';
      renderStatus();
    },
  });
}
async function openProject(id, {autoCompile = true} = {}) {
  if (transitioning || compiling || !finishVisualEdit()) return;
  if (project && project.id !== id && (project.review.hasDraft() || project.comments.hasDraft()) &&
      !window.confirm('还有未提交的评论或修订草稿。离开这个项目会丢弃草稿，要继续吗？')) return;
  transitioning = true; editor.lock(true); renderStatus();
  let shouldCompile = false;
  try {
    await saveAll();
    const data = await api(endpoint({id}));
    const files = new Map(data.files.map(f => [f.path, isText(f) ? {...f,saved:f.content,readOnly:sourceReadOnly(data.me)} : f]));
    project?.session.close();
    project?.cursors.close();
    project?.comments.close();
    project?.review.close();
    if (visualMode) displayMode(false);
    active = null;
    project = {id:data.id, name:data.name, main:data.main, engine:data.engine || 'xelatex', files, me:data.me,
      directories:new Set((data.directories || []).map(d => d.replace(/\/$/, '')).filter(Boolean)), pdfUrl:previewUrl({id},data),
      revision:0, compiledRevision:0, compileOk:undefined};
    attachSession(project);
    saveFailure = ''; folds.clear(); preview.reset();
    showProjectName(data.name);
    showLog(); setLog(false);
    if (!guestMode) {
      remember('project',project.id);
      const url = new URL('/editor.html', location.origin);
      url.searchParams.set('project',project.id);
      history.replaceState(null,'',url);
    }
    const first = files.get(recalled('file.' + project.id)) || files.get(data.main) || files.values().next().value;
    active = first || null;
    selectedDir = active ? directoryOf(active.path) : '';
    showActive();
    renderTree(); renderOutline();
    if (project.pdfUrl) void preview.open(project.pdfUrl, project.name).catch(report);
    else if (guestMode) preview.empty('等待项目发起人编译', 'PDF 生成后会自动显示在此处');
    else shouldCompile = autoCompile && ['pdflatex', 'xelatex'].includes(project.engine) && !!project.main;
  } finally {
    transitioning = false; editor.lock(false); renderStatus();
  }
  if (shouldCompile) void compile().catch(report);
}
async function compile() {
  if (guestMode || !project || compiling || transitioning || !finishVisualEdit()) return;
  const p = project;
  const revision = p.revision;
  compiling = true; editor.lock(true); renderStatus();
  preview.empty('正在编译', '正在生成主文档的 PDF');
  try {
    await saveAll(p);
    const pending = api(endpoint(p,'/compile'), 'POST', {});
    editor.lock(false);
    if (visualMode) visual.setReadOnly($('source').readOnly);
    const result = await pending;
    if (p !== project) return;
    p.compileOk = result.ok;
    showLog(result.log || '',result.errors || []);
    if (result.ok) {
      const notes = result.warnings?.length || 0;
      p.buildSummary = ['编译成功', result.engine, notes ? `${notes} 条提示，见日志` : ''].filter(Boolean).join(' · ');
      p.compiledRevision = revision;
      p.pdfUrl = result.pdfUrl;
      if (result.pdfUrl) await preview.open(result.pdfUrl,p.name);
    } else {
      setLog(true);
      preview.empty('编译失败','请查看编译日志并修正源码');
    }
  } catch (error) {
    p.compileOk = false;
    showLog(error.message); setLog(true);
    preview.empty('编译失败','请查看编译日志');
    throw error;
  } finally {
    compiling = false; editor.lock(false); renderStatus();
  }
}
async function exportSource() {
  if (!project || compiling || transitioning || !finishVisualEdit()) return;
  const p = project;
  transitioning = true; editor.lock(true); menu(false); renderStatus();
  try {
    await saveAll(p);
    const res = await fetch(endpoint(p,'/source.zip'),{cache:'no-store'});
    if (!res.ok) throw new Error('导出源码失败');
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a'); a.href = url; a.download = p.name + '.zip';
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url),60000);
  } finally { transitioning = false; editor.lock(false); renderStatus(); }
}
function addParentDirectories(path) {
  const parts = path.split('/');
  for (let i = 1; i < parts.length; i++) project.directories.add(parts.slice(0, i).join('/'));
}
const transfers = createTransfers({
  async importZip(file, name) {
    await saveAll();
    const fresh = await importProjectZip(file, name);
    projects.push(fresh); renderProjectList();
    await openProject(fresh.id, {autoCompile:false});
    setView('edit');
  },
  async uploadImage(file, path) {
    const query = new URLSearchParams({path});
    const result = await api(endpoint(project,'/images?') + query, 'POST', file, file.type || 'application/octet-stream');
    project.files.set(result.path, {path:result.path, kind:result.kind});
    addParentDirectories(result.path);
    folds.delete('');
    let dir = directoryOf(result.path);
    while (dir) { folds.delete(dir + '/'); dir = directoryOf(dir); }
    project.revision++;
  },
  afterUpload() { renderTree(); renderStatus(); },
});
function openMainDialog() {
  if (!project || compiling || transitioning) return;
  menu(false);
  const select = $('main-select');
  const sources = [...project.files.keys()].filter(path => /\.tex$/i.test(path));
  sources.sort((a,b) => Number(b === project.main) - Number(a === project.main) || a.localeCompare(b));
  select.replaceChildren(...sources.map(path => new Option(path, path)));
  select.value = project.main;
  $('engine-select').value = project.engine;
  $('main-error').hidden = true;
  $('main-dialog').showModal();
  select.focus();
}
async function submitMain(event) {
  event.preventDefault();
  if (submitting) return;
  const path = $('main-select').value;
  const engine = $('engine-select').value;
  const mainChanged = path !== project.main;
  if (!mainChanged && engine === project.engine) { $('main-dialog').close(); return; }
  submitting = true; $('main-submit').disabled = true;
  $('main-error').hidden = true;
  try {
    await saveAll();
    await api(endpoint(project, '/main'), 'PUT', {path, engine});
    project.main = path; project.engine = engine; project.revision++;
    project.pdfUrl = null; project.compileOk = undefined;
    preview.reset(); showLog(); setLog(false);
    if (mainChanged) selectFile(path);
    $('main-dialog').close();
  } catch (error) {
    $('main-error').textContent = error.message; $('main-error').hidden = false;
  } finally { submitting = false; $('main-submit').disabled = false; }
}
function openDialog(kind) {
  if (transitioning || compiling) return;
  menu(false); dialogKind = kind;
  const isFile = kind === 'file';
  $('dialog-title').textContent = isFile ? '新建文件' : '新建项目';
  $('dialog-label').textContent = isFile ? '文件路径' : '项目名称';
  $('dialog-help').textContent = isFile ? '可输入子目录，例如 chapters/method.tex。' : '新项目会包含一份可以直接编译的主文档。';
  $('name-input').placeholder = isFile ? 'chapters/method.tex' : '我的论文';
  $('name-input').value = isFile && selectedDir ? selectedDir + '/' : '';
  $('dialog-error').hidden = true;
  $('name-dialog').showModal();
  $('name-input').focus();
}
async function submitName(event) {
  event.preventDefault();
  if (submitting) return;
  const name = $('name-input').value.trim();
  const displayError = message => { $('dialog-error').textContent = message; $('dialog-error').hidden = false; };
  if (!name) { displayError('请输入名称。'); return; }
  const isFile = dialogKind === 'file';
  if (isFile && project.files.has(name)) { displayError('同名文件已经存在。'); return; }
  submitting = true; $('dialog-submit').disabled = true;
  try {
    await saveAll();
    if (isFile) {
      const result = await api(endpoint(project,'/files'),'PUT',{path:name,content:'',createOnly:true});
      const path = result.path || name;
      if (!project.files.has(path)) project.files.set(path,{path,content:'',saved:''});
      addParentDirectories(path);
      project.revision++;
      folds.clear(); selectFile(path);
    } else {
      const fresh = await api('/api/projects','POST',{name});
      projects.push(fresh); renderProjectList();
      await openProject(fresh.id);
    }
    $('name-dialog').close();
  } catch (error) {
    displayError(error.message);
  } finally {
    submitting = false; $('dialog-submit').disabled = false;
  }
}
$('project-picker').onclick = async () => {
  const open = $('project-menu').hidden;
  menu(open);
  if (!open || guestMode) return;
  try {
    const list = await api('/api/projects');
    if ($('project-menu').hidden) return;
    projects = list.projects;
    renderProjectList();
  } catch (error) { report(error); }
};
async function returnToProjects() {
  if (guestMode) return;
  menu(false);
  await saveAll();
  location.assign('/');
}
$('project-home')?.addEventListener('click', event => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || guestMode) return;
  event.preventDefault();
  void returnToProjects().catch(report);
});
$('project-home-menu')?.addEventListener('click', () => void returnToProjects().catch(report));
for (const [trigger,panel] of [['find-toggle','find-bar'],['comments-toggle','comments-panel']]) {
  $(trigger).addEventListener('click', event => {
    if (!leaveVisual()) { event.stopImmediatePropagation(); return; }
    const revealingOpenPanel = !$('editor-pane').getClientRects().length && !$(panel).hidden;
    setView('edit');
    project?.review.original();
    if (revealingOpenPanel) {
      event.stopImmediatePropagation();
      if (panel === 'find-bar') $('find-input').focus();
    }
  }, true);
}
$('review-open').onclick = () => {
  if (!leaveVisual()) return;
  const editorWasVisible = $('editor-pane').getClientRects().length > 0;
  setView('edit');
  if (editorWasVisible && !$('review-panel').hidden) $('review-close').click();
  else project?.review.open();
};
for (const button of document.querySelectorAll('[data-editor-command], [data-trigger]')) {
  button.addEventListener('click', () => {
    const details = button.closest('details');
    if (details) details.open = false;
    if (button.dataset.trigger) $(button.dataset.trigger).click();
    else {
      setView('edit');
      const action = button.dataset.editorCommand;
      if (!visualMode) editor.command(action);
      else if (action === 'undo' || action === 'redo') {
        if (!finishVisualEdit()) return;
        editor.history(action === 'redo'); visual.refresh({offset:editor.caret()});
      } else visual.insert(action);
    }
  });
}
const commandMenus = document.querySelectorAll('.command-menu');
function closeOutsideMenus(event) {
  for (const details of commandMenus) if (!details.contains(event.target)) details.open = false;
  if (!event.target.closest('.project-control')) menu(false);
}
document.addEventListener('pointerdown', closeOutsideMenus);
document.addEventListener('focusin', closeOutsideMenus);
$('sync-to-pdf').addEventListener('click', event => {
  const draft = $('review-source');
  if (!draft || draft.hidden) return;
  if (draft.value !== $('source').value) {
    event.stopImmediatePropagation();
    report('修订草稿尚未排版，请先查看原文，或接受修订并重新编译。');
  } else project.review.original();
}, true);
bindSyncTeX({preview,getProject:() => project,getFile:() => active,api,endpoint,saveAll,report,
  showFile:goToSourceLine,
  showPdf:() => setView('preview')});
function downloadDraft(file, text = file.permissionDraft ?? file.content) {
  const url = URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));
  const a = document.createElement('a');
  a.href = url; a.download = '草稿-' + file.path.split('/').at(-1);
  document.body.append(a); a.click(); a.remove();
  if (text === file.permissionDraft) file.downloadedPermissionDraft = text;
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
$('draft-download').onclick = () => downloadDraft(active);
$('use-latest').onclick = async () => {
  const file = active, session = project.session;
  downloadDraft(file, file.content);
  $('use-latest').disabled = true;
  try { await session.useLatest(file); }
  catch (error) { report(error); }
  finally { $('use-latest').disabled = false; }
};
$('share-open').onclick = () => {
  if (guestMode || !project) return;
  $('share-dialog').showModal();
  void members.open(endpoint(project));
};
$('share-close').onclick = () => $('share-dialog').close();
document.addEventListener('keydown', e => {
  if (e.isComposing) return;
  if (e.key === 'Escape') {
    if (!$('project-menu').hidden) { menu(false); $('project-picker').focus(); }
    for (const details of commandMenus) if (details.open) { details.open = false; details.querySelector('summary').focus(); }
  }
  if (document.querySelector('dialog[open]')) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault(); void saveAll().catch(report);
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); void compile().catch(report); }
});
$('new-project').onclick = () => openDialog('project');
$('import-project').onclick = () => { menu(false); transfers.open('import'); };
$('upload-images').onclick = () => transfers.open('upload', selectedDir, project.directories);
$('choose-main').onclick = openMainDialog;
$('main-form').onsubmit = submitMain;
$('main-close').onclick = $('main-cancel').onclick = () => { if (!submitting) $('main-dialog').close(); };
$('main-dialog').addEventListener('cancel', event => { if (submitting) event.preventDefault(); });
for (const [field,control] of [['asset-path','copy-path'],['asset-reference','copy-reference']]) {
  $(field).onclick = event => event.currentTarget.select();
  $(control).onclick = async () => {
    try { await navigator.clipboard.writeText($(field).value); report('已复制'); }
    catch { $(field).focus(); $(field).select(); report('已选中文本，按 Ctrl+C 或 ⌘C 复制。'); }
  };
}
$('add-file').onclick = () => openDialog('file');
$('export-project').onclick = () => void exportSource().catch(report);
$('dialog-close').onclick = $('dialog-cancel').onclick = () => { if (!submitting) $('name-dialog').close(); };
$('name-dialog').addEventListener('cancel', e => { if (submitting) e.preventDefault(); });
$('name-form').onsubmit = submitName;
$('save').onclick = () => void saveAll().catch(report);
$('compile').onclick = () => void compile().catch(report);
$('quick-compile').onclick = () => { setView('preview'); $('compile').click(); };
$('log-toggle').onclick = () => setLog($('log-drawer').hidden);
$('close-log').onclick = () => setLog(false);
$('outline-toggle').onclick = () => {
  const items = $('outline-items'); items.hidden = !items.hidden;
  $('outline-toggle').setAttribute('aria-expanded',String(!items.hidden));
};
document.querySelectorAll('.mobile-tabs button').forEach(b => { b.onclick = () => setView(b.dataset.view); });
window.addEventListener('beforeunload', e => {
  const hasDraft = project && [...project.files.values()].some(file =>
    typeof file.permissionDraft === 'string' && file.permissionDraft !== file.downloadedPermissionDraft);
  if (dirty() || hasDraft || project?.comments.hasDraft() || visual.hasPending()) { e.preventDefault(); e.returnValue = true; }
});
window.addEventListener('hashchange', async () => {
  if (location.hash === initialHash || !guestMode && !location.hash.startsWith('#join=')) return;
  try { await saveAll(); location.reload(); }
  catch (error) {
    history.replaceState(null,'',location.pathname + location.search + initialHash);
    report(error);
  }
});
document.addEventListener('visibilitychange', () => { if (document.hidden && dirty()) void saveAll().catch(report); });

async function init() {
  renderStatus();
  if (guestMode) {
    if (!invitation) throw new Error('邀请链接格式不正确，请向项目发起人获取完整链接');
    await openProject(invitation[1],{autoCompile:false});
    return;
  }
  const data = await api('/api/projects');
  projects = data.projects; renderProjectList();
  const query = new URLSearchParams(location.search);
  if (query.has('project')) {
    await openProject(query.get('project'), {autoCompile:query.get('imported') !== '1'});
    return;
  }
  const first = projects.find(p=>p.id === recalled('project')) || projects.find(p=>p.id === data.defaultId) || projects[0];
  if (first) await openProject(first.id);
  else openDialog('project');
}
init().catch(error => {
  const message = guestMode && [401,403,404,410].includes(error.status) ? '邀请已失效，请联系项目发起人获取新链接。' : error.message;
  report(message); $('compile-status').textContent = message;
  if (guestMode) preview.empty('未能打开共享项目',message);
  else if (!project) preview.empty('未能打开项目', '点击左上角 Quillmere 返回项目首页');
});

