import {bindRhineReadouts} from './rhine-readouts.js';

function svg(tag, attributes) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

function cartridge(project, index, column, count) {
  const pitch = Math.min(245, 600 / count);
  const scale = Math.min(1.55, (pitch - 12) / 170);
  const offset = column - (count - 1) / 2;
  const x = 320 + offset * pitch - 80 * scale;
  const y = 131 + offset * 14;
  const item = svg('g', {class:'rhine-item', role:'button', tabindex:'0',
    'aria-label':project.name, 'aria-pressed':'false', 'aria-controls':'rhine-detail',
    'data-index':index, transform:`translate(${x} ${y}) scale(${scale})`});
  const frame = svg('g', {transform:'skewY(-15)'});
  const plate = svg('g', {class:'rhine-plate'});
  const optics = svg('g', {class:'rhine-optics'});
  const glass = svg('g', {'clip-path':'url(#rhine-glass)'});
  glass.append(svg('path', {class:'rhine-scan', d:'M0 118 110 -6', fill:'none', stroke:'#fffbed', 'stroke-width':'2'}));
  optics.append(svg('use', {href:'/rhine-cartridge.svg#optics'}), glass);
  plate.append(svg('use', {href:'/rhine-cartridge.svg#sleeve'}), optics);
  const serial = svg('text', {class:'rhine-card-number', x:12, y:96, 'font-size':13});
  serial.textContent = String(index + 1).padStart(3, '0');
  // A fixed hit area covers both the raised and resting positions, so moving
  // the physical plate never interrupts a hover or steals a neighbour's hit.
  const hit = svg('path', {class:'rhine-hit', d:'M-6 -40H166V109H-6Z', fill:'transparent'});
  frame.append(svg('ellipse', {cx:83, cy:106, rx:99, ry:13, fill:'url(#rhine-shadow)', 'pointer-events':'none'}),
    plate, svg('use', {href:'/rhine-cartridge.svg#pocket'}), serial, hit);
  item.append(frame);
  return item;
}

export function bindRhineArchive({management, editorUrl, setProjectDate}) {
  const $ = id => document.getElementById(id);
  const layer = $('rhine-plates'), detail = $('rhine-detail');
  const previous = $('rhine-prev'), next = $('rhine-next');
  const narrow = matchMedia('(max-width: 640px)');
  let entries = [], current = -1, start = -1;
  bindRhineReadouts($('rhine-title'), $('rhine-serial'));

  function select(index, focus = false) {
    if (index < 0 || index >= entries.length) return;
    const count = narrow.matches ? 2 : 4;
    const first = Math.floor(index / count) * count;
    if (first !== start) {
      start = first;
      const spread = entries.slice(first, first + count);
      layer.replaceChildren(...spread.map((project, column) =>
        cartridge(project, first + column, column, spread.length)));
    }
    current = index;
    const project = entries[index];
    for (const item of layer.children) {
      const selected = Number(item.dataset.index) === index;
      item.setAttribute('aria-pressed', String(selected));
      const plate = item.querySelector('.rhine-plate');
      plate.classList.toggle('is-selected', selected);
      plate.style.setProperty('--lift', selected ? '-32px' : '0px');
    }
    management.closeMenu();
    detail.hidden = false;
    $('rhine-serial').textContent = 'No. ' + String(index + 1).padStart(3, '0');
    $('rhine-title').textContent = project.name;
    $('rhine-main').textContent = project.main || '—';
    setProjectDate($('rhine-updated'), project);
    $('rhine-open').href = editorUrl(project.id);
    $('rhine-manage').replaceChildren(management.rowControls(project));
    $('rhine-position').textContent = (index + 1) + ' / ' + entries.length;
    previous.disabled = index === 0;
    next.disabled = index === entries.length - 1;
    if (focus) layer.children[index - first].focus({preventScroll:true});
  }

  function fromCard(event) {
    const card = event.target.closest('.rhine-item');
    if (card && Number(card.dataset.index) !== current) select(Number(card.dataset.index));
  }
  // Replacing a spread under a stationary mouse emits pointerover. A real
  // movement may change the selection, a keyboard or arrow-button turn may not.
  layer.addEventListener('pointermove', event => { if (event.pointerType !== 'touch') fromCard(event); });
  layer.addEventListener('focusin', fromCard);
  layer.addEventListener('click', event => {
    if (!event.target.closest('.rhine-item')) return;
    fromCard(event);
    if (event.pointerType === 'mouse') $('rhine-open').click();
  });
  layer.addEventListener('keydown', event => {
    const index = Number(event.target.closest('.rhine-item')?.dataset.index);
    const keys = {ArrowLeft:index - 1, ArrowRight:index + 1, Home:0, End:entries.length - 1};
    if (Object.hasOwn(keys, event.key)) {
      event.preventDefault();
      select(keys[event.key], true);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      fromCard(event);
      if (event.key === 'Enter') $('rhine-open').click();
    }
  });
  previous.onclick = () => select(current - 1);
  next.onclick = () => select(current + 1);
  narrow.addEventListener('change', () => { start = -1; select(current); });

  return {
    update(projects, preferredId) {
      const id = preferredId ?? entries[current]?.id;
      const wasFocused = layer.contains(document.activeElement);
      entries = projects;
      start = -1;
      if (projects.length) {
        select(Math.max(0, projects.findIndex(project => project.id === id)), wasFocused);
      } else {
        current = -1;
        layer.replaceChildren();
        detail.hidden = true;
        for (const field of ['rhine-serial', 'rhine-title', 'rhine-main', 'rhine-updated']) $(field).textContent = '';
        $('rhine-updated').removeAttribute('datetime');
        $('rhine-updated').removeAttribute('title');
        $('rhine-open').removeAttribute('href');
        $('rhine-manage').replaceChildren();
        $('rhine-position').textContent = '';
        previous.disabled = next.disabled = true;
      }
    },
    focusCurrent() {
      const card = layer.querySelector('[aria-pressed="true"]');
      card?.focus({preventScroll:true});
      return Boolean(card);
    },
  };
}
