import {bindRhineReadouts} from './rhine-readouts.js';

function svg(tag, attributes) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

function cartridge(project, index) {
  const item = svg('g', {class:'rhine-item', role:'button', tabindex:'0',
    'aria-label':project.name, 'aria-pressed':'false', 'aria-controls':'rhine-detail',
    'data-index':index});
  const plate = svg('g', {class:'rhine-plate'});
  const optics = svg('g', {class:'rhine-optics'});
  const glass = svg('g', {'clip-path':'url(#rhine-glass)'});
  glass.append(svg('path', {class:'rhine-scan', d:'M0 118 110 -6', fill:'none', stroke:'#fffbed', 'stroke-width':'2'}));
  optics.append(svg('use', {href:'/rhine-cartridge.svg#optics'}), glass);
  plate.append(svg('use', {href:'/rhine-cartridge.svg#sleeve'}), optics);
  const serial = svg('text', {class:'rhine-card-number', x:5, y:6, 'font-size':9});
  serial.textContent = String(index + 1).padStart(3, '0');
  plate.append(svg('path', {class:'rhine-tab', d:'M0 -3H34L38 0V9H0Z'}), serial);
  // Fixed numbered tabs stay reachable even when the next card is raised.
  item.append(plate, svg('path', {class:'rhine-hit', d:'M-5 -19H40V16H-5Z'}),
    svg('path', {class:'rhine-edge-hit', d:'M40 -15H164V3H40Z'}),
    svg('path', {class:'rhine-face-hit', d:'M-5 -79H164V-14H-5Z'}));
  return item;
}

function fillRack(layer, projects, first, narrow) {
  layer.ownerSVGElement.setAttribute('viewBox', narrow ? '128 0 384 300' : '0 0 640 300');
  const rows = document.createDocumentFragment();
  // Paint back to front, with three plain dividers between numbered sleeves.
  const firstSlot = 1 - projects.length;
  for (let depth = -24; depth <= 24; depth++) {
    const row = svg('g', {transform:`translate(${237 + depth * 13} ${174 + depth * 5.5}) skewY(-18)`});
    row.append(svg('use', {href:'#rhine-sides', 'aria-hidden':'true'}));
    const column = (depth - firstSlot) / 4;
    const project = Number.isInteger(column) && projects[column];
    const slot = project ? cartridge(project, first + column)
      : svg('use', {class:'rhine-divider', href:'/rhine-cartridge.svg#sleeve', 'aria-hidden':'true'});
    slot.dataset.depth = depth;
    row.append(slot);
    rows.append(row);
  }
  layer.replaceChildren(rows);
}

export function bindRhineArchive({management, editorUrl, setProjectDate}) {
  const $ = id => document.getElementById(id);
  const layer = $('rhine-plates'), detail = $('rhine-detail');
  const previous = $('rhine-prev'), next = $('rhine-next');
  const narrow = matchMedia('(max-width: 640px)');
  let entries = [], current = -1, start = -1;
  let hoverTimer;
  bindRhineReadouts($('rhine-title'), $('rhine-serial'));

  function cancelHover() {
    clearTimeout(hoverTimer);
  }

  function select(index, focus = false) {
    cancelHover();
    if (index < 0 || index >= entries.length) return;
    const count = narrow.matches ? 2 : 4;
    const first = Math.floor(index / count) * count;
    if (first !== start) {
      start = first;
      fillRack(layer, entries.slice(first, first + count), first, narrow.matches);
    }
    current = index;
    const project = entries[index];
    const cards = layer.querySelectorAll('.rhine-item');
    const active = cards[index - first];
    for (const item of cards) {
      const selected = item === active;
      item.setAttribute('aria-pressed', String(selected));
      item.querySelector('.rhine-plate').classList.toggle('is-selected', selected);
    }
    const lift = [0, 19, 11, 5];
    for (const divider of layer.querySelectorAll('.rhine-divider')) {
      const distance = Math.abs(Number(divider.dataset.depth) - Number(active.dataset.depth));
      divider.style.setProperty('--lift', -(lift[distance] ?? 0) + 'px');
    }
    management.closeMenu();
    detail.hidden = false;
    $('rhine-serial').textContent = 'No. ' + String(index + 1).padStart(3, '0');
    $('rhine-title').textContent = $('rhine-title').title = project.name;
    $('rhine-main').textContent = project.main || '—';
    $('rhine-title').scrollTop = $('rhine-main').scrollTop = 0;
    setProjectDate($('rhine-updated'), project);
    $('rhine-open').href = editorUrl(project.id);
    $('rhine-manage').replaceChildren(management.rowControls(project));
    $('rhine-position').textContent = (index + 1) + ' / ' + entries.length;
    previous.disabled = index === 0;
    next.disabled = index === entries.length - 1;
    if (focus) active.focus({preventScroll:true});
  }

  function fromCard(event) {
    cancelHover();
    const card = event.target.closest('.rhine-item');
    if (card && Number(card.dataset.index) !== current) select(Number(card.dataset.index));
  }
  // Wait for the pointer to settle so crossing adjacent sleeves on the way
  // to the detail panel doesn't change which manuscript its buttons act on.
  layer.addEventListener('pointermove', event => {
    cancelHover();
    if (event.pointerType === 'touch') return;
    const card = event.target.closest('.rhine-item');
    if (!card) return;
    const index = Number(card.dataset.index);
    if (index !== current) hoverTimer = setTimeout(() => select(index), 90);
  });
  layer.addEventListener('pointerleave', cancelHover);
  layer.addEventListener('pointercancel', cancelHover);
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
      cancelHover();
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
        $('rhine-title').removeAttribute('title');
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
