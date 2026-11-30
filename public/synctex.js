export function bindSyncTeX({preview, getProject, getFile, api, endpoint, saveAll, report, showFile, showPdf}) {
  const source = document.getElementById('source');
  let ticket = 0;
  async function locate(forward, point) {
    const request = ++ticket, project = getProject(), file = getFile();
    const version = point?.version || preview.syncVersion();
    if (!project || !version) throw new Error('请先编译并打开内置 PDF 预览。');
    const proof = project.pdfUrl;
    if (!proof) throw new Error('请先打开当前编译入口的 PDF。');
    const params = new URL(proof,location.origin).searchParams;
    params.set('v',version);
    const text = file?.content;
    if (forward) {
      if (typeof text !== 'string') throw new Error('请先选择要定位的源文件。');
      const head = source.selectionDirection === 'backward' ? source.selectionStart : source.selectionEnd;
      const line = source.value.slice(0,head).split('\n').length;
      params.set('path',file.path); params.set('line',line);
    } else {
      const {page,x,y} = point || preview.inversePoint();
      params.set('page',page); params.set('x',x); params.set('y',y);
    }
    await saveAll(project);
    if (getProject() !== project || project.pdfUrl !== proof || ticket !== request) return;
    const result = await api(endpoint(project,'/synctex?') + params);
    if (getProject() !== project || project.pdfUrl !== proof || ticket !== request || version !== preview.syncVersion()) return;
    if (forward) {
      if (file !== getFile() || text !== file.content) return;
      showPdf(); await preview.showLocation(result);
    } else {
      const target = project.files.get(result.path);
      if (typeof target?.content !== 'string') throw new Error('定位结果不属于可编辑的项目文本。');
      if (project.session.dirty(target)) throw new Error('源码正在改变，请重新编译再定位。');
      showFile(result.path,result.line);
    }
  }
  const forward = () => void locate(true).catch(report);
  const backward = point => void locate(false,point).catch(report);
  document.getElementById('sync-to-pdf').addEventListener('click',forward);
  document.getElementById('sync-to-source').addEventListener('click',() => backward());
  preview.onSourceJump(backward);
  source.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.altKey && event.key.toLowerCase() === 'j') {
      event.preventDefault(); forward();
    }
  });
}
