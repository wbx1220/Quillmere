import {zipProjectName} from './api.js';

const $ = id => document.getElementById(id);
const imageFile = /\.(?:png|jpe?g|pdf)$/i;

export function createTransfers({importZip, uploadImage, afterUpload}) {
  const dialog = $('transfer-dialog');
  let mode, entries = [], busy = false;

  function message(error = '') {
    $('transfer-error').textContent = error;
    $('transfer-error').hidden = !error;
  }
  function destination() {
    return $('upload-dir').value.trim().replace(/\/+$/, '');
  }
  function targetPath(entry) {
    const directory = destination();
    return directory ? directory + '/' + entry.relative : entry.relative;
  }
  function refresh() {
    for (const id of ['zip-file', 'import-name', 'upload-dir', 'image-files', 'pick-folder', 'transfer-close', 'transfer-cancel']) {
      $(id).disabled = busy;
    }
    const upload = mode === 'upload';
    const complete = upload && entries.length > 0 && entries.every(item => item.state === 'done');
    $('transfer-submit').disabled = busy || (upload ? !entries.some(item => item.state === 'ready' || item.state === 'failed') : !$('zip-file').files.length);
    $('transfer-submit').textContent = busy ? (upload ? '上传中…' : '正在导入…') : (upload ? '上传图片' : '导入并打开');
    $('transfer-cancel').textContent = complete || entries.some(item => item.state === 'done') ? '完成' : '取消';
  }
  function showEntries() {
    const list = document.createDocumentFragment();
    for (const entry of entries) {
      const row = document.createElement('li');
      const name = document.createElement('span');
      name.className = 'upload-path';
      name.textContent = entry.donePath || targetPath(entry);
      const status = document.createElement('span');
      status.textContent = entry.note;
      status.className = 'upload-state ' + entry.state;
      row.append(name, status);
      list.append(row);
    }
    $('upload-list').replaceChildren(list);
    refresh();
  }
  function selectImages(files, fromFolder) {
    message(); $('transfer-status').textContent = '';
    entries = Array.from(files, file => {
      const relative = fromFolder ? file.webkitRelativePath || file.name : file.name;
      const error = !imageFile.test(file.name) ? '格式不支持' : file.size > 32 * 1024 * 1024 ? '超过 32 MiB' : '';
      return {file, relative, state: error ? 'skipped' : 'ready', note: error || '待上传'};
    });
    showEntries();
  }
  function open(nextMode, directory = '', directories = []) {
    mode = nextMode; entries = []; busy = false;
    $('transfer-form').reset(); message();
    $('transfer-status').textContent = '';
    $('transfer-title').textContent = mode === 'upload' ? '上传图片' : '导入 Overleaf ZIP';
    $('upload-fields').hidden = mode !== 'upload';
    $('import-fields').hidden = mode !== 'import';
    $('import-name').required = mode === 'import';
    $('upload-dir').value = directory;
    $('project-dirs').replaceChildren(...Array.from(directories).sort().map(path => new Option(path, path)));
    $('pick-folder').hidden = !('webkitdirectory' in $('image-folder'));
    showEntries();
    dialog.showModal();
    $(mode === 'import' ? 'zip-file' : 'upload-dir').focus();
  }
  $('zip-file').onchange = () => {
    const file = $('zip-file').files[0];
    $('import-name').value = zipProjectName(file);
    message(); refresh();
  };
  $('image-files').onchange = () => { $('image-folder').value = ''; selectImages($('image-files').files, false); };
  $('pick-folder').onclick = () => $('image-folder').click();
  $('image-folder').onchange = () => { $('image-files').value = ''; selectImages($('image-folder').files, true); };
  $('upload-dir').oninput = showEntries;
  $('transfer-close').onclick = $('transfer-cancel').onclick = () => { if (!busy) dialog.close(); };
  dialog.addEventListener('cancel', e => { if (busy) e.preventDefault(); });
  $('transfer-form').onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    busy = true; refresh(); message();
    try {
      if (mode === 'import') {
        const file = $('zip-file').files[0];
        const name = $('import-name').value.trim();
        await importZip(file, name);
        dialog.close();
      } else {
        const dir = destination();
        if (dir && dir.split('/').some(part => !part || part === '.' || part === '..' || /[\\:]/.test(part))) {
          throw new Error('请输入项目内的相对目录，如 figures/results。');
        }
        const queue = entries.filter(item => item.state === 'ready' || item.state === 'failed');
        let added = 0;
        for (const entry of queue) {
          const path = targetPath(entry);
          entry.state = 'pending'; entry.note = '正在上传'; showEntries();
          try {
            await uploadImage(entry.file, path);
            entry.state = 'done'; entry.note = '已上传'; entry.donePath = path; added++;
          } catch (error) {
            entry.state = 'failed'; entry.note = error.message;
          }
        }
        if (added) afterUpload();
        const success = entries.filter(item => item.state === 'done').length;
        $('transfer-status').textContent = `已上传 ${success} / ${entries.length} 个文件。`;
        showEntries();
      }
    } catch (error) { message(error.message); }
    finally { busy = false; refresh(); }
  };
  return {open};
}
