const shapes = {
  appearance:'<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" stroke="none"/>',
  more:'<circle cx="5" cy="12" r="1.25" fill="currentColor"/><circle cx="12" cy="12" r="1.25" fill="currentColor"/><circle cx="19" cy="12" r="1.25" fill="currentColor"/>',
  split:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>',
  share:'<circle cx="9" cy="8" r="3.2"/><path d="M2.5 20v-2a6.5 6.5 0 0 1 12.9 0v2M18 7v6m-3-3h6"/>',
  comment:'<path class="glyph-wash" d="M3 4h17v12h-9l-5 4v-4H3z"/><path d="M3 4h17v12h-9l-5 4v-4H3z"/><g class="glyph-ink"><path d="M7 8h9m-9 4h5"/></g>',
  review:'<path class="glyph-wash" d="M4 3h12v18H4z"/><path d="M12 3H4v18h13v-4M7 7h3m-3 4h2"/><g class="glyph-nib"><path d="m10 16 1-4.2L18.7 4l2.8 2.8-7.9 7.9zM16.8 6l2.7 2.7"/></g>',
  settings:'<path d="M3 6h7m4 0h7M3 12h12m4 0h2M3 18h3m4 0h11"/><circle cx="12" cy="6" r="2"/><circle cx="17" cy="12" r="2"/><circle cx="8" cy="18" r="2"/>',
  undo:'<path d="m8 5-5 5 5 5m-5-5h10c4.5 0 7 2.7 7 7"/>',
  redo:'<path d="m16 5 5 5-5 5m5-5H11c-4.5 0-7 2.7-7 7"/>',
  arrowRight:'<path d="M4 12h15m-6-6 6 6-6 6"/>',
  arrowLeft:'<path d="M20 12H5m6-6-6 6 6 6"/>',
  folder: '<path class="glyph-wash" d="M2.5 8h18v11h-18z"/><path d="M3 11V5h6l2 2h9v4"/><path class="glyph-flap" d="M3 10h18l-2 9H4z"/>',
  folderOpen: '<path d="M3 11V7a2 2 0 0 1 2-2h5l2 2h6a2 2 0 0 1 2 2"/><path d="M3 11h19l-3 8H5z"/>',
  files: '<path class="glyph-wash" d="M7 3h9l4 4v11H7z"/><path d="M3.5 7v14H16"/><g class="glyph-page"><path d="M7 3h9l4 4v11H7zM15 3v5h5m-10 4h6"/></g>',
  library:'<path class="glyph-wash" d="M3 4h4v15H3zm7 1h3v14h-3z"/><path d="M2 21h20M3 18V4h4v14m3 0V5h3v13m3-13 2-.6 3.5 13-2 .6zM3 8h4"/>',
  bookOpen:'<path class="glyph-wash" d="M12 6c2-2 6-2.5 9-2v14c-3-.6-6-.2-9 2z"/><path d="M12 6C9 4 5 3.5 2.5 4.2v14c3-.6 6 .1 9.5 2z"/><g class="glyph-page"><path d="M12 6c3-2 6.5-2.5 9.5-1.8v14c-3-.6-6 .1-9.5 2zM15.5 8.5l3-.5"/></g>',
  nib:'<path class="glyph-wash" d="m3 21 3.3-10 6.1-3.1 4.4 4.4-3.1 6.1z"/><path d="m3 21 3.3-10 6-3 4 4-3 6zM3 21l6.9-6.9m2.4-6.2 3.5-4 4.4 4.4-4 3.5"/><circle cx="10.8" cy="13.2" r="1.4"/>',
  file: '<path d="M6 3h8l4 4v14H6zM14 3v5h4"/>',
  texFile: '<path d="M6 3h8l4 4v14H6zM14 3v5h4"/><path d="M8.5 12h7m-3.5 0v5m-1.5 0h3"/>',
  filePlus: '<path d="M12 3H6v18h12v-9m-3-7h6m-3-3v6M9 14h5"/>',
  plus:'<path d="M12 5v14M5 12h14"/>', minus:'<path d="M5 12h14"/>',
  chevronDown:'<path d="m6 9 6 6 6-6"/>',chevronUp:'<path d="m6 15 6-6 6 6"/>',
  chevronLeft:'<path d="m15 6-6 6 6 6"/>',chevronRight:'<path d="m9 6 6 6-6 6"/>',
  check:'<path d="m4 12 5 5L20 6"/>',
  checkCloud:'<path class="glyph-wash" d="M4 4h13l3 3v13H4z"/><path d="M8 20H4V4h13l3 3v4M8 4v6h8V4"/><path class="glyph-check" pathLength="1" d="m11 17 3 3 7-7"/>',
  press:'<path class="glyph-wash" d="M3 10h18v7H3z"/><g class="glyph-feed"><path d="M7 9V3h10v6M10 6h4"/></g><path d="M6 17H3v-7h18v7h-3m-12-2h12"/><path class="glyph-proof" d="M7 15v6h10v-6m-7 3h4"/>',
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
  archive:'<path class="glyph-wash" d="M4 7h16v13H4z"/><path d="M4 9v11h16V9m-11 4h6"/><path class="glyph-lid" d="M2.5 4h19v5h-19z"/>',
  trash:'<path d="M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15M10 10v7m4-7v7"/>',
  upload:'<path class="glyph-wash" d="M3 15h18v6H3z"/><path d="M3 15v5h18v-5"/><path class="glyph-lift" d="M12 15V3m-5 5 5-5 5 5"/>',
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

