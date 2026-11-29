function createPreview() {
  const $ = id => document.getElementById(id);
  const stage = $('pdf-stage'), canvasHost = $('pdf-page'), fallback = $('pdf-fallback');
  const download = $('download');
  let documentTask = null, documentPdf = null, renderTask = null;
  let generation = 0, renderEpoch = 0, page = 1, zoom = null, fitScale = 1;
  let library, resizeTimer, previousWidth = 0;
  let version = null, rendered = null, marker = null, centerMarker = false, onSource;

  function updateControls() {
    const count = documentPdf?.numPages ?? 0;
    $('page-counter').textContent = count ? `${page} / ${count}` : '— / —';
    $('previous-page').disabled = page <= 1 || !count;
    $('next-page').disabled = page >= count || !count;
    $('zoom-in').disabled = !count || (zoom !== null && zoom >= 3);
    $('zoom-out').disabled = !count || (zoom !== null && zoom <= 0.25);
    $('fit-page').disabled = !count;
    $('fit-page').textContent = zoom === null ? '适宽' : Math.round(zoom * 100) + '%';
  }

  function empty(message, hint) {
    if (documentPdf || !fallback.hidden) return;
    $('preview-message').textContent = message;
    $('preview-hint').textContent = hint || '';
    $('empty-preview').hidden = false;
    canvasHost.hidden = true;
  }

  function cancelRender() {
    renderEpoch++;
    renderTask?.cancel();
    renderTask = null;
  }

  function releaseDocument() {
    cancelRender();
    documentPdf = null;
    rendered = marker = version = null;
    const old = documentTask;
    documentTask = null;
    if (old) void old.destroy().catch(() => {});
  }

  function reset() {
    generation++;
    releaseDocument();
    fallback.hidden = true;
    fallback.removeAttribute('src');
    download.removeAttribute('href');
    download.setAttribute('aria-disabled', 'true');
    $('pdf-toolbar').hidden = false;
    canvasHost.replaceChildren();
    zoom = null;
    page = 1;
    updateControls();
    empty('等待编译', '编译主文档后即可预览 PDF');
  }

  function useNative(url) {
    cancelRender();
    rendered = null;
    canvasHost.hidden = true;
    $('empty-preview').hidden = true;
    $('pdf-toolbar').hidden = true;
    fallback.src = url;
    fallback.hidden = false;
  }

  // SyncTeX measures unrotated physical points from the top of the TeX page.
  // PDF.js converts PDF user coordinates to the rotated, scaled canvas viewport.
  function viewportPoint(x, y) {
    const {viewport, pdfPage} = rendered;
    const [left,,,top] = pdfPage.view;
    return viewport.convertToViewportPoint(left + x / pdfPage.userUnit, top - y / pdfPage.userUnit);
  }

  function inversePoint(event) {
    if (!rendered || !version || rendered.page !== page) throw new Error('请等待内置 PDF 预览载入后再定位。');
    const {canvas, viewport, pdfPage} = rendered;
    const rect = canvas.getBoundingClientRect(), bounds = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) throw new Error('请先打开 PDF 预览。');
    const visibleCenter = (a,b,c,d) => (Math.max(a,c) + Math.min(b,d)) / 2;
    const x = event?.clientX ?? visibleCenter(rect.left, rect.right, bounds.left, bounds.right);
    const y = event?.clientY ?? visibleCenter(rect.top, rect.bottom, bounds.top, bounds.bottom);
    const [px, py] = viewport.convertToPdfPoint(
      (x - rect.left) / rect.width * viewport.width, (y - rect.top) / rect.height * viewport.height);
    const [left,,,top] = pdfPage.view;
    return {page:rendered.page, version, x:(px - left) * pdfPage.userUnit, y:(top - py) * pdfPage.userUnit};
  }

  function paintMarker() {
    canvasHost.querySelector('.synctex-location')?.remove();
    if (!rendered || !marker || marker.page !== rendered.page || marker.version !== version) return;
    const {canvas, viewport} = rendered;
    const {x,y,width,height} = marker;
    const [x1,y1] = viewportPoint(x,y), [x2,y2] = viewportPoint(x + width,y + height);
    const rect = document.createElement('div');
    rect.className = 'synctex-location'; rect.setAttribute('aria-hidden','true');
    const scaleX = canvas.clientWidth / viewport.width, scaleY = canvas.clientHeight / viewport.height;
    rect.style.left = Math.min(x1,x2) * scaleX + 'px';
    rect.style.top = Math.min(y1,y2) * scaleY + 'px';
    rect.style.width = Math.max(5, Math.abs(x2-x1) * scaleX) + 'px';
    rect.style.height = Math.max(5, Math.abs(y2-y1) * scaleY) + 'px';
    canvasHost.append(rect);
    if (centerMarker) {
      centerMarker = false;
      const mark = rect.getBoundingClientRect(), bounds = stage.getBoundingClientRect();
      if (mark.top < bounds.top || mark.bottom > bounds.bottom || mark.left < bounds.left || mark.right > bounds.right) {
        stage.scrollBy((mark.left+mark.right-bounds.left-bounds.right)/2, (mark.top+mark.bottom-bounds.top-bounds.bottom)/2);
      }
    }
  }

  async function draw(resetScroll = false) {
    if (!documentPdf || stage.clientWidth < 30) return;
    cancelRender();
    const epoch = renderEpoch;
    const target = documentPdf;
    try {
      const pdfPage = await target.getPage(page);
      if (epoch !== renderEpoch || target !== documentPdf) return;
      const style = getComputedStyle(stage);
      const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      const base = pdfPage.getViewport({scale: 1});
      // Reserve room for a scrollbar before inserting a taller page.
      const available = stage.clientWidth - padding - 4;
      fitScale = Math.max(.05, available / base.width);
      const viewport = pdfPage.getViewport({scale: zoom ?? fitScale});
      const density = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(15000000 / (viewport.width * viewport.height)));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(viewport.width * density));
      canvas.height = Math.max(1, Math.floor(viewport.height * density));
      canvas.style.width = Math.floor(viewport.width) + 'px';
      canvas.style.height = Math.floor(viewport.height) + 'px';
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', `PDF 第 ${page} 页`);
      canvas.title = '双击正文可定位到源码';
      canvas.addEventListener('dblclick', event => {
        if (rendered?.canvas === canvas && rendered.page === page && version && onSource) onSource(inversePoint(event));
      });
      const task = pdfPage.render({
        canvas, canvasContext: canvas.getContext('2d'), viewport,
        transform: density === 1 ? undefined : [density, 0, 0, density, 0, 0],
      });
      renderTask = task;
      await task.promise;
      if (epoch !== renderEpoch || target !== documentPdf) return;
      renderTask = null;
      canvasHost.replaceChildren(canvas);
      canvasHost.hidden = false;
      $('empty-preview').hidden = true;
      rendered = {canvas, viewport, pdfPage, page};
      if (resetScroll) stage.scrollTo(0, 0);
      paintMarker();
    } catch (error) {
      if (epoch === renderEpoch && error.name !== 'RenderingCancelledException') {
        useNative(download.href);
      }
    }
  }

  function setFilename(name) {
    download.download = name.replace(/\.tex$/i, '') + '.pdf';
  }

  async function open(pdfUrl, filename) {
    if (!pdfUrl) { reset(); return; }
    const url = new URL(pdfUrl, location.origin);
    if (url.origin !== location.origin) throw new Error('PDF 地址不属于本项目服务');
    const ticket = ++generation;
    releaseDocument();
    // Each compile can publish a fresh file at the same URL.
    url.searchParams.set('preview', String(Date.now()));
    download.href = url.href;
    setFilename(filename);
    download.setAttribute('aria-disabled', 'false');
    fallback.hidden = true;
    fallback.removeAttribute('src');
    $('pdf-toolbar').hidden = false;
    if (canvasHost.hidden) empty('正在载入 PDF', '');
    try {
      library ??= import('/vendor/pdfjs/pdf.mjs');
      const pdfjs = await library;
      if (ticket !== generation) return;
      pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.mjs';
      const task = pdfjs.getDocument({url: url.href, isEvalSupported: false, cMapUrl: '/vendor/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/vendor/pdfjs/standard_fonts/', wasmUrl: '/vendor/pdfjs/wasm/'});
      documentTask = task;
      const pdf = await task.promise;
      if (ticket !== generation) return;
      documentPdf = pdf;
      version = url.searchParams.get('v');
      page = Math.min(page, pdf.numPages);
      updateControls();
      await draw();
    } catch {
      if (ticket === generation) useNative(url.href);
    }
  }

  function changePage(offset) {
    if (!documentPdf) return;
    page = Math.max(1, Math.min(page + offset, documentPdf.numPages));
    updateControls();
    void draw(true);
  }
  function changeZoom(offset) {
    zoom = Math.min(3, Math.max(.25, Math.round(((zoom ?? fitScale) + offset) * 100) / 100));
    updateControls();
    void draw();
  }
  $('previous-page').addEventListener('click', () => changePage(-1));
  $('next-page').addEventListener('click', () => changePage(1));
  $('zoom-in').addEventListener('click', () => changeZoom(.15));
  $('zoom-out').addEventListener('click', () => changeZoom(-.15));
  $('fit-page').addEventListener('click', () => { zoom = null; updateControls(); void draw(true); });
  new ResizeObserver(entries => {
    const width = Math.round(entries[0].contentRect.width);
    if (!width) { previousWidth = 0; return; }
    if (width === previousWidth) return;
    previousWidth = width;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => void draw(), 110);
  }).observe(stage);
  async function showLocation(location) {
    if (!documentPdf || !fallback.hidden || !version || version !== location.version) throw new Error('PDF 已更新，请刷新预览后再定位。');
    if (location.page < 1 || location.page > documentPdf.numPages) throw new Error('定位页超出当前 PDF 范围。');
    marker = location; centerMarker = true;
    const changedPage = page !== location.page;
    page = location.page; updateControls();
    if (changedPage || !rendered || rendered.page !== page) await draw();
    else paintMarker();
  }
  return {open, reset, empty, draw, setFilename, showLocation, inversePoint, syncVersion:() => version,
    onSourceJump(callback) { onSource = callback; }};
}

export {createPreview};

