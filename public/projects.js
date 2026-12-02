import {api, importProjectZip, zipProjectName} from './api.js';
import {icon, populateIcons} from './icons.js';
import {projectActions} from './project-actions.js';
import {bindTemplateLibrary} from './templates.js';
import {bindRhineArchive} from './rhine-archive.js';

const $ = id => document.getElementById(id);
const clock = new Intl.DateTimeFormat('zh-CN', {hour:'2-digit', minute:'2-digit', hourCycle:'h23'});
const shortDate = new Intl.DateTimeFormat('zh-CN', {month:'short', day:'numeric'});
const fullDate = new Intl.DateTimeFormat('zh-CN', {dateStyle:'medium', timeStyle:'short'});
const requestedView = new URLSearchParams(location.search).get('state');
const view = ['archived', 'trashed'].includes(requestedView) ? requestedView : 'active';
let projects = [];
let loaded = false;
let requestNumber = 0;
const management = projectActions({view, getProjects:() => projects, changed, notice});
const archive = bindRhineArchive({management, editorUrl, setProjectDate(time, project) {
  const stamp = editTime(project);
  if (stamp) setEditDate(time, stamp, new Date());
  else {
    time.removeAttribute('datetime');
    time.removeAttribute('title');
    time.textContent = '—';
  }
}});
const usingArchive = () => document.documentElement.dataset.theme === 'rhine';

function editorUrl(id, imported = false) {
  const query = new URLSearchParams({project:id});
  if (imported) query.set('imported', '1');
  return '/editor.html?' + query;
}

function editTime(project) {
  const stamp = new Date(project.updatedAt ?? NaN).getTime();
  return Number.isFinite(stamp) ? stamp : 0;
}

function dateLabel(date, today) {
  if (date.toDateString() === today.toDateString()) return '今天 ' + clock.format(date);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return '昨天 ' + clock.format(date);
  return date.getFullYear() === today.getFullYear() ? shortDate.format(date) : date.toLocaleDateString('zh-CN');
}

function setEditDate(time, stamp, today) {
  const date = new Date(stamp);
  time.dateTime = date.toISOString();
  time.title = fullDate.format(date);
  time.textContent = dateLabel(date, today);
}

function showRecentProject(project, today) {
  const link = $('resume-project');
  link.hidden = !project;
  if (!project) {
    link.removeAttribute('href');
    link.removeAttribute('aria-label');
    $('resume-title').textContent = $('cover-title').textContent = $('resume-main').textContent = '';
    $('resume-date').replaceChildren();
    return;
  }
  link.href = editorUrl(project.id);
  link.setAttribute('aria-label', '继续写作《' + project.name + '》');
  $('resume-title').textContent = $('cover-title').textContent = project.name;
  $('resume-main').textContent = project.main || '';
  const time = $('resume-date');
  const stamp = editTime(project);
  time.hidden = !stamp;
  if (stamp) setEditDate(time, stamp, today);
}

function projectRow(project, today) {
  const row = document.createElement('tr');
  row.dataset.projectId = project.id;
  const link = document.createElement('a');
  link.className = 'project-link';
  link.href = editorUrl(project.id);
  link.title = project.name;
  const name = document.createElement('span');
  name.className = 'project-name';
  name.textContent = project.name;
  link.append(icon('texFile'), name);
  row.insertCell().append(link);

  const documentCell = row.insertCell();
  documentCell.className = 'document-column';
  const path = document.createElement('span');
  path.className = 'document-path';
  path.textContent = project.main || '—';
  path.title = project.main || '';
  documentCell.append(path);

  const dateCell = row.insertCell();
  dateCell.className = 'date-column';
  const stamp = editTime(project);
  if (stamp) {
    const time = document.createElement('time');
    setEditDate(time, stamp, today);
    dateCell.append(time);
  } else {
    dateCell.textContent = '—';
    dateCell.setAttribute('aria-label', '暂无编辑时间');
  }
  const actions = row.insertCell();
  actions.className = 'actions-column';
  actions.append(management.rowControls(project));
  return row;
}

function notice(text, error = false) {
  $('action-notice').textContent = text;
  $('action-notice').classList.toggle('error', error);
}

function changed(project, action, nextState) {
  if (action === 'copy' && view !== 'active') { location.assign('/'); return; }
  ++requestNumber;
  projects = projects.filter(item => item.id !== project.id);
  if ((project.state || nextState || view) === view) {
    projects.push(project);
    sortProjects();
    const filter = $('project-search').value.trim().toLocaleLowerCase();
    if (!project.name.toLocaleLowerCase().includes(filter)) $('project-search').value = '';
  }
  const result = {rename:'已保存项目名称', copy:'已创建副本', archive:'已归档', trash:'已移入回收站', restore:'已恢复到进行中'};
  notice(`${result[action]}「${project.name}」`);
  renderList(project.id);
  if (usingArchive() && archive.focusCurrent()) return;
  const row = document.querySelector(`tr[data-project-id="${CSS.escape(project.id)}"]`);
  const nextFocus = row?.querySelector('.row-more') || document.querySelector('.project-views [aria-current="page"]');
  nextFocus.focus({preventScroll:true});
}

function message(text, retry = false) {
  $('list-status').textContent = text;
  $('list-message').hidden = !text;
  $('retry-projects').hidden = !retry;
}

function renderList(preferredId) {
  management.closeMenu();
  const query = $('project-search').value.trim().toLocaleLowerCase();
  const matches = projects.filter(project => project.name.toLocaleLowerCase().includes(query));
  const today = new Date();
  const rhine = usingArchive();
  showRecentProject(!rhine && view === 'active' && !query ? projects[0] : null, today);
  $('project-list').replaceChildren(...(rhine ? [] : matches.map(project => projectRow(project, today))));
  archive.update(rhine ? matches : [], preferredId);
  $('project-count').textContent = query ? `${matches.length} / ${projects.length} 个项目` : `${projects.length} 个项目`;
  const empty = {active:'还没有进行中的项目，可以新建论文或导入 Overleaf ZIP。', archived:'还没有已归档的项目。', trashed:'回收站是空的。'};
  if (!projects.length) message(empty[view]);
  else if (!matches.length) message('没有匹配的项目。');
  else message('');
}

function sortProjects() {
  // Older running services have no edit timestamps. Keep their last opened
  // project findable until they restart with the current server.
  let lastId;
  try { lastId = localStorage.getItem('moye.project'); } catch {}
  projects.sort((a, b) => editTime(b) - editTime(a) ||
    Number(!editTime(b) && b.id === lastId) - Number(!editTime(a) && a.id === lastId) ||
    a.name.localeCompare(b.name, 'zh-CN') || a.id.localeCompare(b.id));
}

async function loadProjects() {
  const current = ++requestNumber;
  try {
    const {projects:items} = await api(view === 'active' ? '/api/projects' : '/api/projects?state=' + view);
    if (current !== requestNumber) return;
    if (view !== 'active' && items.some(item => !item.state)) {
      throw new Error('请重启本地 Quillmere 服务以载入项目分类。');
    }
    projects = items;
    loaded = true;
    sortProjects();
    $('project-search').disabled = false;
    $('new-project').disabled = false;
    $('template-library').disabled = false;
    $('import-project').disabled = false;
    renderList();
  } catch (error) {
    if (current !== requestNumber) return;
    if (error.status === 403) {
      projects = [];
      loaded = false;
      archive.update([]);
      showRecentProject(null);
      $('project-list').replaceChildren();
      $('project-count').textContent = '';
      $('new-project').disabled = true;
      $('template-library').disabled = true;
      $('import-project').disabled = true;
    }
    $('project-search').disabled = true;
    message(error.message, true);
  }
}

function bindProjectDialog({button, dialog, form, name, submit, error, file}) {
  let busy = false;
  const submitText = submit.textContent;
  function refresh() {
    for (const input of form.elements) input.disabled = busy;
    submit.disabled = busy || !name.value.trim() || Boolean(file && !file.files.length);
    submit.textContent = busy ? (file ? '正在导入…' : '正在创建…') : submitText;
  }
  button.onclick = () => {
    form.reset();
    error.hidden = true;
    refresh();
    dialog.showModal();
    (file || name).focus();
  };
  for (const dismiss of form.querySelectorAll('[data-dismiss]')) {
    dismiss.onclick = () => dialog.close();
  }
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  form.addEventListener('input', () => { error.hidden = true; refresh(); });
  if (file) file.onchange = () => {
    name.value = zipProjectName(file.files[0]);
    error.hidden = true;
    refresh();
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || submit.disabled) return;
    busy = true;
    error.hidden = true;
    refresh();
    try {
      const title = name.value.trim();
      const project = file ? await importProjectZip(file.files[0], title) : await api('/api/projects', 'POST', {name:title});
      dialog.close();
      location.assign(editorUrl(project.id, Boolean(file)));
    } catch (failure) {
      error.textContent = failure.message;
      error.hidden = false;
    } finally {
      busy = false;
      refresh();
    }
  };
}

populateIcons();
$('library-heading').textContent = {active:'我的项目', archived:'已归档', trashed:'回收站'}[view];
for (const tab of document.querySelectorAll('.project-views a')) {
  if (tab.dataset.view === view) tab.setAttribute('aria-current','page');
  else tab.removeAttribute('aria-current');
}
bindProjectDialog({
  button:$('new-project'), dialog:$('name-dialog'), form:$('name-form'),
  name:$('name-input'), submit:$('dialog-submit'), error:$('dialog-error'),
});
bindProjectDialog({
  button:$('import-project'), dialog:$('transfer-dialog'), form:$('transfer-form'), file:$('zip-file'),
  name:$('import-name'), submit:$('transfer-submit'), error:$('transfer-error'),
});
bindTemplateLibrary({openProject:project => location.assign(editorUrl(project.id, true))});
$('project-search').oninput = () => renderList();
document.addEventListener('quillmere-theme', () => { if (loaded) renderList(); });
$('retry-projects').onclick = loadProjects;
document.addEventListener('visibilitychange', () => { if (!document.hidden) void loadProjects(); });
window.addEventListener('pageshow', event => { if (event.persisted) void loadProjects(); });
void loadProjects();
