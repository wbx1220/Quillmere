import {api} from './api.js';
import {icon} from './icons.js';

const actions = {
  rename: {label:'重命名', title:'重命名项目', submit:'保存名称', icon:'review'},
  copy: {label:'复制项目', title:'复制项目', submit:'创建副本', icon:'files'},
  archive: {label:'归档', title:'归档项目', submit:'归档', icon:'archive', state:'archived'},
  trash: {label:'移入回收站', title:'移入回收站', submit:'移入回收站', icon:'trash', state:'trashed'},
  restore: {label:'恢复到进行中', icon:'undo', state:'active'},
};

function copyName(original, projects) {
  const names = new Set(projects.map(project => project.name));
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '（副本）' : `（副本 ${n}）`;
    const prefix = original.slice(0, 120 - suffix.length).replace(/[\uD800-\uDBFF]$/u, '');
    if (!names.has(prefix + suffix)) return prefix + suffix;
  }
}

export function projectActions({view, getProjects, changed, notice}) {
  const $ = id => document.getElementById(id);
  const dialog = $('manage-dialog'), form = $('manage-form'), name = $('manage-name');
  let opened, selection, busy = false;

  function closeMenu(focus = false) {
    if (!opened) return;
    const {panel, trigger} = opened;
    opened = null;
    panel.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (focus) trigger.focus();
  }

  function toggle(panel, trigger) {
    const alreadyOpen = opened?.panel === panel;
    closeMenu();
    if (alreadyOpen) return;
    opened = {panel, trigger};
    panel.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    const rect = trigger.getBoundingClientRect();
    panel.classList.toggle('above', innerHeight - rect.bottom < panel.offsetHeight && rect.top > panel.offsetHeight);
  }

  document.addEventListener('pointerdown', event => {
    if (opened && !opened.trigger.parentElement?.contains(event.target)) closeMenu();
  });
  document.addEventListener('focusin', event => {
    if (opened && !opened.trigger.parentElement?.contains(event.target)) closeMenu();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && opened) {
      event.preventDefault();
      closeMenu(true);
    }
  });

  function refreshForm() {
    for (const control of form.elements) control.disabled = busy;
    $('manage-submit').disabled = busy || (name.required && !name.value.trim());
    $('manage-submit').textContent = busy ? '正在处理…' : actions[selection.action].submit;
  }

  async function openDialog(action, project) {
    closeMenu(true);
    const item = {action, project};
    selection = item;
    const named = action === 'rename' || action === 'copy';
    $('manage-title').textContent = actions[action].title;
    $('manage-name-field').hidden = !named;
    name.required = named;
    name.value = action === 'copy' ? copyName(project.name, getProjects()) : project.name;
    $('manage-submit').classList.toggle('trash', action === 'trash');
    const details = {
      rename:'',
      copy:'副本包含论文源文件、图片和编译设置，拥有独立的分享权限。',
      archive:`将「${project.name}」移至已归档？可以随时恢复到进行中。`,
      trash:`将「${project.name}」移入回收站？可以从回收站恢复，合作者仍可使用已有链接。`,
    };
    $('manage-details').textContent = details[action];
    $('manage-error').hidden = true;
    refreshForm();
    dialog.showModal();
    if (named) { name.focus(); name.select(); }
    else $('manage-cancel').focus();
    if (action === 'copy' && view !== 'active') {
      const suggested = name.value;
      try {
        const active = await api('/api/projects');
        if (dialog.open && selection === item && !busy && name.value === suggested) {
          name.value = copyName(project.name, active.projects);
          if (document.activeElement === name) name.select();
        }
      } catch { /* The user can still name a copy when the suggestion lookup fails. */ }
    }
  }

  async function apply(action, project, trigger) {
    if (busy) return;
    busy = true;
    if (dialog.open) refreshForm();
    if (trigger) trigger.disabled = true;
    try {
      const endpoint = '/api/projects/' + encodeURIComponent(project.id);
      const state = actions[action].state;
      const result = action === 'copy'
        ? await api(endpoint + '/copy', 'POST', {name:name.value.trim()})
        : await api(endpoint, 'PATCH', state ? {state} : {name:name.value.trim()});
      if (dialog.open) dialog.close();
      changed(result, action, state);
    } catch (error) {
      if (dialog.open) {
        $('manage-error').textContent = error.message;
        $('manage-error').hidden = false;
      } else notice(error.message, true);
    } finally {
      busy = false;
      if (dialog.open) refreshForm();
      if (trigger) trigger.disabled = false;
    }
  }

  for (const close of form.querySelectorAll('[data-dismiss]')) close.onclick = () => dialog.close();
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  name.oninput = () => { $('manage-error').hidden = true; refreshForm(); };
  form.onsubmit = event => {
    event.preventDefault();
    if (!$('manage-submit').disabled) void apply(selection.action, selection.project);
  };

  function actionButton(action, project) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.action = action;
    button.append(icon(actions[action].icon), actions[action].label);
    button.onclick = () => {
      if (busy) return;
      if (action === 'restore') { closeMenu(true); void apply(action, project, button); }
      else void openDialog(action, project);
    };
    return button;
  }

  function rowControls(project) {
    if (view === 'trashed') {
      const restore = actionButton('restore', project);
      restore.className = 'row-restore';
      restore.textContent = '恢复';
      restore.title = '恢复到进行中';
      return restore;
    }
    const wrap = document.createElement('div');
    wrap.className = 'action-wrap';
    const panel = document.createElement('div');
    panel.className = 'row-actions';
    panel.id = 'actions-' + project.id;
    panel.hidden = true;
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'row-more';
    trigger.title = '更多操作';
    trigger.setAttribute('aria-label', project.name + '的更多操作');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', panel.id);
    trigger.append(icon('more'));
    trigger.onclick = () => toggle(panel, trigger);
    const available = ['rename', 'copy', view === 'active' ? 'archive' : 'restore', 'trash'];
    panel.append(...available.map(action => actionButton(action, project)));
    wrap.append(trigger, panel);
    return wrap;
  }
  return {rowControls, closeMenu};
}
