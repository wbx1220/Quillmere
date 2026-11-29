import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { installedProgram } from './tex-tools.mjs';

const unzip = promisify(gunzip), zip = promisify(gzip), runFile = promisify(execFile);
const maxMap = 96 * 1024 * 1024;
const maxText = 4 * 1024 * 1024;
const problem = (status, message) => Object.assign(new Error(message), {status});
const fingerprint = bytes => createHash('sha256').update(bytes).digest('hex');
const directory = (output, version) => path.join(output, 'synctex-' + version);
const noMap = () => problem(409, '此 PDF 没有配套的定位数据，请由项目发起人重新编译。');
const stale = () => problem(409, '源码已在此次编译后改变，请重新编译再定位。');
const inside = relative => relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);

async function sourceFingerprint(root, name) {
  const file = path.resolve(root, name);
  let actual;
  try { actual = await realpath(file); }
  catch (error) { if (['ENOENT', 'ENOTDIR'].includes(error.code)) return null; throw error; }
  if (!inside(path.relative(root, actual))) return null;
  const info = await stat(actual);
  if (!info.isFile() || info.size > maxText) return null;
  const bytes = await readFile(actual);
  return bytes.includes(0) ? null : fingerprint(bytes);
}

async function saveMap({ projectRoot, workDir, sourceDir, job }, destination) {
  const syncFile = path.join(workDir, job + '.synctex.gz');
  const info = await lstat(syncFile);
  if (!info.isFile() || info.size > maxMap) throw new Error('定位文件过大或格式无效。');
  const raw = (await unzip(await readFile(syncFile), {maxOutputLength:maxMap})).toString('utf8');
  // Query the native SyncTeX parser using private ASCII aliases. This also
  // works with old Windows clients that print non-ASCII paths in a local code page.
  const inputs = new Map(), entries = [];
  const mapped = raw.replace(/^Input:(\d+):([^\r\n]*)/gm, (_, tag, input) => {
    const alias = 'moye-input-' + tag + '.tex';
    inputs.set(alias, input);
    return 'Input:' + tag + ':' + alias;
  });
  const root = await realpath(sourceDir), builtRoot = await realpath(projectRoot);
  for (const [alias, input] of inputs) {
    const candidate = path.resolve(workDir, input);
    let relative = path.relative(projectRoot, candidate);
    if (!inside(relative)) relative = path.relative(builtRoot, candidate);
    if (!inside(relative)) continue;
    const digest = await sourceFingerprint(root, relative);
    // Generated files such as a rebuilt .bbl can differ from a same-named
    // imported file. Its line numbers cannot be attributed to the original.
    if (digest && digest === await sourceFingerprint(builtRoot, relative)) {
      entries.push({alias, path:relative.split(path.sep).join('/'), digest});
    }
  }
  if (!entries.length) throw new Error('未识别到项目源码。');
  await writeFile(path.join(destination, 'document.synctex.gz'), await zip(mapped));
  await writeFile(path.join(destination, 'inputs.json'), JSON.stringify(entries));
}

// The PDF URL uses its mtime as the version. Reserve an unused directory even
// for a build without a map, so an abandoned map can never match the new PDF.
async function reserveGeneration(outputDir, stagedPdf, previousVersion) {
  let version = (await stat(stagedPdf)).mtimeMs;
  for (;;) {
    if (version <= previousVersion) {
      // Allow for file systems that round timestamps to whole seconds.
      const next = new Date(Math.ceil(previousVersion / 1000) * 1000 + 2000);
      await utimes(stagedPdf, next, next);
      version = (await stat(stagedPdf)).mtimeMs;
      if (version <= previousVersion) throw new Error('无法创建新的 PDF 定位版本。');
    }
    const folder = directory(outputDir, String(version));
    try { await mkdir(folder); return folder; }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    previousVersion = version;
  }
}

export async function publishSyncTeX(options) {
  const {outputDir, stagedPdf, warn} = options;
  const pdf = path.join(outputDir, 'document.pdf');
  const previous = await stat(pdf).catch(error => { if (error.code !== 'ENOENT') throw error; });
  const target = await reserveGeneration(outputDir, stagedPdf, previous?.mtimeMs ?? -Infinity);
  try {
    try {
      await saveMap(options, target);
    } catch {
      await rm(path.join(target, 'inputs.json'), {force:true});
      warn('本次 PDF 可打开，但未生成可用的 SyncTeX 定位数据。');
    }
    await rename(stagedPdf, pdf);
  } catch (error) {
    await rm(target, {recursive:true, force:true});
    throw error;
  }
  if (previous) await rm(directory(outputDir, String(previous.mtimeMs)), {recursive:true, force:true}).catch(() => {});
}

async function nativeLookup(folder, args) {
  const env = {...process.env};
  // SyncTeX uses these optional commands for launching external viewers/editors.
  // The web client needs only the coordinate records it writes to stdout.
  delete env.SYNCTEX_EDITOR;
  delete env.SYNCTEX_VIEWER;
  let program;
  try { program = await installedProgram('synctex'); }
  catch { throw problem(503, '请在本机 TeX 发行版中安装 synctex 并加入 PATH。'); }
  try {
    const {stdout} = await runFile(program, args, {cwd:folder, env, windowsHide:true,
      timeout:7000, maxBuffer:4 * 1024 * 1024, encoding:'utf8'});
    return stdout.split(/SyncTeX result begin/i)[1]?.split(/SyncTeX result end/i)[0] || '';
  } catch { throw problem(422, 'SyncTeX 无法定位该位置。'); }
}

function records(text, startKey) {
  const list = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^(\w+):(.*)$/.exec(line);
    if (!match) continue;
    const [, key, value] = match;
    if (key === startKey) list.push(Object.create(null));
    if (list.length) list.at(-1)[key] = value.trim();
  }
  return list;
}

export async function querySyncTeX({outputDir, sourceDir, params}) {
  const pdf = path.join(outputDir, 'document.pdf');
  const info = await stat(pdf).catch(() => null);
  const version = params.get('v');
  if (!info || version !== String(info.mtimeMs)) throw problem(409, 'PDF 版本已更新，请等待预览刷新后再定位。');
  const folder = directory(outputDir, version);
  let entries;
  try { entries = JSON.parse(await readFile(path.join(folder, 'inputs.json'), 'utf8')); }
  catch { throw noMap(); }
  const root = await realpath(sourceDir);
  const sameSource = async entry => {
    if (!entry || await sourceFingerprint(root, entry.path) !== entry.digest) throw stale();
  };
  const args = ['-d', path.basename(folder)];
  if (params.has('path')) {
    const line = Number(params.get('line'));
    if (!Number.isSafeInteger(line) || line < 1 || line > 2 ** 31 - 1) throw problem(400, '无效的源文件行号。');
    const entry = entries.find(e => e.path === params.get('path'));
    if (!entry) throw problem(404, '此次编译未记录这个文件的位置。');
    await sameSource(entry);
    const output = await nativeLookup(outputDir, ['view', '-i', line + ':0:' + entry.alias, '-o', 'document.pdf', ...args]);
    for (const record of records(output, 'Page')) {
      const page = Number(record.Page), x = Number(record.h), y = Number(record.v);
      const width = Number(record.W), height = Number(record.H);
      if (Number.isInteger(page) && page > 0 && [x,y,width,height].every(Number.isFinite)) {
        return {version, page, x, y:y - height, width, height};
      }
    }
    throw problem(404, '该源码行附近没有可定位的排版内容。');
  }
  const coords = ['page','x','y'].map(key => params.has(key) && params.get(key) !== '' ? Number(params.get(key)) : NaN);
  const [page,x,y] = coords;
  if (!Number.isSafeInteger(page) || page < 1 || page > 2 ** 31 - 1 ||
      ![x,y].every(v => Number.isFinite(v) && Math.abs(v) <= 1e6)) throw problem(400, '无效的 PDF 位置。');
  const output = await nativeLookup(outputDir, ['edit', '-o', [page,x,y,'document.pdf'].join(':'), ...args]);
  for (const record of records(output, 'Input')) {
    const alias = record.Input.replaceAll('\\','/').split('/').at(-1);
    const entry = entries.find(e => e.alias === alias);
    const line = Number(record.Line);
    if (entry && Number.isSafeInteger(line) && line > 0) {
      await sameSource(entry);
      return {version, path:entry.path, line};
    }
  }
  throw problem(404, '该 PDF 位置没有对应的项目源码。');
}
