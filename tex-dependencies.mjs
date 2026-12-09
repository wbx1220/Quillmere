import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import casIndex from './scripts/cas-packages.json' with {type:'json'};
import packageIndex from './scripts/tex-packages.json' with {type:'json'};

const runFile = promisify(execFile);
const maxFiles = 24, maxNames = 80, maxSourceBytes = 512 * 1024;
const simpleFile = /^[a-z0-9][a-z0-9_.-]{0,100}$/i;
const providers = new Map(packageIndex.flatMap(entry => entry.files.map(file => [file, entry])));
for (const entry of casIndex) {
  const provider = {texlive:entry.texlive, miktex:entry.miktex ?? entry.texlive};
  for (const file of entry.files) providers.set(file, provider);
}

// Only package IDs recorded in the bundled distribution manifests are eligible.
// In particular, a template-supplied file name is never a package-manager argument.
export function resolveDependencies(files, distribution) {
  const packages = new Set(), unknown = [];
  for (const file of files) {
    const provider = providers.get(file);
    const id = distribution === 'miktex' || distribution === 'texlive' ? provider?.[distribution] : null;
    if (id && /^[a-z0-9][a-z0-9_-]*$/.test(id) && simpleFile.test(file)) packages.add(id);
    else unknown.push(file);
  }
  return {files, distribution, packages:[...packages], unknown};
}
const commands = new Map([
  ['documentclass', '.cls'], ['LoadClass', '.cls'], ['LoadClassWithOptions', '.cls'],
  ['RequirePackage', '.sty'], ['RequirePackageWithOptions', '.sty'], ['usepackage', '.sty'],
  ['input', '.tex'], ['include', '.tex'],
]);

// Collect literal, top-level preamble declarations. Skip macro bodies, optional
// branches and embedded example files; only the compiler can resolve computed TeX.
export function literalDependencies(source) {
  const text = source.replace(/\\(?:[a-zA-Z@]+|[^\n])|%[^\r\n]*/g, token => token.startsWith('%') ? '' : token);
  const tokens = /\\([a-zA-Z@]+|[\s\S])|[{}]/g;
  const argument = /\s*(?:\[[^\]]{0,2048}\]\s*)?\{([^{}\\%]*)\}/y;
  const found = [];
  let braces = 0, conditions = 0, newIf = false;
  for (let token; (token = tokens.exec(text)); ) {
    if (token[0] === '{') { braces++; continue; }
    if (token[0] === '}') { braces = Math.max(0, braces - 1); continue; }
    if (braces) continue;
    const name = token[1];
    if (newIf) { newIf = false; continue; }
    if (name === 'newif') { newIf = true; continue; }
    if (name === 'fi') { conditions = Math.max(0, conditions - 1); continue; }
    if (/^if/.test(name) && !['ifthenelse', 'ifboolexpr', 'ifbool', 'iftoggle'].includes(name)) {
      conditions++; continue;
    }
    if (conditions) continue;
    if (name === 'endinput') break;
    const suffix = commands.get(name);
    if (!suffix && name !== 'begin') continue;
    argument.lastIndex = tokens.lastIndex;
    const args = argument.exec(text);
    if (!args) continue;
    tokens.lastIndex = argument.lastIndex;
    if (name === 'begin') {
      if (args[1] === 'document') break;
      const end = '\\end{' + args[1] + '}';
      const at = text.indexOf(end, tokens.lastIndex);
      if (at < 0) break;
      tokens.lastIndex = at + end.length;
      continue;
    }
    for (const item of args[1].split(',')) {
      const parts = item.trim().split('/');
      if (!parts.every(part => simpleFile.test(part))) continue;
      const filename = parts.join('/');
      found.push(filename.endsWith(suffix) ? filename : filename + suffix);
      if (found.length === maxNames) return found;
    }
  }
  return found;
}

// Run the chosen distribution's own read-only locator. kpsewhich returns a
// nonzero exit when any requested name is absent. A known kernel file is the
// control that distinguishes this from a broken or unavailable file index.
export async function locateDependencies(names, {executable, engine, workDir, environment, deadline}) {
  const timeout = Math.min(3500, deadline - Date.now());
  if (timeout < 1) return null;
  const lookup = path.join(path.dirname(executable), process.platform === 'win32' ? 'kpsewhich.exe' : 'kpsewhich');
  const flags = ['-no-mktex=tex', '-progname=' + engine, 'latex.ltx', ...names];
  let output;
  try {
    ({stdout:output} = await runFile(lookup, flags, {cwd:workDir, env:environment, timeout, windowsHide:true, maxBuffer:256 * 1024}));
  } catch (error) {
    if (error.killed || typeof error.code !== 'number') return null;
    output = error.stdout || '';
  }
  const files = new Map();
  for (const result of output.trim().split(/\r?\n/).filter(Boolean)) {
    const file = path.resolve(workDir, result);
    if ((await stat(file).catch(() => null))?.isFile()) files.set(path.basename(file).toLowerCase(), file);
  }
  return files.has('latex.ltx') ? files : null;
}

export async function additionalMissingStyles(options, firstMissing, reportedFile) {
  const {projectRoot, workDir, main} = options;
  const queue = [path.join(projectRoot, main)], visited = new Set(), names = new Set();
  const roots = [...new Set([workDir, projectRoot])];
  const failingClass = path.basename(reportedFile);
  let needsTypewriter = false;
  if (/\.(?:sty|cls)$/i.test(failingClass) && simpleFile.test(failingClass)) {
    const resolved = await locateDependencies([failingClass], options);
    if (resolved?.has(failingClass.toLowerCase())) queue.push(resolved.get(failingClass.toLowerCase()));
  }
  while (queue.length && visited.size < maxFiles && names.size < maxNames && Date.now() < options.deadline) {
    const file = queue.shift();
    if (visited.has(file)) continue;
    visited.add(file);
    const info = await stat(file);
    if (!info.isFile() || info.size > maxSourceBytes) continue;
    const source = await readFile(file, 'utf8');
    if (file.endsWith('.tex') && /\\(?:texttt|ttfamily)\b/.test(source.replace(/%[^\r\n]*/g, ''))) needsTypewriter = true;
    for (const name of new Set(literalDependencies(source))) {
      let local;
      for (const root of roots) {
        const candidate = path.join(root, name);
        if ((await stat(candidate).catch(() => null))?.isFile()) { local = candidate; break; }
      }
      if (local) queue.push(local);
      else if (!name.includes('/') && /\.(?:sty|cls)$/i.test(name)) names.add(name);
      if (names.size >= maxNames) break;
    }
  }
  // The standard times package selects Courier for OT1 typewriter text.
  // ICML and other proceedings can load it from their own style files.
  if (options.engine === 'pdflatex' && needsTypewriter && names.has('times.sty') && !names.has('fontenc.sty')) {
    names.add('pcrr7t.tfm');
  }
  names.delete(firstMissing);
  // CAS uses inconsolata when available, which can load upquote at begin-document.
  const cas = [...visited].some(file => /^cas-(?:sc|dc)\.cls$/i.test(path.basename(file)));
  const conditional = cas ? casIndex.filter(entry => entry.whenPresent) : [];
  if (!names.size && !conditional.length) return [];
  const lookups = conditional.flatMap(entry => [entry.whenPresent, ...entry.files]);
  const resolved = await locateDependencies([...names, ...lookups], options);
  if (!resolved) return [];
  for (const entry of conditional) {
    if (resolved.has(entry.whenPresent.toLowerCase())) {
      for (const file of entry.files) if (file !== firstMissing) names.add(file);
    }
  }
  return [...names].filter(name => !resolved.has(name.toLowerCase()));
}

export function dependencyInstallHint(files, distribution) {
  const manager = distribution === 'miktex' ? 'MiKTeX Console 的「Packages」' :
    distribution === 'texlive' ? 'TeX Live Manager' : '本机 TeX 发行版的宏包管理器';
  let hint = '若文件随项目提供，请检查文件和引用路径。若由 TeX 发行版提供，请在 ' + manager + ' 中安装包含该文件的宏包后重编。';
  if (distribution !== 'texlive' && distribution !== 'miktex') return hint;
  const {packages, unknown:unresolved} = resolveDependencies(files, distribution);
  const unknown = unresolved.find(name => simpleFile.test(name));
  if (packages.length) {
    const command = distribution === 'texlive' ? 'tlmgr install' : 'miktex packages install';
    hint += '可在编译机运行 ' + command + ' ' + packages.join(' ') + '。';
  }
  if (unknown && distribution === 'texlive') {
    const pattern = '/' + unknown.replaceAll('.', '\\.') + '$';
    hint += '可用 tlmgr search --global --file "' + pattern + '" 查找所属宏包。';
  } else if (unknown) {
    hint += '可在 CTAN 的文件名搜索中查询 ' + unknown + ' 所属的宏包。';
  }
  return hint;
}
