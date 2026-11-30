import {compileStructure} from './visual-model.js';

// Resolve a literal project path against the directory of a TeX entry or chapter.
function rootPath(sourcePath, value) {
  const relative = value.trim().replace(/^"(.+)"$/, '$1').replaceAll('\\','/');
  if (!relative || /^(?:\/|[a-z]:)/i.test(relative)) return null;
  const parts = sourcePath.split('/').slice(0, -1);
  for (const part of relative.split('/')) {
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

const parsedFiles = new WeakMap();

function parseFile(file) {
  const previous = parsedFiles.get(file);
  if (previous && previous.content === file.content) return previous;
  const content = file.content;
  const codeStart = content.search(/^[^\S\r\n]*[^\s%]/m);
  const header = codeStart < 0 ? content : content.slice(0, codeStart);
  const parsed = {
    content,
    root: /^[^\S\r\n]*%[ \t]*![ \t]*tex[ \t]+root[ \t]*=[ \t]*([^\r\n]*)/im.exec(header)?.[1],
    ...compileStructure(content),
  };
  parsedFiles.set(file, parsed);
  return parsed;
}

function includesChapter(entry, chapter, files) {
  const pending = [entry], visited = new Set();
  while (pending.length) {
    const file = pending.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    for (const input of parseFile(file).inputs) {
      const name = input.toLowerCase().endsWith('.tex') ? input : input + '.tex';
      // The compiler runs in the entry's directory and adds the project root to TEXINPUTS.
      const child = files.get(rootPath(entry.path, name)) || files.get(rootPath('', name));
      if (child === chapter) return true;
      if (typeof child?.content === 'string' && !visited.has(child)) pending.push(child);
    }
  }
  return false;
}

export function compileTarget(file, main, files) {
  if (!file || !/\.tex$/i.test(file.path)) return {path:main};
  if (typeof file.content !== 'string') return {path:file.path};
  const {root, standalone} = parseFile(file);
  if (root !== undefined) {
    const path = rootPath(file.path, root);
    if (!path || !/\.tex$/i.test(path) || !files.has(path)) {
      return {path:null, error:'找不到 % !TeX root 指定的编译入口，请检查路径。'};
    }
    return {path};
  }
  if (standalone || file.path === main) return {path:file.path};
  const defaultEntry = files.get(main);
  if (typeof defaultEntry?.content === 'string' && includesChapter(defaultEntry, file, files)) return {path:main};
  for (const entry of files.values()) {
    if (entry.path !== main && /\.tex$/i.test(entry.path) && typeof entry.content === 'string' &&
        parseFile(entry).standalone && includesChapter(entry, file, files)) return {path:entry.path};
  }
  return {path:main || file.path};
}
