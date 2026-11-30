import {icon} from './icons.js';

export function createFileActions({getProject, available, canManage, mutate, download, report}) {
  const $ = id => document.getElementById(id);
  const tree = $('file-tree'), menu = $('tree-file-menu'), dialog = $('tree-file-dialog');
  const name = $('tree-file-name'), submit = $('tree-file-submit'), error = $('tree-file-error');
  let opened = null, selected = null, busy = false;
  const items = () => [...menu.querySelectorAll('button:not([hidden])')];
  const lineFor = path => tree.querySelector(`[data-file-path="${CSS.escape(path)}"]`);
  const triggerFor = path => lineFor(path)?.querySelector('.tree-file-more');

  function closeMenu(focus = false) {
    if (!opened) return;
    const trigger = triggerFor(opened.path);
    opened = null;
    menu.hidden = true;
    trigger?.setAttribute('aria-expanded','false');
    if (focus) trigger?.focus();
  }
  function openMenu(line, point) {
    const project = getProject(), path = line.dataset.filePath;
    if (!available() || !project?.files.has(path)) return;
    closeMenu();
    opened = {project, path};
    for (const button of menu.querySelectorAll('button')) {
      button.hidden = button.dataset.action !== 'download' && !canManage();
    }
    const trigger = triggerFor(path), rect = trigger.getBoundingClientRect();
    trigger.setAttribute('aria-expanded','true');
    menu.hidden = false;
    const left = point?.x ?? rect.right - menu.offsetWidth;
    const top = point?.y ?? rect.bottom;
    menu.style.left = Math.max(4, Math.min(left, innerWidth - menu.offsetWidth - 4)) + 'px';
    menu.style.top = Math.max(4, Math.min(top, innerHeight - menu.offsetHeight - 4)) + 'px';
    items()[0].focus({preventScroll:true});
  }
  function wrap(button, path) {
    const line = document.createElement('div');
    line.className = 'tree-file-line';
    line.dataset.filePath = path;
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'tree-file-more';
    trigger.title = '文件操作';
    trigger.setAttribute('aria-label','文件操作：' + path);
    trigger.setAttribute('aria-haspopup','menu');
    trigger.setAttribute('aria-controls',menu.id);
    trigger.setAttribute('aria-expanded',String(opened?.path === path));
    trigger.append(icon('more'));
    line.append(button, trigger);
    return line;
  }
  tree.addEventListener('click', event => {
    const trigger = event.target.closest('.tree-file-more');
    if (!trigger) return;
    const line = trigger.closest('.tree-file-line');
    if (opened?.path === line.dataset.filePath) closeMenu(true);
    else openMenu(line);
  });
  tree.addEventListener('contextmenu', event => {
    const line = event.target.closest('.tree-file-line');
    if (!line) return;
    event.preventDefault();
    openMenu(line, {x:event.clientX,y:event.clientY});
  });
  tree.addEventListener('keydown', event => {
    const line = event.target.closest('.tree-file-line');
    if (line && (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey ||
        event.key === 'ArrowDown' && event.target.closest('.tree-file-more'))) {
      event.preventDefault(); openMenu(line);
    }
  });
  document.addEventListener('pointerdown', event => {
    if (opened && !menu.contains(event.target) && !triggerFor(opened.path)?.contains(event.target)) closeMenu();
  });
  menu.addEventListener('keydown', event => {
    const choices = items(), i = choices.indexOf(document.activeElement);
    if (event.key === 'Escape' || event.key === 'Tab') {
      closeMenu(true);
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); }
      return;
    }
    const next = {ArrowDown:(i + 1) % choices.length, ArrowUp:(i + choices.length - 1) % choices.length,
      Home:0, End:choices.length - 1}[event.key];
    if (next !== undefined) { event.preventDefault(); choices[next].focus(); }
  });
  window.addEventListener('resize', () => closeMenu());
  tree.addEventListener('scroll', () => closeMenu());

  menu.addEventListener('click', event => {
    const button = event.target.closest('button'), target = opened;
    if (!target || !button || button.hidden) return;
    closeMenu(true);
    const action = button.dataset.action;
    if (!available() || getProject() !== target.project) return;
    if (action === 'download') { void download(target.project, target.path).catch(report); return; }
    if (!canManage()) return;
    selected = {...target, action};
    const rename = action === 'rename';
    $('tree-file-title').textContent = rename ? '重命名文件' : '删除文件';
    $('tree-file-detail').textContent = rename ? target.path : `确定从项目中删除「${target.path}」？文件删除后无法从项目回收站恢复。`;
    $('tree-file-field').hidden = !rename;
    name.disabled = !rename;
    name.required = rename;
    name.value = target.path.split('/').at(-1);
    error.hidden = true;
    submit.dataset.action = action;
    submit.textContent = rename ? '保存名称' : '删除文件';
    dialog.showModal();
    if (rename) {
      name.focus(); const dot = name.value.lastIndexOf('.');
      name.setSelectionRange(0, dot > 0 ? dot : name.value.length);
    } else $('tree-file-cancel').focus();
  });
  $('tree-file-close').onclick = $('tree-file-cancel').onclick = () => { if (!busy) dialog.close(); };
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    const trigger = selected && triggerFor(selected.path);
    if (getProject() === selected?.project) (trigger || tree.querySelector('[aria-current=page]') || tree.firstElementChild)?.focus();
    selected = null;
  });
  $('tree-file-form').onsubmit = async event => {
    event.preventDefault();
    if (busy || !selected) return;
    const {project, path, action} = selected;
    busy = submit.disabled = true;
    const caption = submit.textContent;
    submit.textContent = action === 'rename' ? '正在重命名…' : '正在删除…';
    error.hidden = true;
    try {
      if (getProject() !== project || !project.files.has(path)) throw new Error('该文件已更改，请在文件列表中重新选择。');
      if (!canManage() || !available()) throw new Error('当前无法修改文件，请稍后重试。');
      let newPath;
      if (action === 'rename') {
        const base = name.value.trim();
        if (!base || /[/\\]/.test(base) || base === '.' || base === '..') throw new Error('请输入文件名，保留原目录。');
        newPath = path.slice(0,path.lastIndexOf('/') + 1) + base;
        if (newPath === path) { dialog.close(); return; }
      }
      await mutate(project, action, path, newPath);
      selected.path = newPath || path;
      dialog.close();
    } catch (e) { error.textContent = e.message; error.hidden = false; }
    finally { busy = submit.disabled = false; submit.textContent = caption; }
  };
  return {wrap, closeMenu};
}
