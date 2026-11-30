import { lstat, mkdir, mkdtemp, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import yauzl from 'yauzl';

const MiB = 1024 * 1024;
export const maxZipBytes = 64 * MiB;
const maxFileBytes = 64 * MiB;
const maxExpandedBytes = 256 * MiB;
const maxEntries = 4096;

function problem(status, message) {
  return Object.assign(new Error(message), { status });
}

export function isProjectPathComponent(name) {
  if (typeof name !== 'string' || !name || name.length > 255 || name === '.' || name === '..') return false;
  if (/[<>:"/\\|?*\u0000-\u001f\u007f]|[. ]$/u.test(name)) return false;
  const stem = name.split('.')[0].trimEnd();
  return !/^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/iu.test(stem)
    && !/^[^. ]{1,6}~\d+(?:\.[^. ]{1,3})?$/u.test(name);
}

function memberType(entry) {
  const attributes = entry.externalFileAttributes;
  const unixType = (attributes >>> 16) & 0xf000;
  if ((attributes & 0x400) || ![0, 0x4000, 0x8000].includes(unixType)) {
    throw problem(400, 'ZIP 包含文件链接或特殊文件。');
  }
  const isDirectory = entry.fileName.endsWith('/') || unixType === 0x4000 || Boolean(attributes & 0x10);
  if (isDirectory && (unixType === 0x8000 || entry.uncompressedSize !== 0)) throw problem(400, 'ZIP 的目录记录无效。');
  return isDirectory;
}

// Register implied directories as well as explicit entries to catch aliases on Windows.
function registerMember(entry, known) {
  const directory = memberType(entry);
  const name = entry.fileName.replace(/\/$/, '');
  const parts = name.split('/');
  if (name.length > 1000 || !parts.every(isProjectPathComponent)) throw problem(400, `ZIP 中的路径无效：${name}`);
  let relative = '';
  for (const [index, part] of parts.entries()) {
    relative = relative ? `${relative}/${part}` : part;
    const key = relative.normalize('NFC').toLowerCase();
    const existing = known.get(key);
    const final = index === parts.length - 1;
    const isDir = !final || directory;
    if (existing && (existing.path !== relative || existing.directory !== isDir || (final && existing.explicit))) {
      throw problem(400, `ZIP 中有重复或冲突的路径：${relative}`);
    }
    known.set(key, { path: relative, directory: isDir, explicit: final || Boolean(existing?.explicit) });
    if (known.size > maxEntries) throw problem(413, 'ZIP 中的文件和目录超过 4096 项。');
  }
  return { entry, name, directory };
}

async function readDirectory(zip) {
  if (zip.entryCount > maxEntries) throw problem(413, 'ZIP 条目超过 4096 项。');
  const members = [];
  const known = new Map();
  let total = 0;
  for await (const entry of zip.eachEntry()) {
    if (!entry.canDecodeFileData()) throw problem(400, '请使用未加密的标准 ZIP（存储或 Deflate 压缩）。');
    if (entry.uncompressedSize > maxFileBytes) throw problem(413, 'ZIP 中的单个文件超过 64 MiB。');
    total += entry.uncompressedSize;
    if (total > maxExpandedBytes) throw problem(413, 'ZIP 解压后的总大小超过 256 MiB。');
    members.push(registerMember(entry, known));
  }
  return members;
}

// yauzl checks actual decompressed length; ZIP CRC also detects damaged stored entries.
async function readContent(zip, entry) {
  const stream = await zip.openReadStreamPromise(entry);
  const chunks = [];
  let length = 0;
  let checksum = 0;
  for await (const chunk of stream) {
    length += chunk.length;
    if (length > entry.uncompressedSize) throw problem(400, 'ZIP 文件大小与条目声明不符。');
    checksum = crc32(chunk, checksum);
    chunks.push(chunk);
  }
  if (length !== entry.uncompressedSize || checksum !== entry.crc32) throw problem(400, `ZIP 文件校验失败：${entry.fileName}`);
  return Buffer.concat(chunks, length);
}

export function hasDocumentClass(text) {
  const preamble = text.replace(/(^|[^\\])%[^\r\n]*/gm, '$1');
  return /\\document(?:class|style)\s*[[{]/.test(preamble);
}

export function mainCandidates(texFiles) {
  function rank(file) {
    if (file.name.toLowerCase() === 'main.tex') return 0;
    if (file.documentClass) return 1;
    if (path.posix.basename(file.name).toLowerCase() === 'main.tex') return 2;
    return 3;
  }
  texFiles.sort((a, b) => rank(a) - rank(b)
    || a.name.split('/').length - b.name.split('/').length
    || Number(path.posix.basename(b.name).toLowerCase() === 'main.tex') - Number(path.posix.basename(a.name).toLowerCase() === 'main.tex')
    || a.name.localeCompare(b.name, 'en'));
  return texFiles.map(file => file.name);
}

/** Extract into a new or empty, caller-owned staging directory before project publication. */
export async function extractProjectZip(buffer, targetDir) {
  if (!Buffer.isBuffer(buffer)) buffer = Buffer.from(buffer);
  if (buffer.length > maxZipBytes) throw problem(413, 'ZIP 压缩包超过 64 MiB。');
  const target = await lstat(targetDir).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (target && (!target.isDirectory() || (await readdir(targetDir)).length)) throw new Error('ZIP 导入需要独立的空暂存目录。');
  const staging = await mkdtemp(path.join(path.dirname(targetDir), '.extract-'));
  let zip;
  try {
    zip = await yauzl.fromBufferPromise(buffer, { autoClose: false, strictFileNames: true, validateEntrySizes: true });
    const members = await readDirectory(zip);
    const texFiles = [];
    for (const { entry, name, directory } of members) {
      const file = path.join(staging, name);
      const contents = await readContent(zip, entry);
      if (directory) {
        await mkdir(file, { recursive: true });
      } else {
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, contents, { flag: 'wx' });
        if (/\.tex$/i.test(name)) {
          texFiles.push({ name, documentClass: hasDocumentClass(contents.toString('utf8')) });
        }
      }
    }
    const candidates = mainCandidates(texFiles);
    if (!candidates.length) throw problem(422, 'ZIP 中没有可作为主文档的 .tex 文件。');
    if (target) await rmdir(targetDir);
    await rename(staging, targetDir);
    return { main: candidates[0], candidates };
  } catch (error) {
    if (error.status || ['EACCES', 'EPERM', 'ENOSPC', 'EIO', 'EMFILE', 'ENOENT'].includes(error.code)) throw error;
    throw problem(400, `无法读取 ZIP，压缩包可能已损坏或使用了不支持的格式。${error.message}`);
  } finally {
    zip?.close();
    await rm(staging, { recursive: true, force: true });
  }
}
