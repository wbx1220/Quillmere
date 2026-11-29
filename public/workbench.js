const storageKey = 'moye.workbench.v1';
const layouts = ['split', 'edit', 'preview'];
const defaultRatio = 0.5;

function readPreferences() {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(storageKey)); } catch {}
  return {
    layout: layouts.includes(saved?.layout) ? saved.layout : 'split',
    filesOpen: saved?.filesOpen !== false,
    ratio: Number.isFinite(saved?.ratio) && saved.ratio > 0 && saved.ratio < 1 ? saved.ratio : defaultRatio,
  };
}

export function createWorkbench() {
  const workspace = document.querySelector('.workspace');
  const sidebar = workspace.querySelector('.files-pane');
  const editor = workspace.querySelector('.editor-pane');
  const preview = workspace.querySelector('.preview-pane');
  const divider = document.getElementById('pane-divider');
  const splitTools = divider.parentElement;
  const syncActions = splitTools.querySelector('.sync-actions');
  const editorTools = editor.querySelector('.editor-tools'), buildTools = preview.querySelector('.build-tools');
  const filesButton = document.getElementById('files-toggle');
  const layoutButton = document.getElementById('layout-toggle');
  const menu = document.getElementById('layout-menu');
  const choices = [...menu.querySelectorAll('[data-layout-choice]')];
  const mobile = matchMedia('(max-width: 770px)');
  const prefs = readPreferences();
  let drag = null;

  function remember() {
    try { localStorage.setItem(storageKey, JSON.stringify(prefs)); } catch {}
  }

  function splitBounds() {
    if (mobile.matches || prefs.layout !== 'split') return null;
    const editorRect = editor.getBoundingClientRect();
    const total = editorRect.width + preview.getBoundingClientRect().width;
    if (!total) return null;
    // Prioritize a usable editing width. On compact desktops both panes still fit.
    const min = Math.min(320 / total, 0.5);
    const max = 1 - Math.min(280 / total, 0.5);
    return {left:editorRect.left, total, min, max};
  }

  function applyRatio(ratio, bounds, keep = false) {
    if (!bounds) return;
    const applied = Math.min(bounds.max, Math.max(bounds.min, ratio));
    if (keep) prefs.ratio = applied;
    const percent = Math.round(applied * 100);
    workspace.style.setProperty('--editor-track', applied * 100 + 'fr');
    workspace.style.setProperty('--preview-track', (1 - applied) * 100 + 'fr');
    divider.setAttribute('aria-valuemin', String(Math.round(bounds.min * 100)));
    divider.setAttribute('aria-valuemax', String(Math.round(bounds.max * 100)));
    divider.setAttribute('aria-valuenow', String(percent));
    divider.setAttribute('aria-valuetext', '源码占 ' + percent + '%');
  }

  function fileButtonState(mobileView = workspace.dataset.view) {
    const open = mobile.matches ? mobileView === 'files' : prefs.filesOpen;
    filesButton.setAttribute('aria-expanded', String(open));
    const label = open ? '收起文件栏' : '展开文件栏';
    filesButton.title = label;
    filesButton.setAttribute('aria-label', label);
  }

  function placeSyncActions(view = workspace.dataset.view) {
    const visible = mobile.matches ? view : prefs.layout;
    const host = visible === 'edit' ? editorTools : visible === 'preview' ? buildTools : splitTools;
    if (syncActions.parentElement !== host) host.append(syncActions);
  }

  function updateLayout() {
    workspace.dataset.layout = prefs.layout;
    workspace.dataset.files = prefs.filesOpen ? 'open' : 'closed';
    for (const button of choices) {
      button.setAttribute('aria-checked', String(button.dataset.layoutChoice === prefs.layout));
    }
    fileButtonState();
    placeSyncActions();
    applyRatio(prefs.ratio, splitBounds());
  }

  function closeMenu(returnFocus = false) {
    menu.hidden = true;
    layoutButton.setAttribute('aria-expanded', 'false');
    if (returnFocus) layoutButton.focus();
  }

  function openMenu() {
    menu.hidden = false;
    layoutButton.setAttribute('aria-expanded', 'true');
    menu.querySelector('[aria-checked="true"]')?.focus();
  }

  function selectLayout(layout) {
    prefs.layout = layout;
    updateLayout();
    remember();
  }

  filesButton.addEventListener('click', () => {
    if (mobile.matches) {
      const next = workspace.dataset.view === 'files' ? 'edit' : 'files';
      document.querySelector('.mobile-tabs [data-view="' + next + '"]')?.click();
      return;
    }
    prefs.filesOpen = !prefs.filesOpen;
    updateLayout();
    remember();
  });

  layoutButton.setAttribute('aria-haspopup','menu');
  menu.setAttribute('role','menu');
  menu.setAttribute('aria-labelledby', layoutButton.id);
  for (const button of choices) {
    button.setAttribute('role', 'menuitemradio');
    button.tabIndex = -1;
    button.addEventListener('click', () => {
      selectLayout(button.dataset.layoutChoice);
      closeMenu(true);
    });
  }
  layoutButton.addEventListener('click', () => menu.hidden ? openMenu() : closeMenu());
  layoutButton.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      openMenu();
    }
  });
  menu.addEventListener('keydown', event => {
    const index = choices.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }
    let next;
    if (event.key === 'ArrowDown') next = (index + 1) % choices.length;
    if (event.key === 'ArrowUp') next = (index - 1 + choices.length) % choices.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = choices.length - 1;
    if (next !== undefined) { event.preventDefault(); choices[next].focus(); }
  });
  const outside = event => {
    if (!menu.hidden && !menu.contains(event.target) && !layoutButton.contains(event.target)) closeMenu();
  };
  document.addEventListener('pointerdown', outside);
  document.addEventListener('focusin', outside);

  function finishDrag(event) {
    if (!drag || event.pointerId !== drag.id) return;
    drag = null;
    workspace.removeAttribute('data-resizing');
    if (divider.hasPointerCapture(event.pointerId)) divider.releasePointerCapture(event.pointerId);
    remember();
  }
  divider.addEventListener('pointerdown', event => {
    if (drag || event.button !== 0 || !event.isPrimary || event.target.closest('button,a,input,select')) return;
    const bounds = splitBounds();
    if (!bounds) return;
    event.preventDefault();
    divider.focus({preventScroll:true});
    drag = {id:event.pointerId, grab:event.clientX - editor.getBoundingClientRect().right};
    workspace.setAttribute('data-resizing', '');
    divider.setPointerCapture(event.pointerId);
  });
  divider.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return;
    const bounds = splitBounds();
    if (bounds) applyRatio((event.clientX - drag.grab - bounds.left) / bounds.total, bounds, true);
  });
  divider.addEventListener('pointerup', finishDrag);
  divider.addEventListener('pointercancel', finishDrag);
  divider.addEventListener('lostpointercapture', finishDrag);
  divider.addEventListener('dblclick', event => {
    if (event.target.closest('button,a,input,select')) return;
    prefs.ratio = defaultRatio;
    applyRatio(prefs.ratio, splitBounds());
    remember();
  });
  divider.addEventListener('keydown', event => {
    if (event.target !== divider) return;
    const bounds = splitBounds();
    if (!bounds) return;
    const ratio = editor.getBoundingClientRect().width / bounds.total;
    const step = (event.shiftKey ? 80 : 24) / bounds.total;
    let next;
    if (event.key === 'ArrowLeft') next = ratio - step;
    if (event.key === 'ArrowRight') next = ratio + step;
    if (event.key === 'Home') next = bounds.min;
    if (event.key === 'End') next = bounds.max;
    if (next === undefined) return;
    event.preventDefault();
    applyRatio(next, bounds, true);
    remember();
  });

  const resize = new ResizeObserver(() => applyRatio(prefs.ratio, splitBounds()));
  resize.observe(workspace);
  resize.observe(sidebar);
  mobile.addEventListener('change', () => {
    if (drag) finishDrag({pointerId:drag.id});
    closeMenu();
    updateLayout();
  });
  updateLayout();
  return {
    reveal(target) {
      if (mobile.matches) { fileButtonState(target); placeSyncActions(target); return; }
      if (prefs.layout !== 'split' && (target === 'edit' || target === 'preview') && target !== prefs.layout) {
        selectLayout(target);
      }
    },
  };
}
