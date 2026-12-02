export function createPreview() {
  const $ = id => document.getElementById(id);
  const stage = $('pdf-stage'), host = $('pdf-page'), fallback = $('pdf-fallback');
  const download = $('download');
  const picker = $('page-picker'), pageInput = $('page-number');
  let library, documentTask, pdf, version, onSource;
  let sheets = [], page = 1, zoom = null, available = 0;
  let generation = 0, layoutVersion = 0, frame = 0, pinnedTop = null;
  let marker, markerNode;
  const resident = new Set();

  function updateControls() {
    const count = sheets.length;
    $('page-counter').textContent = count ? page + ' / ' + count : '— / —';
    picker.disabled = count < 2;
    picker.setAttribute('aria-label', count ? `第 ${page} 页，共 ${count} 页${count > 1 ? '，点击跳页' : ''}` : '等待 PDF');
    pageInput.max = String(count);
    if (!count) closePicker();
    $('proof-pages').textContent = count ? `共 ${count} 页` : '';
    $('proof-pages').hidden = !count;
    $('previous-page').disabled = !count || page === 1;
    $('next-page').disabled = !count || page === count;
    $('zoom-in').disabled = !count || (zoom !== null && zoom >= 3);
    $('zoom-out').disabled = !count || (zoom !== null && zoom <= .25);
    $('fit-page').disabled = !count;
    $('fit-page').textContent = zoom === null ? '适宽' : Math.round(zoom * 100) + '%';
  }

  function empty(message, hint) {
    if (pdf || !fallback.hidden) return;
    $('preview-message').textContent = message;
    $('preview-hint').textContent = hint || '';
    $('empty-preview').hidden = false;
    host.hidden = true;
  }

  function discard(sheet) {
    const job = sheet.job;
    sheet.job = null;
    job?.task?.cancel();
    sheet.element.replaceChildren();
    if (sheet.canvas) sheet.canvas.width = sheet.canvas.height = 0;
    sheet.canvas = sheet.viewport = null;
    sheet.pdfPage?.cleanup();
    sheet.pdfPage = null;
    resident.delete(sheet);
  }

  function release() {
    generation++;
    cancelAnimationFrame(frame);
    frame = 0;
    for (const sheet of resident) discard(sheet);
    sheets = [];
    marker = markerNode = pdf = version = pinnedTop = null;
    available = 0;
    host.replaceChildren();
    host.hidden = true;
    const old = documentTask;
    documentTask = null;
    if (old) void old.destroy().catch(() => {});
    updateControls();
  }

  function reset() {
    release();
    fallback.hidden = true;
    fallback.removeAttribute('src');
    download.removeAttribute('href');
    download.setAttribute('aria-disabled', 'true');
    $('pdf-toolbar').hidden = false;
    zoom = null;
    page = 1;
    stage.scrollTo(0, 0);
    empty('等待编译', '编译当前文档后即可预览 PDF');
  }

  function useNative() {
    release();
    $('empty-preview').hidden = true;
    $('pdf-toolbar').hidden = true;
    fallback.src = download.href;
    fallback.hidden = false;
  }

  // Every page owns a stable space in the document, including pages with no bitmap.
  // Binary search keeps scroll work proportional to the visible range in long papers.
  function pageAt(y) {
    let low = 0, high = sheets.length - 1;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (sheets[mid].element.getBoundingClientRect().bottom <= y) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  function position() {
    if (!sheets.length || !stage.clientHeight || host.hidden) return null;
    const top = stage.getBoundingClientRect().top;
    const index = pageAt(top);
    const rect = sheets[index].element.getBoundingClientRect();
    return rect.height ? {index, fraction:(top - rect.top) / rect.height} : null;
  }

  function restore(anchor) {
    if (!anchor || !sheets.length) return;
    const sheet = sheets[Math.min(anchor.index, sheets.length - 1)];
    const rect = sheet.element.getBoundingClientRect();
    stage.scrollTop += rect.top - stage.getBoundingClientRect().top + anchor.fraction * rect.height;
  }

  function scale(sheet) { return zoom ?? Math.max(.05, available / sheet.base.width); }

  function sizeSheet(sheet) {
    const factor = scale(sheet);
    sheet.element.style.width = Math.max(1, Math.floor(sheet.base.width * factor)) + 'px';
    sheet.element.style.height = Math.max(1, Math.floor(sheet.base.height * factor)) + 'px';
  }

  function layout(force = false, anchor = position()) {
    if (!sheets.length || stage.clientWidth < 30) return;
    const style = getComputedStyle(stage);
    const width = Math.max(1, stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 4);
    if (!force && width === available) return;
    const firstLayout = !available;
    available = width;
    layoutVersion++;
    for (const sheet of resident) {
      const job = sheet.job;
      sheet.job = null;
      job?.task?.cancel();
    }
    for (const sheet of sheets) sizeSheet(sheet);
    if (anchor) restore(anchor);
    else if (firstLayout) goToPage(page);
    if (pinnedTop !== null) pinnedTop = stage.scrollTop;
    paintMarker();
    schedule();
  }

  function goToPage(number) {
    const sheet = sheets[number - 1];
    if (!sheet) return;
    page = number;
    const pad = parseFloat(getComputedStyle(stage).paddingTop);
    stage.scrollTop += sheet.element.getBoundingClientRect().top - stage.getBoundingClientRect().top - pad;
    pinnedTop = stage.scrollTop;
    updateControls();
    schedule();
  }

  function closePicker(focus = false) {
    pageInput.hidden = true;
    picker.hidden = false;
    if (focus) picker.focus();
  }

  function paintMarker(center = false) {
    markerNode?.remove();
    markerNode = null;
    const sheet = marker && sheets[marker.page - 1];
    if (!sheet?.viewport || !sheet.canvas || marker.version !== version) return;
    const {viewport, pdfPage, canvas} = sheet;
    const [left,,,top] = pdfPage.view;
    const point = (x,y) => viewport.convertToViewportPoint(left + x / pdfPage.userUnit, top - y / pdfPage.userUnit);
    const {x,y,width,height} = marker;
    const [x1,y1] = point(x,y), [x2,y2] = point(x + width,y + height);
    const node = document.createElement('div');
    node.className = 'synctex-location';
    node.setAttribute('aria-hidden','true');
    const sx = canvas.clientWidth / viewport.width, sy = canvas.clientHeight / viewport.height;
    node.style.left = Math.min(x1,x2) * sx + 'px';
    node.style.top = Math.min(y1,y2) * sy + 'px';
    node.style.width = Math.max(5,Math.abs(x2-x1) * sx) + 'px';
    node.style.height = Math.max(5,Math.abs(y2-y1) * sy) + 'px';
    sheet.element.append(node);
    markerNode = node;
    if (center) {
      const mark = node.getBoundingClientRect(), bounds = stage.getBoundingClientRect();
      if (mark.top < bounds.top || mark.bottom > bounds.bottom || mark.left < bounds.left || mark.right > bounds.right) {
        stage.scrollBy((mark.left+mark.right-bounds.left-bounds.right)/2, (mark.top+mark.bottom-bounds.top-bounds.bottom)/2);
      }
      pinnedTop = stage.scrollTop;
    }
  }

  function inversePoint(event, sheet = sheets[page - 1]) {
    if (!sheet?.canvas || !version) throw new Error('请等待当前页载入后再定位。');
    const {canvas, viewport, pdfPage} = sheet;
    const rect = canvas.getBoundingClientRect(), bounds = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) throw new Error('请先打开 PDF 预览。');
    const visibleCenter = (a,b,c,d) => (Math.max(a,c) + Math.min(b,d)) / 2;
    const x = event?.clientX ?? visibleCenter(rect.left, rect.right, bounds.left, bounds.right);
    const y = event?.clientY ?? visibleCenter(rect.top, rect.bottom, bounds.top, bounds.bottom);
    const [px,py] = viewport.convertToPdfPoint((x-rect.left) / rect.width * viewport.width, (y-rect.top) / rect.height * viewport.height);
    const [left,,,top] = pdfPage.view;
    return {page:sheet.number, version, x:(px-left) * pdfPage.userUnit, y:(top-py) * pdfPage.userUnit};
  }

  async function renderSheet(sheet, job) {
    const pdfPage = sheet.pdfPage || await pdf.getPage(sheet.number);
    if (sheet.job !== job) return;
    sheet.pdfPage = pdfPage;
    const base = pdfPage.getViewport({scale:1});
    if (sheet.base.width !== base.width || sheet.base.height !== base.height) {
      const anchor = position();
      sheet.base = base;
      sizeSheet(sheet);
      restore(anchor);
      if (pinnedTop !== null) pinnedTop = stage.scrollTop;
    }
    const viewport = pdfPage.getViewport({scale:scale(sheet)});
    const density = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(10000000 / (viewport.width * viewport.height)));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width * density));
    canvas.height = Math.max(1, Math.floor(viewport.height * density));
    canvas.setAttribute('role','img');
    canvas.setAttribute('aria-label','PDF 第 ' + sheet.number + ' 页');
    canvas.title = '双击正文可定位到源码';
    canvas.ondblclick = event => { if (sheet.canvas === canvas && version) onSource?.(inversePoint(event,sheet)); };
    job.task = pdfPage.render({canvas, canvasContext:canvas.getContext('2d'), viewport,
      transform:density === 1 ? undefined : [density,0,0,density,0,0]});
    try {
      await job.task.promise;
      if (sheet.job !== job) return;
      if (sheet.canvas) sheet.canvas.width = sheet.canvas.height = 0;
      sheet.element.replaceChildren(canvas);
      sheet.canvas = canvas;
      sheet.viewport = viewport;
      sheet.drawn = layoutVersion;
      if (marker?.page === sheet.number) paintMarker();
    } finally {
      if (sheet.canvas !== canvas) canvas.width = canvas.height = 0;
    }
  }

  function ensureSheet(sheet) {
    if (sheet.canvas && sheet.drawn === layoutVersion) return;
    if (sheet.job) return sheet.job.promise;
    const job = {};
    sheet.job = job;
    resident.add(sheet);
    job.promise = renderSheet(sheet,job).catch(error => {
      if (sheet.job === job && error.name !== 'RenderingCancelledException') useNative();
    }).finally(() => {
      if (sheet.job === job) sheet.job = null;
      schedule();
    });
    return job.promise;
  }

  function refreshWindow() {
    if (!pdf || !sheets.length || !available || !stage.clientHeight || !stage.clientWidth) return;
    const bounds = stage.getBoundingClientRect();
    const first = pageAt(bounds.top), last = pageAt(bounds.bottom - 1);
    if (pinnedTop === null || Math.abs(stage.scrollTop - pinnedTop) > 1) {
      pinnedTop = null;
      const reading = stage.scrollTop <= 1 ? 1 :
        stage.scrollHeight - stage.clientHeight - stage.scrollTop <= 1 ? sheets.length :
        pageAt(bounds.top + stage.clientHeight / 2) + 1;
      if (reading !== page) { page = reading; updateControls(); }
    }
    const start = Math.max(0, first - 1), end = Math.min(sheets.length - 1, last + 1);
    for (const sheet of resident) if (sheet.number - 1 < start || sheet.number - 1 > end) discard(sheet);
    // Render what the writer is reading first. Keep at most two rasterizations in flight.
    const nearby = sheets.slice(start,end + 1).sort((a,b) => Math.abs(a.number-page) - Math.abs(b.number-page));
    let jobs = nearby.filter(sheet => sheet.job).length;
    for (const sheet of nearby) {
      if (jobs >= 2) break;
      if (!sheet.job && (!sheet.canvas || sheet.drawn !== layoutVersion)) { ensureSheet(sheet); jobs++; }
    }
  }

  function schedule() {
    if (!pdf || frame) return;
    frame = requestAnimationFrame(() => { frame = 0; refreshWindow(); });
  }

  function setFilename(name) { download.download = name.replace(/\.tex$/i,'') + '.pdf'; }

  async function open(pdfUrl, filename) {
    if (!pdfUrl) { reset(); return; }
    const url = new URL(pdfUrl, location.origin);
    if (url.origin !== location.origin) throw new Error('PDF 地址不属于本项目服务');
    const anchor = position();
    release();
    const ticket = generation;
    url.searchParams.set('preview', String(Date.now()));
    download.href = url.href;
    setFilename(filename);
    download.setAttribute('aria-disabled','false');
    fallback.hidden = true;
    fallback.removeAttribute('src');
    $('pdf-toolbar').hidden = false;
    empty('正在载入 PDF','');
    try {
      library ??= import('/vendor/pdfjs/pdf.mjs');
      const pdfjs = await library;
      if (ticket !== generation) return;
      pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.mjs';
      const task = pdfjs.getDocument({url:url.href, isEvalSupported:false, cMapUrl:'/vendor/pdfjs/cmaps/', cMapPacked:true,
        standardFontDataUrl:'/vendor/pdfjs/standard_fonts/', wasmUrl:'/vendor/pdfjs/wasm/'});
      documentTask = task;
      const doc = await task.promise;
      if (ticket !== generation) return;
      const first = await doc.getPage(1);
      if (ticket !== generation) return;
      pdf = doc;
      version = url.searchParams.get('v');
      const base = first.getViewport({scale:1});
      const fragment = document.createDocumentFragment();
      sheets = Array.from({length:doc.numPages}, (_,i) => {
        const element = document.createElement('div');
        element.className = 'pdf-sheet';
        element.dataset.page = String(i + 1);
        fragment.append(element);
        return {number:i + 1, element, base};
      });
      host.replaceChildren(fragment);
      host.hidden = false;
      $('empty-preview').hidden = true;
      page = Math.min(page,doc.numPages);
      updateControls();
      layout(true,anchor);
      if (available) await ensureSheet(sheets[page - 1]);
    } catch {
      if (ticket === generation) useNative();
    }
  }

  function changeZoom(offset) {
    if (!sheets.length || !available) return;
    const current = scale(sheets[page - 1]);
    zoom = Math.min(3, Math.max(.25, Math.round((current + offset) * 100) / 100));
    updateControls();
    layout(true);
  }
  $('previous-page').onclick = () => goToPage(page - 1);
  $('next-page').onclick = () => goToPage(page + 1);
  picker.onclick = () => {
    pageInput.value = String(page);
    picker.hidden = true;
    pageInput.hidden = false;
    pageInput.focus();
    pageInput.select();
  };
  $('page-jump').onsubmit = event => {
    event.preventDefault();
    const number = pageInput.valueAsNumber;
    if (!Number.isInteger(number) || number < 1 || number > sheets.length) return;
    goToPage(number);
    closePicker(true);
  };
  pageInput.onblur = () => closePicker();
  pageInput.onkeydown = event => {
    if (event.key === 'Escape') { event.preventDefault(); closePicker(true); }
  };
  $('zoom-in').onclick = () => changeZoom(.15);
  $('zoom-out').onclick = () => changeZoom(-.15);
  $('fit-page').onclick = () => { zoom = null; updateControls(); layout(true); };
  stage.addEventListener('scroll',schedule,{passive:true});
  new ResizeObserver(() => { layout(); schedule(); }).observe(stage);

  async function showLocation(location) {
    if (!pdf || !version || location.version !== version) throw new Error('PDF 已更新，请刷新预览后再定位。');
    const sheet = sheets[location.page - 1];
    if (!sheet) throw new Error('定位页超出当前 PDF 范围。');
    layout();
    marker = location;
    if (page !== sheet.number || !sheet.canvas) goToPage(sheet.number);
    await ensureSheet(sheet);
    if (marker === location) paintMarker(true);
  }

  return {open, reset, empty, setFilename, showLocation, inversePoint, syncVersion:() => version,
    onSourceJump(callback) { onSource = callback; }};
}
