const shapes = {
  more:'<circle cx="5" cy="12" r="1.25" fill="currentColor"/><circle cx="12" cy="12" r="1.25" fill="currentColor"/><circle cx="19" cy="12" r="1.25" fill="currentColor"/>',
  split:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>',
  share:'<circle cx="9" cy="8" r="3.2"/><path d="M2.5 20v-2a6.5 6.5 0 0 1 12.9 0v2M18 7v6m-3-3h6"/>',
  comment:'<path d="M4 4.5h16v12H11l-5.5 4v-4H4z"/><path d="M7.5 8.5h9m-9 4h6"/>',
  review:'<path d="M12 4H5v16h13v-6M10 14l1-4 7.2-7.2 3 3L14 13z"/>',
  settings:'<path d="M3 6h7m4 0h7M3 12h12m4 0h2M3 18h3m4 0h11"/><circle cx="12" cy="6" r="2"/><circle cx="17" cy="12" r="2"/><circle cx="8" cy="18" r="2"/>',
  undo:'<path d="m8 5-5 5 5 5m-5-5h10c4.5 0 7 2.7 7 7"/>',
  redo:'<path d="m16 5 5 5-5 5m5-5H11c-4.5 0-7 2.7-7 7"/>',
  arrowRight:'<path d="M4 12h15m-6-6 6 6-6 6"/>',
  arrowLeft:'<path d="M20 12H5m6-6-6 6 6 6"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  folderOpen: '<path d="M3 11V7a2 2 0 0 1 2-2h5l2 2h6a2 2 0 0 1 2 2"/><path d="M3 11h19l-3 8H5z"/>',
  files: '<path d="M15 3H8a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7z"/><path d="M14 3v5h5M4 8v12a1 1 0 0 0 1 1h9"/>',
  file: '<path d="M6 3h8l4 4v14H6zM14 3v5h4"/>',
  texFile: '<path d="M6 3h8l4 4v14H6zM14 3v5h4"/><path d="M8.5 12h7m-3.5 0v5m-1.5 0h3"/>',
  filePlus: '<path d="M12 3H6v18h12v-9m-3-7h6m-3-3v6M9 14h5"/>',
  plus:'<path d="M12 5v14M5 12h14"/>', minus:'<path d="M5 12h14"/>',
  chevronDown:'<path d="m6 9 6 6 6-6"/>',chevronUp:'<path d="m6 15 6-6 6 6"/>',
  chevronLeft:'<path d="m15 6-6 6 6 6"/>',chevronRight:'<path d="m9 6 6 6-6 6"/>',
  check:'<path d="m4 12 5 5L20 6"/>',
  checkCloud:'<path d="M5.7 17.7A4.5 4.5 0 0 1 6 8.9a6.2 6.2 0 0 1 12-.9 4.7 4.7 0 0 1-.1 9.2"/><path d="m9 15 2.2 2.2 4-4.2"/>',
  play:'<path d="m7 4 13 8-13 8z" fill="currentColor" stroke-linejoin="round"/>',
  spinner:'<path d="M20 12a8 8 0 1 1-8-8"/>',
  listTree:'<path d="M5 4v13a2 2 0 0 0 2 2h3M5 9h5m3-4h7m-7 7h7m-7 7h7"/>',
  code:'<path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-14-2 18"/>',
  search:'<circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5 5"/>',
  panel:'<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  download:'<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>',
  paper:'<path d="M6 2h9l4 4v16H6zM14 2v6h5M9 12h7m-7 4h5"/>',
  terminal:'<rect x="2.5" y="4" width="19" height="16" rx="2"/><path d="m6 9 3 3-3 3m6 0h5"/>',
  x:'<path d="m6 6 12 12M18 6 6 18"/>',
  archive:'<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v11h14V9m-10 4h6"/>',
  trash:'<path d="M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15M10 10v7m4-7v7"/>',
  upload:'<path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5"/>',
  image:'<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8" cy="9" r="1.5"/><path d="m4 17 5-5 3 3 3-4 5 6"/>',
  imagePlus:'<path d="M12 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5M4 17l5-5 4 4 3-3 4 4m-2-9V2m-3 3h6"/><circle cx="8" cy="9" r="1.3"/>',
};
function icon(name, cls) {
  const template = document.createElement('template');
  template.innerHTML = '<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">' + shapes[name] + '</svg>';
  const svg = template.content.firstElementChild;
  if (cls) svg.classList.add(cls);
  return svg;
}
function populateIcons() {
  for (const node of document.querySelectorAll('[data-icon]')) node.replaceChildren(icon(node.dataset.icon));
}

export {icon, populateIcons};

