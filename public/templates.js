import {api} from './api.js';

const labels = {journal:'期刊', conference:'会议'};
const resultPageSize = 30;
const normalize = value => value.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function externalLink(url, text) {
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = text;
  return link;
}

export function bindTemplateLibrary({openProject}) {
  const $ = id => document.getElementById(id);
  const trigger = $('template-library');
  const dialog = $('template-dialog');
  const search = $('template-search');
  const kind = $('template-kind');
  const year = $('template-year');
  const refresh = $('template-refresh');
  const list = $('template-list');
  const more = $('template-more');
  const close = $('template-close');
  const error = $('template-error');
  const status = $('template-progress');
  const results = list.parentElement;
  let templates = [], visible = resultPageSize, loading = false, creating = false;
  let loadError = '', createError = '';

  function showError() {
    error.textContent = createError || loadError;
    error.hidden = !error.textContent;
  }

  function updateControls() {
    refresh.disabled = loading || creating;
    refresh.textContent = loading ? '读取中…' : '刷新目录';
    for (const field of [search, kind, year, more, close]) field.disabled = creating;
    for (const action of list.querySelectorAll('button')) action.disabled = creating;
    list.setAttribute('aria-busy', String(loading || creating));
  }

  function fillYears() {
    const previous = year.value;
    const years = [...new Set(templates.map(item => item.year).filter(Boolean))].sort((a,b) => b-a);
    year.replaceChildren(new Option('全部', ''), ...years.map(value => new Option(value,value)),
      ...(templates.some(item => !item.year) ? [new Option('无年份', 'none')] : []));
    year.value = [...year.options].some(option => option.value === previous) ? previous : '';
  }

  async function useTemplate(item, button) {
    if (creating) return;
    creating = true;
    createError = '';
    showError();
    status.textContent = '正在下载并创建「' + item.title + '」…';
    updateControls();
    try {
      const project = await api('/api/projects', 'POST', {name:item.title.slice(0,120), templateId:item.id});
      dialog.close();
      openProject(project);
    } catch (failure) {
      createError = '无法使用「' + item.title + '」。' + failure.message;
      showError();
    } finally {
      creating = false;
      status.textContent = '';
      updateControls();
      if (dialog.open && createError) (button.isConnected ? button : search).focus({preventScroll:true});
    }
  }

  function row(item) {
    const entry = document.createElement('li');
    entry.className = 'template-entry';
    entry.dataset.templateId = item.id;
    const text = document.createElement('div');
    text.className = 'template-entry-text';
    const title = document.createElement('h3');
    title.textContent = item.title;
    const metadata = document.createElement('p');
    const version = item.version && String(item.version) !== String(item.year) ? item.version : '';
    metadata.textContent = [...new Set([labels[item.kind],item.publisher,item.year,item.stage,version].filter(Boolean))].join(' · ');
    const links = document.createElement('div');
    links.className = 'template-links';
    links.append(externalLink(item.sourceUrl,'官方说明'), externalLink(item.downloadUrl,'下载模板'));
    text.append(title, metadata, links);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'primary-button';
    button.textContent = '使用模板';
    button.onclick = () => void useTemplate(item,button);
    entry.append(text,button);
    return entry;
  }

  function render() {
    const terms = normalize(search.value).split(' ').filter(Boolean);
    const matches = templates.filter(item => (!kind.value || item.kind === kind.value) &&
      (!year.value || String(item.year || 'none') === year.value) &&
      terms.every(term => item.searchText.includes(term)));
    const shown = matches.slice(0,visible);
    list.replaceChildren(...shown.map(row));
    more.hidden = shown.length === matches.length;
    $('template-count').textContent = !templates.length
      ? (loading ? '正在读取目录…' : '暂无可用模板')
      : matches.length ? '显示 ' + shown.length + ' / ' + matches.length + ' 个模板' : '没有匹配的模板';
    updateControls();
  }

  async function loadCatalog(force = false) {
    if (loading || creating) return;
    loading = true;
    loadError = '';
    showError();
    updateControls();
    try {
      const response = await api('/api/templates' + (force ? '?refresh=1' : ''));
      templates = response.templates.map(item => ({
        ...item,
        searchText: normalize([item.title,item.publisher,item.year,item.stage,item.version,...(item.aliases ?? [])].filter(Boolean).join(' ')),
      }));
      fillYears();
      if (response.refreshError) loadError = response.refreshError;
    } catch (failure) {
      loadError = '无法读取模板目录。' + failure.message;
    } finally {
      loading = false;
      render();
      showError();
    }
  }

  function filterChanged() {
    visible = resultPageSize;
    createError = '';
    showError();
    render();
    results.scrollTop = 0;
  }

  trigger.onclick = () => {
    createError = '';
    dialog.showModal();
    search.focus();
    void loadCatalog();
  };
  close.onclick = () => dialog.close();
  dialog.addEventListener('cancel', event => { if (creating) event.preventDefault(); });
  search.oninput = kind.onchange = year.onchange = filterChanged;
  refresh.onclick = () => void loadCatalog(true);
  more.onclick = () => {
    const firstNewResult = visible;
    visible += resultPageSize;
    render();
    list.children[firstNewResult]?.querySelector('button').focus();
  };
}
