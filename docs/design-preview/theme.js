// Loaded only in the isolated demo app. Keep a choice across project navigation in this tab.
(() => {
  const themes = ['folio', 'nocturne', 'index'];
  const params = new URLSearchParams(location.search);
  const choice = params.get('design');
  const mode = params.get('demoMode');
  if (['source', 'visual'].includes(mode)) localStorage.setItem('moye.visual-mode', String(mode === 'visual'));
  if (themes.includes(choice)) sessionStorage.setItem('quillmere-demo-design', choice);
  const name = sessionStorage.getItem('quillmere-demo-design');
  if (!themes.includes(name)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/design-preview/' + name + '.css';
  document.head.append(link);
})();
