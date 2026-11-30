const designs = [
  {id: 'folio', title: 'Folio', name: '纸上书房', accent: '#832f40', text: '暖白纸色、宋体标题与酒红细线，把最近编辑的论文排成一份书目。'},
  {id: 'nocturne', title: 'Nocturne', name: '夜航', accent: '#ac6c30', text: '深墨色的源码区配琥珀色操作提示，白色 PDF 校样在暗处仍一眼可辨。'},
  {id: 'index', title: 'Index', name: '蓝线索引', accent: '#224bd3', text: '钴蓝、直角与清晰的网格，把论文目录和编辑工具组织成一套索引。'},
];
const viewNames = {home: '项目首页', source: '源码与 PDF', visual: '可视化编辑'};
const live = document.documentElement.hasAttribute('data-demo');
const dialog = document.querySelector('dialog');
let view = 'home';
let expanded = 0;

function picture(design) { return design.id + '-' + view + '.png'; }
function showLarge(index) {
  expanded = index;
  const design = designs[index];
  const title = design.title + ' · ' + design.name + ' / ' + viewNames[view];
  document.querySelector('#large-title').textContent = title;
  const image = document.querySelector('#large-image');
  image.src = picture(design);
  image.alt = title;
  if (!dialog.open) dialog.showModal();
}
function render() {
  const articles = designs.map((design, i) => {
    const article = document.createElement('article');
    article.style.setProperty('--accent', design.accent);
    article.innerHTML = '<div class="title"><h2></h2><span class="cn"></span></div>' +
      '<button class="shot" type="button"><img width="1440" height="900"></button><p></p>';
    article.querySelector('h2').textContent = design.title;
    article.querySelector('.cn').textContent = design.name;
    article.querySelector('p').textContent = design.text;
    const image = article.querySelector('img');
    image.alt = design.name + ' · ' + viewNames[view];
    image.src = picture(design);
    const button = article.querySelector('button');
    button.setAttribute('aria-label', '放大' + image.alt);
    button.addEventListener('click', () => showLarge(i));
    if (live) {
      const link = document.createElement('a');
      link.className = 'live';
      link.href = (view === 'home' ? '/?design=' : '/editor.html?project=research-notes&design=') + design.id;
      if (view !== 'home') link.href += '&demoMode=' + view;
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = '试用' + design.name + ' ↗';
      article.append(link);
    }
    return article;
  });
  document.querySelector('#designs').replaceChildren(...articles);
}
for (const button of document.querySelectorAll('[data-view]')) {
  button.addEventListener('click', () => {
    view = button.dataset.view;
    for (const choice of document.querySelectorAll('[data-view]')) {
      choice.setAttribute('aria-pressed', String(choice === button));
    }
    render();
  });
}
document.querySelector('#swap').addEventListener('click', () => showLarge((expanded + 1) % designs.length));
document.querySelector('#close').addEventListener('click', () => dialog.close());
document.querySelector('.demo-note').hidden = !live;
render();
