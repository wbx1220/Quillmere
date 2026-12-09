import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createSourceArchive } from './archive.mjs';
import { compileProject } from './compiler.mjs';
import { prepareInstallation, installDependencies } from './tex-install.mjs';
import { Collaboration } from './collaboration.mjs';
import { CommentStore } from './comments.mjs';
import { ReviewStore } from './review.mjs';
import { querySyncTeX } from './synctex.mjs';
import { ProjectSharing, changeMembership, readMembership } from './sharing.mjs';
import { advanceCursors, updateCursor } from './presence.mjs';
import { extractProjectZip, hasDocumentClass, isProjectPathComponent, mainCandidates, maxZipBytes } from './import-zip.mjs';
import { createTemplateCatalog } from './template-catalog.mjs';

const appDir = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(process.env.LATEX_STUDIO_DATA || path.join(appDir, 'data'));
const projectsDir = path.join(dataDir, 'projects');
const templateDir = path.join(appDir, 'examples', 'paper');
const catalogFile = path.join(dataDir, 'template-index.json');
const templateCatalog = createTemplateCatalog({
  bundledFile:path.join(appDir,'templates.json'), cacheFile:catalogFile,
  cacheCatalog:catalog => writeJsonAtomic(catalogFile,catalog),
});
const defaultId = 'research-notes';
const defaultMain = 'main.tex';
const legacyEngine = 'xelatex';
const engines = new Set(['auto', 'pdflatex', 'xelatex', 'lualatex']);
const projectStates = new Set(['active', 'archived', 'trashed']);
const MiB = 1024 * 1024;
const textLimit = 4 * MiB;
const uploadLimit = 32 * MiB;
const textExtensions = new Set(['.tex', '.bib', '.sty', '.cls', '.bst', '.def', '.cfg', '.txt', '.md', '.csv', '.tsv', '.clo', '.ltx', '.bbx', '.cbx', '.lbx', '.ist', '.tikz', '.pgf', '.bbl']);
const imageTypes = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.pdf': 'application/pdf' };
const editQueues = new Map();
const compileQueues = new Map();
const installQueues = new Map();
const installOffers = new Map();
const shareQueues = new Map();
const pendingFileChanges = new Set();
const port = Number(process.env.PORT ?? 4317);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT 必须是 0 到 65535 之间的整数。');
const sharing = new ProjectSharing((req, res) => handleRequest(req, res, true), port);
const collaboration = new Collaboration({
  async read(id, name) {
    const file = await existingFile(locations(id).source, projectPathParts(name), true);
    const content = await editableText(file);
    if (content === null) throw problem(415, '此文件无法作为可编辑文本打开。');
    return content;
  },
  async write(id, name, content, before, parts) {
    await comments.prepareWrite(id, name, before, content, parts);
    await reviews.prepare(id, name, before, content, parts);
    return saveFile(id, { path: name, content });
  },
  onCommit(id, name, entry) {
    sharing.publish(id, 'operation', { path: name, epoch: entry.epoch, revision: entry.revision });
    if (advanceCursors(sharing.rooms.get(id), name, entry)) sharing.publishPresence(id);
  },
});
const projectDirectory = id => locations(id).dir;
const comments = new CommentStore({directory:projectDirectory,
  getDocument:(id, name, version) => collaboration.get(id, name, version)});
const reviews = new ReviewStore({directory:projectDirectory, collaboration, writeJson:writeJsonAtomic});

function problem(status, message) {
  return Object.assign(new Error(message), { status });
}

function serialized(queues, id, task) {
  const previous = queues.get(id) || Promise.resolve();
  const current = previous.catch(() => {}).then(async () => {
    if (queues === editQueues && pendingFileChanges.has(id)) await finishFileChange(id);
    return task();
  });
  queues.set(id, current);
  return current.finally(() => {
    if (queues.get(id) === current) queues.delete(id);
  });
}

async function infoAt(filename) {
  try {
    return await lstat(filename);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function validComponent(name) {
  return name.length > 0 && name.length <= 255 && !name.startsWith('.') && !/[. ]$/.test(name)
    && !/[<>:"/\\|?*\u0000-\u001f\u007f]/u.test(name)
    && !/^(con|prn|nul|aux|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(name);
}

function projectPathParts(name) {
  if (typeof name !== 'string' || !name.isWellFormed() || name.length > 1000) throw problem(400, '文件路径无效。');
  const parts = name.split('/');
  if (!parts.every(isProjectPathComponent)) throw problem(400, '请使用普通文件名，子目录用 / 分隔。');
  return parts;
}

async function directoryAt(dir) {
  const info = await infoAt(dir);
  if (!info?.isDirectory() || info.isSymbolicLink()) throw problem(404, '找不到目录。');
}

async function readTree(dir) {
  const files = [], directories = [];
  async function visit(parent, prefix) {
    for (const entry of await readdir(parent, { withFileTypes: true })) {
      if (!isProjectPathComponent(entry.name) || entry.isSymbolicLink()) continue;
      const relative = prefix + entry.name;
      if (entry.isDirectory()) {
        directories.push(relative);
        await visit(path.join(parent, entry.name), relative + '/');
      } else if (entry.isFile()) files.push(relative);
    }
  }
  await visit(dir, '');
  return { files, directories };
}

async function copyTree(source, destination) {
  await directoryAt(source);
  await mkdir(destination, { recursive: true });
  const { files, directories } = await readTree(source);
  for (const dir of directories) await mkdir(path.join(destination, dir), { recursive: true });
  for (const file of files) await copyFile(path.join(source, file), path.join(destination, file));
}

function validId(id) {
  return id === defaultId || /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
}

function locations(id) {
  if (!validId(id)) throw problem(404, '找不到项目。');
  const dir = path.join(projectsDir, id);
  return { dir, source: path.join(dir, 'source'), output: path.join(dir, 'output'), meta: path.join(dir, 'project.json') };
}

async function projectRecord(id) {
  const p = locations(id);
  await directoryAt(p.dir);
  if (!(await infoAt(p.meta))?.isFile()) throw problem(404, '找不到项目信息。');
  return { main: defaultMain, engine: legacyEngine, state: 'active', ...JSON.parse(await readFile(p.meta, 'utf8')) };
}

async function metadata(id) {
  const { name, main, engine, template } = await projectRecord(id);
  return { id, name, main, engine, template };
}

async function projectSummary(id, stateFilter) {
  const { name, main, engine, state } = await projectRecord(id);
  if (stateFilter && state !== stateFilter) return null;
  const { meta, source } = locations(id);
  let latest = (await lstat(meta)).mtime.getTime();
  await directoryAt(source);
  // File times also cover older projects and manuscripts edited outside the browser.
  // Output, sessions, and temporary writes must not move a paper up the list.
  const { files } = await readTree(source);
  for (let i = 0; i < files.length; i += 32) {
    const batch = await Promise.all(files.slice(i, i + 32).map(name => infoAt(path.join(source, name))));
    for (const info of batch) if (info?.isFile()) latest = Math.max(latest, info.mtime.getTime());
  }
  return { id, name, main, engine, state, updatedAt: new Date(latest).toISOString() };
}

function projectName(name) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 120) throw problem(400, '项目名称需为 1 到 120 个字符。');
  return name.trim();
}

async function createProject(id, name, { zip, original, selectedTemplate } = {}) {
  name = projectName(name);
  const staging = await mkdtemp(path.join(projectsDir, '.new-'));
  try {
    const source = path.join(staging, 'source');
    await mkdir(source);
    let main = original ? original.main : defaultMain;
    if (selectedTemplate) {
      main = selectedTemplate.main;
      const parts = projectPathParts(main);
      if (selectedTemplate.format === 'zip') {
        await extractProjectZip(selectedTemplate.bytes, source);
        const filename = await existingFile(source, parts, true).catch(error => {
          if (error.status !== 404) throw error;
          throw problem(422, '模板包里的主文件已变更，请更新目录或查看官方来源。');
        });
        if (await editableText(filename) === null) throw problem(422, '模板主文件无法作为可编辑的 UTF-8 文本打开。');
      } else {
        const filename = path.join(source, ...parts);
        await mkdir(path.dirname(filename), { recursive:true });
        await writeFile(filename, selectedTemplate.bytes, { flag:'wx' });
      }
    } else if (zip) {
      ({ main } = await extractProjectZip(zip, source));
    } else {
      await copyTree(original ? locations(original.id).source : templateDir, source);
      if (!original && !(await infoAt(path.join(source, main)))?.isFile()) throw new Error('项目模板缺少 main.tex');
    }
    await mkdir(path.join(staging, 'output'));
    const engine = selectedTemplate?.engine ?? original?.engine ?? (zip ? 'auto' : legacyEngine);
    const template = selectedTemplate?.template ?? original?.template;
    const meta = path.join(staging, 'project.json');
    await writeFile(meta, JSON.stringify({ name, main, engine, template }) + '\n');
    const { mtime } = await lstat(meta);
    await rename(staging, locations(id).dir);
    return { id, name, main, engine, template, state: 'active', updatedAt: mtime.toISOString() };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function writeJsonAtomic(filename, value, { preserveModifiedTime = false } = {}) {
  const temporary = path.join(path.dirname(filename), '.meta-' + randomUUID());
  try {
    await writeFile(temporary, JSON.stringify(value) + '\n', { flag: 'wx' });
    if (preserveModifiedTime) {
      // The dashboard uses this file's mtime for compiler settings. Filing a
      // manuscript must not move it ahead of one whose content was edited.
      const { atime, mtime } = await lstat(filename);
      await utimes(temporary, atime, mtime);
    }
    await rename(temporary, filename);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function manageProject(id, fields) {
  const keys = Object.keys(fields);
  if (keys.length !== 1 || !['name', 'state'].includes(keys[0])) throw problem(400, '请选择一项项目操作。');
  const field = keys[0];
  const value = field === 'name' ? projectName(fields.name) : fields.state;
  if (field === 'state' && !projectStates.has(value)) throw problem(400, '项目分类无效。');
  const record = await projectRecord(id);
  if (record[field] !== value) {
    await writeJsonAtomic(locations(id).meta, { ...record, [field]: value }, { preserveModifiedTime: true });
    if (field === 'state') installOffers.delete(id);
    if (field === 'name') sharing.publish(id, 'project-name', { name: value });
  }
  return projectSummary(id);
}

async function proofSettings(output) {
  const marker = path.join(output, 'document-main.json');
  const saved = (await infoAt(marker))?.isFile() ? JSON.parse(await readFile(marker, 'utf8')) : defaultMain;
  return typeof saved === 'string' ? { main: saved, engine: legacyEngine } : saved;
}

async function proofDirectory(id, target, create = false) {
  const { output } = locations(id);
  await directoryAt(output);
  // Keep the existing root PDF and its SyncTeX mapping available to older projects.
  if ((await proofSettings(output)).main === target) return output;
  const targets = path.join(output, 'targets');
  const directory = path.join(targets, createHash('sha256').update(target).digest('hex'));
  for (const dir of [targets, directory]) {
    if (create) await mkdir(dir, { recursive: true });
    else if (!await infoAt(dir)) return null;
    await directoryAt(dir);
  }
  return directory;
}

async function invalidateFilePreview(id, filename) {
  if (!/\.tex$/i.test(filename)) return;
  const dir = await proofDirectory(id, filename);
  if (dir && (await infoAt(path.join(dir, 'document.pdf')))?.isFile()) {
    await writeJsonAtomic(path.join(dir, 'document-main.json'), { main: filename, engine: null });
  }
}

async function pdfUrl({ id, main, engine }, target = main) {
  if (!target) return null;
  const output = await proofDirectory(id, target);
  if (!output) return null;
  const previous = await proofSettings(output);
  if (previous.main !== target || previous.engine !== engine) return null;
  const info = await infoAt(path.join(output, 'document.pdf'));
  if (!info?.isFile()) return null;
  return `/api/projects/${id}/pdf?` + new URLSearchParams({ target, v: String(info.mtimeMs) });
}

async function requestedTarget(project, target) {
  if (target === undefined || target === null) target = project.main;
  if (typeof target !== 'string' || !/\.tex$/i.test(target)) throw problem(400, '请选择一个 .tex 文件作为编译入口。');
  await existingFile(locations(project.id).source, projectPathParts(target), true);
  return target;
}

function assetKind(filename) {
  return imageTypes[path.extname(filename).toLowerCase()]?.startsWith('image/') ? 'image' : 'asset';
}

// Keep legacy encodings, binary data and large files byte-for-byte in the project.
async function editableText(filename) {
  if (!textExtensions.has(path.extname(filename).toLowerCase())) return null;
  const info = await infoAt(filename);
  if (!info?.isFile() || info.size > textLimit) return null;
  const bytes = await readFile(filename);
  if (bytes.includes(0)) return null;
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { return null; }
}

async function listedFile(source, name) {
  const content = await editableText(path.join(source, name));
  return content === null ? {path: name, kind: assetKind(name)} : {path: name, content};
}

async function projectDetails(id) {
  const project = await metadata(id);
  const { source } = locations(id);
  await directoryAt(source);
  const { files: names, directories } = await readTree(source);
  names.sort((a, b) => Number(b === project.main) - Number(a === project.main) || a.localeCompare(b, 'zh-CN'));
  const files = [];
  for (const name of names) files.push(await listedFile(source, name));
  const mainCandidates = names.filter(name => path.extname(name).toLowerCase() === '.tex');
  return { ...project, mainCandidates, files, directories, pdfUrl: await pdfUrl(project) };
}

async function writableChild(parent, name, except) {
  // Keep projects portable to the same case-insensitive and Unicode-normalizing
  // file systems as imported ZIPs, including when the server runs on Linux.
  const key = name.normalize('NFC').toLowerCase();
  const conflict = (await readdir(parent)).some(existing => existing !== name && existing !== except && existing.normalize('NFC').toLowerCase() === key);
  if (conflict) throw problem(409, '路径与已有文件名的大小写或字符形式冲突。');
  return path.join(parent, name);
}

async function storeSourceFile(id, filename, content, createOnly) {
  const parts = projectPathParts(filename);
  const project = await projectRecord(id);
  let parent = locations(id).source;
  await directoryAt(parent);
  for (const part of parts.slice(0, -1)) {
    const child = await writableChild(parent, part);
    const info = await infoAt(child);
    if (!info) await mkdir(child);
    else if (!info.isDirectory()) throw problem(409, '文件路径与已有文件冲突。');
    parent = child;
  }
  const target = await writableChild(parent, parts.at(-1));
  const info = await infoAt(target);
  if (info && !info.isFile()) throw problem(409, '该路径已被目录或链接占用。');
  if (info && createOnly) throw problem(409, '同名文件已存在。');
  if (info && typeof content === 'string' && await editableText(target) === null) {
    throw problem(409, '此文件作为原始资源保留，无法用文本覆盖。');
  }
  const temp = path.join(parent, '.save-' + randomUUID());
  try {
    await writeFile(temp, content, { flag: 'wx' });
    await rename(temp, target);
    installOffers.delete(id);
    if (!project.main && /\.tex$/i.test(filename)) {
      await writeJsonAtomic(locations(id).meta, {...project, main: filename});
    }
  } finally {
    await rm(temp, { force: true });
  }
  return { ok: true };
}

async function saveFile(id, { path: filename, content, createOnly = false }) {
  projectPathParts(filename);
  if (!textExtensions.has(path.extname(filename).toLowerCase())) throw problem(400, '此文件类型不支持在线编辑。');
  if (typeof content !== 'string' || content.includes('\0')) throw problem(400, '文件内容应为文本。');
  if (Buffer.byteLength(content) > textLimit) throw problem(413, '单个可编辑文本不能超过 4 MiB。');
  return storeSourceFile(id, filename, content, createOnly);
}

// Older clients submit a complete file. Preserve unchanged text on either
// side of the replacement so existing discussion anchors can follow the edit.
async function saveLegacyFile(id, data) {
  if (data.createOnly || typeof data.content !== 'string') return saveFile(id, data);
  let snapshot;
  try { snapshot = await collaboration.get(id, data.path); }
  catch (error) {
    if ([404,415].includes(error.status)) return saveFile(id, data);
    throw error;
  }
  const before = snapshot.content, after = data.content;
  if (before === after) return {ok:true};
  let left = 0, right = 0;
  while (left < before.length && left < after.length && before[left] === after[left]) left++;
  while (right < before.length - left && right < after.length - left &&
    before[before.length - right - 1] === after[after.length - right - 1]) right++;
  if (left && /[\uD800-\uDBFF]/.test(before[left - 1])) left--;
  if (right && /[\uDC00-\uDFFF]/.test(before[before.length - right])) right--;
  const parts = [left, left + right - before.length, after.slice(left, after.length - right), right].filter(Boolean);
  await collaboration.submit(id, data.path, {epoch:snapshot.epoch, revision:snapshot.revision,
    clientId:randomUUID(), sequence:1, operation:parts}, 'owner');
  return {ok:true};
}

async function setMain(id, filename, requestedEngine) {
  const parts = projectPathParts(filename);
  if (path.extname(filename).toLowerCase() !== '.tex') throw problem(400, '主文档需为 .tex 文件。');
  const { source, meta } = locations(id);
  const project = await projectRecord(id);
  const engine = requestedEngine === undefined ? project.engine : requestedEngine;
  if (!engines.has(engine)) throw problem(400, '请选择支持的 LaTeX 编译器。');
  await existingFile(source, parts, true);
  if (filename !== project.main || engine !== project.engine) {
    await writeJsonAtomic(meta, { ...project, main: filename, engine });
    installOffers.delete(id);
  }
  return { ok: true, main: filename, engine };
}

async function mainAfterFileChange(source, main, oldPath, newPath) {
  if (main && main !== oldPath) return main;
  if (newPath && /\.tex$/i.test(newPath)) return newPath;
  const candidates = [];
  for (const name of (await readTree(source)).files) {
    if (name !== oldPath && /\.tex$/i.test(name)) {
      const text = await editableText(path.join(source, name));
      candidates.push({name, documentClass: hasDocumentClass(text ?? '')});
    }
  }
  return mainCandidates(candidates)[0] ?? null;
}

// A single durable intent covers the source, the main setting and the two
// annotation stores. Uninstalled staged files can be published after a restart.
async function retireFileChange(id, transaction) {
  const completed = path.join(locations(id).dir, '.completed-' + randomUUID());
  await rename(transaction, completed);
  pendingFileChanges.delete(id);
  await rm(completed, {recursive: true, force: true}).catch(error => console.error('无法清理文件操作暂存目录', error));
}

async function finishFileChange(id) {
  const {dir, source, meta} = locations(id);
  const transaction = path.join(dir, '.file-change');
  await directoryAt(transaction);
  const plan = path.join(transaction, 'plan.json'), applying = path.join(transaction, 'apply.json');
  const preparing = await infoAt(plan);
  const {path: oldPath, newPath, main, clientId, hadReviews} = JSON.parse(await readFile(preparing ? plan : applying, 'utf8'));
  const parts = projectPathParts(oldPath);
  if (newPath !== null) {
    projectPathParts(newPath);
    if (path.posix.dirname(newPath) !== path.posix.dirname(oldPath)) throw problem(400, '重命名时请保留原目录。');
  }
  let parent = source;
  await directoryAt(parent);
  for (const part of parts.slice(0, -1)) {
    parent = path.join(parent, part);
    await directoryAt(parent);
  }
  const stagedSource = path.join(transaction, 'source');
  if (preparing) {
    if (!(await infoAt(stagedSource))) {
      try { await rename(await existingFile(source, parts, true), stagedSource); }
      catch (error) {
        // A locked/missing source changed nothing. Cancel the intent so an
        // unrelated edit or a later restart cannot unexpectedly commit it.
        await retireFileChange(id, transaction);
        throw error;
      }
    }
    await rename(plan, applying);
  }
  if (newPath && await infoAt(stagedSource)) {
    try {
      const target = await writableChild(parent, path.posix.basename(newPath));
      if (await infoAt(target)) throw problem(409, '同名文件已存在。');
      await rename(stagedSource, target);
    } catch (error) {
      const original = path.join(parent, parts.at(-1));
      if (!(await infoAt(original))) {
        await rename(stagedSource, original);
        await retireFileChange(id, transaction);
      }
      throw error;
    }
  }

  const oldReviews = reviews.filename(id, oldPath);
  if (newPath) {
    const newReviews = reviews.filename(id, newPath);
    if (await infoAt(oldReviews)) await rename(oldReviews, newReviews);
    else if (!hadReviews) await rm(newReviews, {force: true});
  } else await rm(oldReviews, {force: true});
  const stagedComments = path.join(transaction, 'comments.json');
  if (await infoAt(stagedComments)) await rename(stagedComments, comments.filename(id));
  await invalidateFilePreview(id, oldPath);
  if (newPath) await invalidateFilePreview(id, newPath);
  const stagedMeta = path.join(transaction, 'project.json');
  if (await infoAt(stagedMeta)) await rename(stagedMeta, meta);
  await retireFileChange(id, transaction);
  installOffers.delete(id);
  collaboration.relocate(id, oldPath, newPath);
  for (const client of sharing.rooms.get(id) || []) {
    if (client.cursor?.path === oldPath) client.cursor = null;
  }
  const change = {ok: true, action: newPath ? 'rename' : 'delete', path: oldPath, main, clientId,
    ...(newPath ? {newPath} : {})};
  sharing.publish(id, 'files', change);
  sharing.publishPresence(id);
  return change;
}

async function changeProjectFile(id, action, data) {
  const {dir, source} = locations(id);
  const oldPath = data.path, newPath = action === 'rename' ? data.newPath : null;
  const parts = projectPathParts(oldPath);
  const original = await existingFile(source, parts, true);
  const project = await projectRecord(id);
  if (action === 'rename') {
    const nextParts = projectPathParts(newPath);
    if (path.posix.dirname(newPath) !== path.posix.dirname(oldPath)) throw problem(400, '重命名时请保留原目录。');
    if (oldPath === newPath) return {ok: true, path: oldPath, newPath, main: project.main, file: await listedFile(source, newPath)};
    const parent = path.dirname(original);
    const name = nextParts.at(-1);
    await writableChild(parent, name, parts.at(-1));
    if ((await readdir(parent)).includes(name)) throw problem(409, '同名文件或目录已存在。');
  }
  const main = await mainAfterFileChange(source, project.main, oldPath, newPath);
  const staging = await mkdtemp(path.join(dir, '.prepare-file-'));
  const transaction = path.join(dir, '.file-change');
  try {
    await comments.stageRelocation(id, oldPath, newPath, path.join(staging, 'comments.json'));
    await writeJsonAtomic(path.join(staging, 'project.json'), {...project, main});
    const clientId = typeof data.clientId === 'string' && /^[\w-]{1,100}$/.test(data.clientId) ? data.clientId : undefined;
    const hadReviews = !!(await infoAt(reviews.filename(id, oldPath)));
    await writeJsonAtomic(path.join(staging, 'plan.json'), {path: oldPath, newPath, main, clientId, hadReviews});
    await rename(staging, transaction);
    pendingFileChanges.add(id);
  } finally {
    await rm(staging, {recursive: true, force: true});
  }
  const result = await finishFileChange(id);
  if (newPath) result.file = await listedFile(source, newPath);
  return result;
}

function validImage(bytes, type) {
  if (type === 'image/png') {
    return bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
      bytes.readUInt32BE(8) === 13 && bytes.toString('ascii', 12, 16) === 'IHDR' &&
      bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0 && bytes.includes(Buffer.from('IEND'), 33);
  }
  if (type === 'image/jpeg') {
    return bytes.length > 4 && bytes.readUInt16BE(0) === 0xffd8 && bytes[2] === 0xff && bytes.includes(Buffer.from([0xff, 0xd9]), 3);
  }
  return /%PDF-\d\.\d/.test(bytes.toString('latin1', 0, 1024)) && bytes.includes(Buffer.from('%%EOF'), Math.max(0, bytes.length - 2048));
}

async function saveUpload(id, filename, req, imagesOnly) {
  projectPathParts(filename);
  const type = imageTypes[path.extname(filename).toLowerCase()];
  if (imagesOnly && !type) throw problem(415, '可上传 PNG、JPEG 或 PDF 插图。');
  requireType(req, imagesOnly ? [type, 'application/octet-stream'] : ['application/octet-stream']);
  const content = await readBody(req, uploadLimit);
  if (type && !validImage(content, type)) throw problem(422, '图片内容与扩展名不符，或文件不完整。');
  return serialized(editQueues, id, async () => {
    await storeSourceFile(id, filename, content, true);
    const result = imagesOnly ? { path: filename, kind: assetKind(filename) } : {
      ...await listedFile(locations(id).source, filename),
      main: (await metadata(id)).main,
    };
    sharing.publish(id, 'files', { path: filename });
    return { ok: true, ...result };
  });
}

async function compile(id, target) {
  const p = locations(id);
  const offer = {};
  await metadata(id);
  await directoryAt(p.output);
  const snapshot = await mkdtemp(path.join(tmpdir(), 'latex-studio-source-'));
  try {
    const project = await serialized(editQueues, id, async () => {
      const project = await metadata(id);
      target = await requestedTarget(project, target);
      await copyTree(p.source, snapshot);
      installOffers.set(id, offer);
      return project;
    });
    const { engine } = project;
    const outputDir = await proofDirectory(id, target, true);
    const result = await compileProject({ sourceDir: snapshot, main: target, engine, outputDir });
    if (result.ok) await writeJsonAtomic(path.join(outputDir, 'document-main.json'), { main: target, engine });
    if (result.dependencies?.packages.length) {
      const prepared = await prepareInstallation(result.dependencies).catch(() => ({
        unavailable:'无法确认编译器和包管理器的位置，请检查本机 TeX 安装。',
      }));
      if (installOffers.get(id) !== offer) {
        result.dependencies.unavailable = '项目在编译期间有改动，请重新编译后检查依赖。';
      } else if (prepared.plan) {
        offer.plan = prepared.plan;
        offer.installId = randomUUID();
        result.dependencies.installId = offer.installId;
        setTimeout(() => {
          if (installOffers.get(id) === offer) installOffers.delete(id);
        }, 15 * 60_000).unref();
      } else result.dependencies.unavailable = prepared.unavailable;
    }
    return { ...result, target, pdfUrl: await pdfUrl(project, target) };
  } finally {
    if (!offer.installId && installOffers.get(id) === offer) installOffers.delete(id);
    await rm(snapshot, { recursive: true, force: true });
  }
}

async function installForProject(id, installId) {
  const offer = installOffers.get(id);
  if (!offer?.plan || offer.installId !== installId) {
    throw problem(409, '这次缺包检查已失效，请重新编译获取最新结果。');
  }
  installOffers.delete(id);
  try {
    await installDependencies(offer.plan);
  } catch (error) {
    throw problem(502, error.message);
  }
  return {ok:true};
}

function requireType(req, accepted) {
  if (!accepted.includes(req.headers['content-type']?.split(';')[0].trim().toLowerCase())) throw problem(415, '请求格式不受支持。');
}

async function readBody(req, limit) {
  if (Number(req.headers['content-length']) > limit) {
    req.resume();
    throw problem(413, `文件或请求超过 ${Math.ceil(limit / MiB)} MiB。`);
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) {
      req.resume();
      throw problem(413, `文件或请求超过 ${Math.ceil(limit / MiB)} MiB。`);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

async function readJson(req, limit = MiB) {
  requireType(req, ['application/json']);
  const data = await readBody(req, limit);
  try {
    const value = JSON.parse(data.toString('utf8'));
    if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error();
    return value;
  } catch {
    throw problem(400, 'JSON 数据无效。');
  }
}

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png', '.pdf': 'application/pdf',
  '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.json': 'application/json'
};

async function existingFile(dir, parts, exactName = false) {
  let file = dir;
  await directoryAt(dir);
  for (const part of parts.slice(0, -1)) {
    if (exactName && !(await readdir(file)).includes(part)) throw problem(404, '文件不存在。');
    file = path.join(file, part);
    await directoryAt(file);
  }
  if (exactName && !(await readdir(file)).includes(parts.at(-1))) throw problem(404, '文件不存在。');
  file = path.join(file, parts.at(-1));
  if (!(await infoAt(file))?.isFile()) throw problem(404, '文件不存在。');
  return file;
}

async function sendFile(req, res, file, contentType, version = null) {
  const handle = await open(file, 'r');
  try {
    const { size, mtimeMs } = await handle.stat();
    if (version !== null && version !== String(mtimeMs)) throw problem(409,'PDF 已重新编译，请打开最新预览。');
    res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': size, 'Cache-Control': 'no-cache' });
    if (req.method === 'HEAD' || !size) return res.end();
    await pipeline(handle.createReadStream(), res);
  } finally {
    await handle.close();
  }
}

async function serveFile(req, res, dir, parts) {
  if (!parts.length || !parts.every(validComponent)) throw problem(404, '文件不存在。');
  const file = await existingFile(dir, parts);
  return sendFile(req, res, file, mime[path.extname(file)] || 'application/octet-stream');
}

async function serveAsset(req, res, id, filename, download) {
  const parts = projectPathParts(filename);
  await metadata(id);
  const file = await existingFile(locations(id).source, parts, true);
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
  if (!download && assetKind(filename) === 'image') {
    return sendFile(req, res, file, imageTypes[path.extname(filename).toLowerCase()]);
  }
  const name = parts.at(-1);
  const fallback = name.replace(/[^\x20-\x7e]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16));
  res.setHeader('Content-Disposition', `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`);
  return sendFile(req, res, file, 'application/octet-stream');
}

function validateHost(req, guestListener) {
  const host = req.headers.host;
  const port = req.socket.localPort;
  const portSuffix = port === 80 ? '' : ':' + port;
  const allowed = guestListener ? host === sharing.origin?.host : host === '127.0.0.1' + portSuffix || host === 'localhost' + portSuffix;
  if (!allowed) throw problem(403, '请使用 Quillmere 生成的地址。');
  const origin = req.headers.origin;
  if (origin && origin !== 'http://' + host) throw problem(403, '此操作需要从 Quillmere 的本地页面发起。');
  if (!['GET', 'HEAD'].includes(req.method) && req.headers['sec-fetch-site'] === 'cross-site') throw problem(403, '不接受跨站写入请求。');
}

async function manageAccess(id, action, method, memberId, fields) {
  await metadata(id);
  const book = sharing.book(id);
  let next = book;
  if (action === 'share') {
    const legacy = book.members.some(m => m.id === 'legacy');
    if (method === 'POST' && !legacy) next = changeMembership(book, 'POST', 'legacy', { name: '旧版共享链接', role: 'editor' });
    else if (method === 'DELETE' && legacy) next = changeMembership(book, 'DELETE', 'legacy');
    else if (!['GET', 'POST', 'DELETE'].includes(method)) throw problem(405, '不支持此方法。');
  } else if (method !== 'GET') {
    if (method === 'POST' && memberId !== null) throw problem(400, '创建成员时无需指定 ID。');
    next = changeMembership(book, method, memberId, fields);
  }
  if (next.members.length && (method === 'GET' || method === 'POST')) {
    try { await sharing.listen(); }
    catch (error) { throw problem(503, '无法打开协作监听，请检查本机网卡和 MOYE_SHARE_PORT。' + (error.code || '')); }
  }
  if (next !== book) {
    try { await writeJsonAtomic(path.join(locations(id).dir, 'invite.json'), next); }
    catch (error) { sharing.closeIfIdle(); throw error; }
    sharing.replace(id, next);
  }
  if (action === 'share' && method === 'DELETE') return { ok: true };
  return sharing.info(id);
}

async function handleRequest(req, res, guestListener) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  try {
    validateHost(req, guestListener);
    const url = new URL(req.url, 'http://localhost');
    let route;
    try { route = decodeURIComponent(url.pathname); }
    catch { throw problem(400, 'URL 无效。'); }
    const shared = /^\/api\/shared\/([^/]+)\/([\w-]{43})(?:\/(\w+))?$/.exec(route);
    if (guestListener && route.startsWith('/api/') && !shared) throw problem(403, '邀请链接仅开放指定项目。');
    function checkInvite() {
      if (!shared) return;
      const member = sharing.member(shared[1], shared[2]);
      if (!member) throw problem(403, '邀请已失效。');
      return member;
    }
    function requireWriter() {
      const member = checkInvite();
      if (member && member.role !== 'editor') {
        throw Object.assign(problem(403, '当前权限无法直接改写正文。'), { code: 'READ_ONLY', me: member });
      }
      return member;
    }
    checkInvite();
    if (shared) {
      const action = shared[3] || '';
      const allowed = req.method === 'GET' && ['', 'document', 'events', 'asset', 'pdf', 'compile', 'comments', 'reviews', 'synctex'].includes(action)
        || req.method === 'HEAD' && ['asset', 'pdf'].includes(action)
        || req.method === 'POST' && ['ops', 'cursor', 'comments', 'reviews'].includes(action);
      if (!allowed) throw problem(403, '此操作需要项目发起人。');
      if (action === 'ops') requireWriter();
      route = '/api/projects/' + shared[1] + (action ? '/' + action : '');
    }
    if (route === '/api/templates') {
      if (req.method !== 'GET') throw problem(405, '不支持此方法。');
      return json(res, 200, await templateCatalog.list({refreshNow:url.searchParams.get('refresh') === '1'}));
    }
    if (route === '/api/projects/import') {
      if (req.method !== 'POST') throw problem(405, '不支持此方法。');
      requireType(req, ['application/zip', 'application/x-zip-compressed', 'application/octet-stream']);
      const archive = await readBody(req, maxZipBytes);
      return json(res, 201, await createProject(randomUUID(), url.searchParams.get('name'), { zip: archive }));
    }
    if (route === '/api/projects') {
      if (req.method === 'POST') {
        const {name, templateId} = await readJson(req);
        const title = projectName(name);
        if (templateId === undefined) return json(res, 201, await createProject(randomUUID(), title));
        if (typeof templateId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,99}$/.test(templateId)) {
          throw problem(400, '模板标识无效。');
        }
        const selectedTemplate = await templateCatalog.download(templateId);
        return json(res, 201, await createProject(randomUUID(), title, {selectedTemplate}));
      }
      if (req.method !== 'GET') throw problem(405, '不支持此方法。');
      const state = url.searchParams.get('state') ?? 'active';
      if (!projectStates.has(state)) throw problem(400, '项目分类无效。');
      const entries = await readdir(projectsDir, { withFileTypes: true });
      const projects = [];
      for (const entry of entries) {
        if (entry.isDirectory() && validId(entry.name)) {
          const project = await serialized(editQueues, entry.name, () => projectSummary(entry.name, state));
          if (project) projects.push(project);
        }
      }
      projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name, 'zh-CN') || a.id.localeCompare(b.id));
      return json(res, 200, { projects, defaultId });
    }
    if (route.startsWith('/api/')) {
      const match = /^\/api\/projects\/([^/]+)(?:\/(copy|files|compile|dependencies\/install|pdf|source\.zip|main|images|upload|asset|share|members|events|cursor|document|ops|comments|reviews|synctex))?$/.exec(route);
      if (!match) throw problem(404, '接口不存在。');
      const [, id, action] = match;
      const p = locations(id);
      if (!action && req.method === 'PATCH') {
        const changes = await readJson(req);
        return json(res, 200, await serialized(editQueues, id, () => manageProject(id, changes)));
      }
      if (action === 'copy' && req.method === 'POST') {
        const { name } = await readJson(req);
        return json(res, 201, await serialized(editQueues, id, async () =>
          createProject(randomUUID(), name, { original: await metadata(id) })));
      }
      if (['comments','reviews'].includes(action) && ['GET','POST'].includes(req.method)) {
        const body = req.method === 'POST' ? await readJson(req, 6 * textLimit + 8192) : null;
        if (req.method === 'POST' && (!body || typeof body !== 'object' || Array.isArray(body))) throw problem(400,'请输入有效的审阅内容。');
        const result = await serialized(editQueues, id, async () => {
          const member = checkInvite() ?? sharing.member(id);
          if (req.method === 'GET') {
            const store = action === 'comments' ? comments : reviews;
            return store.list(id, url.searchParams.get('path'));
          }
          const result = action === 'comments' ? await comments.change(id, body, member) : await reviews.mutate(id, member, body);
          sharing.publish(id, action, {path:body.path});
          return result;
        });
        return json(res, 200, result);
      }
      if (!action && req.method === 'GET') {
        const data = await serialized(editQueues, id, () => projectDetails(id));
        data.me = checkInvite() ?? sharing.member(id);
        if (shared && data.pdfUrl) data.pdfUrl = data.pdfUrl.replace('/api/projects/' + id, '/api/shared/' + id + '/' + shared[2]);
        return json(res, 200, data);
      }
      if (action === 'share' || action === 'members') {
        if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(req.method)) throw problem(405, '不支持此方法。');
        const fields = action === 'members' && ['POST', 'PATCH'].includes(req.method) ? await readJson(req) : undefined;
        return json(res, 200, await serialized(shareQueues, 'listener', () =>
          serialized(editQueues, id, () => manageAccess(id, action, req.method, url.searchParams.get('memberId'), fields))));
      }
      if (action === 'events' && req.method === 'GET') {
        await metadata(id);
        return sharing.subscribe(id, url.searchParams.get('clientId'), checkInvite() ?? sharing.member(id), res);
      }
      if (action === 'cursor' && req.method === 'POST') {
        const data = await readJson(req, 8192);
        await serialized(editQueues, id, async () => {
          const member = checkInvite() ?? sharing.member(id);
          await updateCursor(sharing.rooms.get(id), member.id, data,
            (filename, version) => collaboration.get(id, filename, version));
          sharing.publishPresence(id);
        });
        return json(res, 200, { ok: true });
      }
      if (action === 'document' && req.method === 'GET') {
        const name = url.searchParams.get('path');
        const revision = url.searchParams.get('revision');
        const state = await serialized(editQueues, id, () => {
          checkInvite();
          return collaboration.get(id, name, { epoch: url.searchParams.get('epoch'), revision: revision === null ? undefined : Number(revision) });
        });
        return json(res, 200, state);
      }
      if (action === 'ops' && req.method === 'POST') {
        const data = await readJson(req, 6 * textLimit + 8192);
        const result = await serialized(editQueues, id, () => {
          const member = requireWriter() ?? sharing.member(id);
          return collaboration.submit(id, data.path, data, member.id);
        });
        return json(res, 200, result);
      }
      if (action === 'files' && ['PATCH', 'DELETE'].includes(req.method)) {
        const fields = await readJson(req, 8192);
        const operation = req.method === 'PATCH' ? 'rename' : 'delete';
        const result = await serialized(compileQueues, id, () =>
          serialized(editQueues, id, () => changeProjectFile(id, operation, fields)));
        return json(res, 200, result);
      }
      if (action === 'files' && req.method === 'PUT') {
        // JSON control-character escapes can occupy six bytes per source byte.
        const data = await readJson(req, 6 * textLimit + 8192);
        const result = await serialized(editQueues, id, async () => {
          if (!data.createOnly && (sharing.hasMembers(id) || sharing.rooms.has(id))) {
            throw problem(409, '项目正在协作，请刷新编辑器并通过协作会话保存。');
          }
          return saveLegacyFile(id, data);
        });
        sharing.publish(id, data.createOnly ? 'files' : 'operation', { path: data.path });
        return json(res, 200, result);
      }
      if (action === 'main' && req.method === 'PUT') {
        const { path: filename, engine } = await readJson(req);
        const result = await serialized(compileQueues, id, () => serialized(editQueues, id, () => setMain(id, filename, engine)));
        sharing.publish(id, 'files', {});
        return json(res, 200, result);
      }
      if ((action === 'upload' || action === 'images') && req.method === 'POST') {
        return json(res, 201, await saveUpload(id, url.searchParams.get('path'), req, action === 'images'));
      }
      if (action === 'asset' && ['GET', 'HEAD'].includes(req.method)) {
        return await serveAsset(req, res, id, url.searchParams.get('path'), url.searchParams.get('download') === '1');
      }
      if (action === 'dependencies/install' && req.method === 'POST') {
        if (guestListener || shared || req.headers.origin !== 'http://' + req.headers.host) {
          throw problem(403, '请从运行 Quillmere 的本机编辑器安装宏包。');
        }
        const body = await readJson(req, 1024);
        if (Object.keys(body).length !== 1 || typeof body.installId !== 'string') {
          throw problem(400, '请使用编译日志中的安装按钮。');
        }
        // Package databases are shared by all projects. Recheck the offer
        // after waiting so a subsequent save or compile cancels a stale plan.
        const result = await serialized(compileQueues, id, () =>
          serialized(installQueues, 'packages', () => installForProject(id, body.installId)));
        return json(res, 200, result);
      }
      if (action === 'compile' && req.method === 'POST') {
        const body = await readJson(req);
        const result = await serialized(compileQueues, id, () => compile(id, body?.target));
        if (result.ok) sharing.publish(id, 'pdf', { target: result.target });
        return json(res, 200, result);
      }
      if (action === 'compile' && req.method === 'GET') {
        const project = await metadata(id);
        const target = await requestedTarget(project, url.searchParams.get('target'));
        const pdf = await pdfUrl(project, target);
        return json(res, 200, { target, pdfUrl: shared && pdf ? pdf.replace('/api/projects/' + id, '/api/shared/' + id + '/' + shared[2]) : pdf });
      }
      if (action === 'pdf' && ['HEAD', 'GET'].includes(req.method)) {
        const project = await metadata(id);
        const target = await requestedTarget(project, url.searchParams.get('target'));
        const current = await pdfUrl(project, target);
        if (!current) throw problem(404, '当前编译设置还没有对应的 PDF。');
        const version = url.searchParams.get('v');
        return await sendFile(req, res, await existingFile(await proofDirectory(id, target), ['document.pdf']), 'application/pdf', version);
      }
      if (action === 'synctex' && req.method === 'GET') {
        const result = await serialized(compileQueues, id, async () => {
          checkInvite();
          const project = await metadata(id);
          const target = await requestedTarget(project, url.searchParams.get('target'));
          if (!await pdfUrl(project, target)) throw problem(404,'请先编译当前文档，再定位。');
          return querySyncTeX({outputDir:await proofDirectory(id, target),sourceDir:p.source,params:url.searchParams});
        });
        return json(res, 200, result);
      }
      if (action === 'source.zip' && req.method === 'GET') {
        const zip = await serialized(editQueues, id, async () => {
          await metadata(id);
          await directoryAt(p.source);
          return createSourceArchive(p.source);
        });
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Length': zip.length,
          'Content-Disposition': `attachment; filename="${id}.zip"`,
          'Cache-Control': 'no-store'
        });
        return res.end(zip);
      }
      throw problem(405, '不支持此方法。');
    }
    if (!['HEAD', 'GET'].includes(req.method)) throw problem(405, '不支持此方法。');
    if (['/vendor/ot/text-operation.js', '/vendor/ot/undo-manager.js'].includes(route)) {
      return await serveFile(req, res, path.join(appDir, 'node_modules', 'ot', 'lib'), [path.basename(route)]);
    }
    if (route.startsWith('/vendor/pdfjs/')) {
      const parts = route.slice('/vendor/pdfjs/'.length).split('/');
      const pkg = path.join(appDir, 'node_modules', 'pdfjs-dist');
      if (parts.length === 1 && ['pdf.mjs', 'pdf.worker.mjs'].includes(parts[0])) return await serveFile(req, res, path.join(pkg, 'build'), parts);
      if (['standard_fonts', 'cmaps', 'wasm'].includes(parts[0]) && parts.length === 2) return await serveFile(req, res, pkg, parts);
      throw problem(404, '资源不存在。');
    }
    return await serveFile(req, res, path.join(appDir, 'public'), route === '/' ? ['index.html'] : route.slice(1).split('/'));
  } catch (error) {
    if (res.headersSent || res.destroyed) return;
    const status = error.status || (error.code === 'ENOENT' ? 404 : 500);
    if (status === 500) console.error(error);
    json(res, status, { error: status === 500 ? '本地服务器处理失败，请查看终端日志。' : error.message,
      ...(error.code === 'READ_ONLY' ? { code: error.code, me: error.me } : {}),
      ...(status === 409 && error.snapshot ? { snapshot: error.snapshot } : {}) });
  }
}

const server = createServer((req, res) => handleRequest(req, res, false));

await mkdir(projectsDir, { recursive: true });
if (!(await infoAt(locations(defaultId).dir))) {
  try { await createProject(defaultId, '研究笔记'); }
  catch (error) {
    if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code) || !(await infoAt(locations(defaultId).dir))) throw error;
  }
}
for (const entry of await readdir(projectsDir, { withFileTypes: true })) {
  if (!entry.isDirectory() || !validId(entry.name)) continue;
  if ((await infoAt(path.join(locations(entry.name).dir, '.file-change')))?.isDirectory()) {
    pendingFileChanges.add(entry.name);
    await finishFileChange(entry.name).catch(error => console.error('项目文件操作待恢复', entry.name, error));
  }
  const filename = path.join(locations(entry.name).dir, 'invite.json');
  if (!(await infoAt(filename))?.isFile()) continue;
  try {
    const invite = JSON.parse(await readFile(filename, 'utf8'));
    sharing.books.set(entry.name, readMembership(invite));
  } catch {
    console.warn('无法恢复项目邀请，可在「分享」中重新创建。', entry.name);
  }
}
if (sharing.needsListener) await sharing.listen().catch(error => console.error('协作端口未能恢复', error.code || error.message));
server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? `端口 ${port} 已被占用。可通过 PORT 指定另一个端口。` : error.message);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => console.log(`Quillmere LaTeX Studio http://127.0.0.1:${server.address().port}`));
