import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, cp, lstat, mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { installedProgram, toolDirs } from './tex-tools.mjs';
import { additionalMissingStyles, dependencyInstallHint, resolveDependencies } from './tex-dependencies.mjs';
import { publishSyncTeX } from './synctex.mjs';

const runFile = promisify(execFile);
const buildBudgetMs = 120_000;
const maxOutputBytes = 2 * 1024 * 1024;
const missingStyle = /\bLaTeX Error:\s*File\s+[`'‘"]([^`'’"\r\n]+\.(?:sty|cls))['’"]\s+not\s+found\b/i;

const missingBibStyle = /^I couldn't open style file\s+([^\r\n]+\.bst)\s*$/im;
const missingMetric = /\bFont\s+[^\r\n=]{1,160}=\s*([a-z0-9_.-]+)(?:\s+at\s+[0-9.]+pt)?\s+not loadable:\s*Metric \(TFM\) file not found/i;
const missingTypeOne = /\(file\s+([a-z0-9_.-]+\.pfb)\):\s*cannot open Type 1 font file/i;

export function missingEngineDependency(output) {
  const metric = missingMetric.exec(output)?.[1];
  if (metric) return metric + '.tfm';
  return missingStyle.exec(output)?.[1] ?? missingTypeOne.exec(output)?.[1];
}

function readDiagnostics(output, main, workDir, projectRoot, distribution, missing) {
  const errors = [];
  for (const text of output.split(/\r?\n/)) {
    const match = /^\s*(.+\.(?:tex|sty|cls|bib|bst|bbl|ltx)):(\d+):\s*(.+)$/i.exec(text);
    if (!match) continue;
    const reported = match[1].replaceAll('\\', '/');
    const file = path.relative(projectRoot, path.resolve(workDir, reported)).split(path.sep).join('/');
    errors.push({ file, line: Number(match[2]), message: match[3] });
  }
  const line = /^l\.(\d+)\b/m.exec(output)?.[1];
  if (missing) {
    // MiKTeX may print the missing file without a location, then attach the
    // location to "Emergency stop." on the next line of input.
    let index = errors.findIndex(error => missingEngineDependency(error.message) === missing);
    if (index < 0) index = errors.findIndex(error => /^Emergency stop\./i.test(error.message));
    const [location] = index < 0 ? [] : errors.splice(index, 1);
    errors.unshift({
      file: location?.file ?? main,
      line: location?.line ?? (line ? Number(line) : null),
      message: '缺少 LaTeX 依赖文件 ' + missing + '。' + dependencyInstallHint([missing], distribution),
    });
  }
  if (errors.length) return errors;
  const message = /^!\s*(.+)$/m.exec(output)?.[1];
  return message ? [{ file: main, line: line ? Number(line) : null, message }] : [];
}

export function usesEcBitmapFonts(engine, output) {
  if (engine !== 'pdflatex') return false;
  const summary = output.lastIndexOf('\nOutput written on ');
  if (summary === -1) return false;
  // pdfTeX lists embedded fonts in <...> immediately before its output summary.
  // Warnings or mktexpk progress earlier in the log do not prove a font was used.
  let footer = output.slice(0, summary).trimEnd();
  while (footer.endsWith('>')) {
    const start = footer.lastIndexOf('<');
    if (start === -1) break;
    const file = footer.slice(start + 1, -1).replace(/\r?\n/g, '').replaceAll('\\', '/');
    if (/\/fonts\/pk\/(?:[^/<>]+\/)*jknappen\/ec\/(?:dpi\d+\/)?[et]c[a-z]{2}\d{4}\.(?:\d+)?pk$/i.test(file)) return true;
    footer = footer.slice(0, start).trimEnd();
  }
  return false;
}


const engineNames = new Map([['pdflatex', 'pdfLaTeX'], ['xelatex', 'XeLaTeX'], ['lualatex', 'LuaLaTeX']]);

function selectEngine(requested, text) {
  if (requested !== 'auto') {
    if (!engineNames.has(requested)) throw new Error('未知编译器，请选择 pdfLaTeX、XeLaTeX 或 LuaLaTeX。');
    return requested;
  }
  const hint = /^\s*%\s*!\s*tex\s+(?:ts-)?program\s*=\s*([^\r\n]+?)\s*$/im.exec(text.split(/\r?\n/).slice(0, 30).join('\n'));
  if (hint) {
    const engine = hint[1].toLowerCase();
    if (!engineNames.has(engine)) throw new Error(`主文档指定的编译器“${hint[1]}”暂不支持，请在项目中手动选择编译器。`);
    return engine;
  }
  const preamble = text.replace(/(?<!\\)%[^\n]*/g, '').split(/\\begin\s*\{document\}/, 1)[0];
  const packages = new Set();
  for (const entry of preamble.matchAll(/\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{([^}]+)\}/g)) {
    for (const name of entry[1].split(',')) packages.add(name.trim());
  }
  if (['luacode', 'luatexja', 'luaotfload', 'luatexbase'].some(name => packages.has(name))) return 'lualatex';
  if (['fontspec', 'ctex', 'xeCJK', 'unicode-math', 'polyglossia'].some(name => packages.has(name)) ||
      /\\documentclass\s*(?:\[[^\]]*\]\s*)?\{ctex(?:art|book|rep|beamer)\}/.test(preamble)) return 'xelatex';
  return 'pdflatex';
}

// Probe only a selected, installed executable; never execute a command from manuscript metadata.
const engineProbes = new Map();
async function inspectEngine(engine) {
  if (!engineProbes.has(engine)) {
    engineProbes.set(engine, installedProgram(engine).then(async executable => {
      const { stdout } = await runFile(executable, ['--version'], { windowsHide: true, timeout: 15_000 });
      return { executable, miktex: /MiKTeX/i.test(stdout), version: stdout.trim().split(/\r?\n/)[0] };
    }).catch(error => { engineProbes.delete(engine); throw error; }));
  }
  return engineProbes.get(engine);
}

async function optionalText(file) {
  try { return await readFile(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function anyFile(paths) {
  for (const file of paths) {
    try { if ((await stat(file)).isFile()) return true; }
    catch (error) { if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error; }
  }
  return false;
}

// BibTeX traverses \@input for chapters inside the main AUX.
async function bibtexInputs(auxFile, workDir, projectRoot, visited = new Set()) {
  if (visited.has(auxFile)) return [];
  visited.add(auxFile);
  const aux = await optionalText(auxFile) ?? '';
  const inputs = [];
  for (const match of aux.matchAll(/^\\(citation|bibdata|bibstyle|@input)\{([^{}]*)\}/gm)) {
    if (match[1] !== '@input') { inputs.push(match[0]); continue; }
    const nested = path.resolve(workDir, match[2]);
    if (nested.startsWith(projectRoot + path.sep) && /\.aux$/i.test(nested)) {
      inputs.push(...await bibtexInputs(nested, workDir, projectRoot, visited));
    }
  }
  return inputs;
}

function xmlText(value) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return value.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (_, id) => {
    if (!id.startsWith('#')) return entities[id] ?? _;
    return String.fromCodePoint(id[1] === 'x' ? parseInt(id.slice(2), 16) : Number(id.slice(1)));
  });
}

async function bibliographyPlan(workDir, projectRoot, job) {
  const bcf = await optionalText(path.join(workDir, job + '.bcf'));
  if (bcf !== null) {
    const sources = [];
    for (const tag of bcf.matchAll(/<bcf:datasource\b([^>]*)>([^<]*)<\/bcf:datasource>/g)) {
      const name = xmlText(tag[2]).trim();
      if (/\btype="remote"/.test(tag[1]) || /^[\w+.-]+:|^[/\\]/.test(name) ||
          !path.resolve(workDir, name).startsWith(projectRoot + path.sep)) {
        throw new Error('Biber 的文献数据源必须位于项目内，请上传文献库并使用项目相对路径。');
      }
      sources.push(name);
    }
    return { backend: 'biber', signature: bcf, sources };
  }
  const lines = await bibtexInputs(path.join(workDir, job + '.aux'), workDir, projectRoot);
  const sources = lines.filter(line => line.startsWith('\\bibdata{'))
    .flatMap(line => line.slice(9, -1).split(',').map(name => name.endsWith('.bib') ? name : name + '.bib'));
  return sources.length ? { backend: 'bibtex', signature: lines.join('\n'), sources } : null;
}

export async function compileProject({ sourceDir, main, outputDir, engine: requested = 'xelatex' }) {
  let projectRoot;
  let workDir;
  let stagedPdf;
  const logs = [];
  const warnings = [];
  let engine = null, engineVersion = null, bibliography = 'none', bibliographyEntries = 0, passes = 0;
  let miktex = false, distribution, engineExecutable, failedStyle;
  const metadata = () => ({ engine, engineVersion, bibliography, bibliographyEntries, passes, warnings: [...new Set(warnings)] });
  let errors = [];
  const deadline = Date.now() + buildBudgetMs;
  const environment = { ...process.env, openin_any: 'p', openout_any: 'p' };
  if (process.platform === 'win32') environment.NoDefaultCurrentDirectoryInExePath = '1';

  async function run(command, flags, stage) {
    failedStyle = null;
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('编译超时，请检查递归输入或过大的资源。');
    logs.push(`—— ${stage} ——`);
    const options = {
      cwd: workDir, windowsHide: true, timeout: remaining, killSignal: 'SIGKILL',
      maxBuffer: maxOutputBytes, encoding: 'utf8',
      env: environment,
    };
    try {
      const { stdout, stderr } = await runFile(command, flags, options);
      const output = [stdout, stderr].filter(Boolean).join('\n').trimEnd();
      logs.push(output);
      return output;
    } catch (error) {
      const output = [error.stdout, error.stderr].filter(Boolean).join('\n').trimEnd();
      logs.push(output);
      if (command === engineExecutable) failedStyle = missingEngineDependency(output);
      else if (stage === 'BibTeX') failedStyle = missingBibStyle.exec(output)?.[1];
      errors = readDiagnostics(output, main, workDir, projectRoot, distribution, failedStyle);
      if (error.killed || error.signal) throw new Error('编译已超时或被中止。');
      if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new Error('编译日志过大，请检查重复错误。');
      throw new Error(`${stage}失败，请查看编译日志。`);
    }
  }

  try {
    if (path.isAbsolute(main) || main.includes('\\') || main.split('/').some(part => !part || part === '..' || part === '.') || !/\.tex$/i.test(main)) {
      throw new Error('主文档必须是项目中的 .tex 文件。');
    }
    projectRoot = await mkdtemp(path.join(tmpdir(), 'latex-studio-'));
    await cp(sourceDir, projectRoot, {
      recursive: true,
      filter: async file => {
        const entry = await lstat(file);
        if (!entry.isDirectory() && !entry.isFile()) throw new Error('项目包含不支持的文件链接或特殊文件。');
        return true;
      },
    });
    const mainFile = path.join(projectRoot, main);
    if (!(await lstat(mainFile)).isFile()) throw new Error('找不到主文档。');
    workDir = path.dirname(mainFile);
    if (workDir !== projectRoot) {
      // Keep main-relative references first, then look up files from the archive root.
      // An empty final element preserves the TeX distribution's default search path.
      for (const key of ['TEXINPUTS', 'BIBINPUTS', 'BSTINPUTS']) {
        environment[key] = ['.', projectRoot.replaceAll('\\', '/'), environment[key] ?? ''].join(path.delimiter);
      }
    }
    const job = path.parse(main).name;
    const pdf = path.join(workDir, job + '.pdf');
    const bblPath = path.join(workDir, job + '.bbl');
    const importedBbl = await optionalText(bblPath);
    // Imported build state describes another run. Keep .bbl because submission bundles
    // may intentionally provide a finished bibliography without its source database.
    for (const suffix of ['.pdf', '.aux', '.bcf', '.blg', '.run.xml', '.toc', '.out', '.lof', '.lot', '.synctex', '.synctex.gz']) {
      await rm(path.join(workDir, job + suffix), { force: true });
    }
    engine = selectEngine(requested, await readFile(mainFile, 'utf8'));
    const { executable, miktex: isMiKTeX, version } = await inspectEngine(engine);
    miktex = isMiKTeX;
    engineExecutable = executable;
    distribution = miktex ? 'miktex' : /TeX Live/i.test(version) ? 'texlive' : null;
    engineVersion = version;
    logs.push(`编译环境：${version}${requested === 'auto' ? '（自动选择）' : ''}`);
    logs.push(`编译程序：${executable}`);
    for (const dir of new Set([workDir, projectRoot])) {
      if (await anyFile(['latexmkrc', '.latexmkrc'].map(file => path.join(dir, file)))) {
        warnings.push('项目含 latexmkrc。Quillmere 未执行其中的自定义规则，产物可能与 Overleaf 不同。');
        break;
      }
    }
    const pathKey = Object.keys(environment).find(key => key.toUpperCase() === 'PATH') ?? 'PATH';
    environment[pathKey] = [path.dirname(executable), ...toolDirs].join(path.delimiter);
    const engineFlags = miktex
      ? ['--disable-write18', '--disable-installer', '--c-style-errors']
      : ['-no-shell-escape', '-file-line-error'];
    // luaotfload needs regular Lua file access for font metrics. Both distributions
    // accept --nosocket together with the disabled shell escape above.
    if (engine === 'lualatex') engineFlags.push('--nosocket');
    else engineFlags.push(miktex ? '--dont-parse-first-line' : '-no-parse-first-line');
    const args = [...engineFlags, '-synctex=1', '-interaction=nonstopmode', '-halt-on-error', './' + path.basename(main)];
    let lastControl = null, finalLog = '';
    const maxPasses = 6;
    for (let pass = 1; pass <= maxPasses; pass++) {
      passes = pass;
      const stage = `${engineNames.get(engine)} · 第 ${pass} 遍`;
      try {
        finalLog = await run(executable, args, stage);
      } catch (error) {
        // A stale .bbl can prevent even the first pass from finishing, e.g. after
        // changing biblatex versions. Regenerate it if the project supplies sources.
        const bblFailed = errors.some(entry => entry.file.endsWith('.bbl')) || /wrong format version|incompatible.*\.bbl/i.test(logs.at(-1));
        if (pass !== 1 || importedBbl === null || !bblFailed) throw error;
        await rm(bblPath, { force: true });
        errors = [];
        warnings.push('导入的 .bbl 与当前编译环境不兼容，正在尝试从文献库重新生成。');
        finalLog = await run(executable, args, stage + '（重建文献）');
      }
      const plan = await bibliographyPlan(workDir, projectRoot, job);
      let ranBackend = false;
      if (plan && plan.signature !== lastControl) {
        lastControl = plan.signature;
        const sources = plan.sources.filter(name => name !== job + '-blx.bib');
        const candidates = sources.flatMap(name => [path.resolve(workDir, name), path.resolve(projectRoot, name)]);
        const sourceInProject = await anyFile(candidates.filter(file => file.startsWith(projectRoot + path.sep)));
        if (importedBbl !== null && sources.length && !sourceInProject && bibliography !== plan.backend) {
          if (!await anyFile([bblPath])) throw new Error('导入的 .bbl 无法使用，请补充对应的 .bib 文献库后再编译。');
          bibliography = 'provided';
          warnings.push('项目未包含引用的 .bib 文献库，沿用导入的 .bbl。更改引文后请补充 .bib。');
        } else {
          const biber = plan.backend === 'biber';
          const flags = biber ? ['--noconf', './' + job + '.bcf'] :
            [...(miktex ? ['--disable-installer'] : []), './' + job + '.aux'];
          await rm(bblPath, { force: true });
          const backendLog = await run(await installedProgram(plan.backend), flags, biber ? 'Biber' : 'BibTeX');
          bibliography = plan.backend;
          ranBackend = true;
          if (await optionalText(bblPath) === null) throw new Error('文献工具未生成 .bbl，请核对文献库和编译日志。');
          for (const warning of backendLog.split(/\r?\n/).filter(line => /^(?:WARN\s+-|Warning--)/.test(line))) warnings.push(warning);
        }
      }
      const rerun = ranBackend || /Rerun to get|Rerun LaTeX|Please rerun LaTeX|Label\(s\) may have changed/i.test(finalLog);
      if (pass >= 2 && !rerun) break;
      if (pass === maxPasses) warnings.push(`已运行 ${maxPasses} 遍，仍有重编译提示，请检查引用和页码。`);
    }
    if (usesEcBitmapFonts(engine, finalLog)) {
      warnings.push('pdfLaTeX 使用了 EC/TC 位图字体。可在本机安装 cm-super、刷新字体映射后重编，以对齐 Overleaf 的字形。');
    }
    if (/There were undefined (?:references|citations)|(?:Citation|Reference) [^\n]*undefined/i.test(finalLog)) {
      warnings.push('末遍编译仍有未解析的引文或交叉引用，请在日志中核对引用键。');
    }
    if (bibliography !== 'none') {
      const bbl = await optionalText(bblPath) ?? '';
      bibliographyEntries = Array.from(bbl.matchAll(/\\(?:bibitem\s*(?:\[[\s\S]*?\]\s*)?|entry)\s*\{/g)).length;
      logs.push(`文献结果：${bibliography}，.bbl 中 ${bibliographyEntries} 个条目。`);
      if (!bibliographyEntries) warnings.push('生成的 .bbl 中没有文献条目，请核对引用键与文献数据源。');
    }
    logs.push(...new Set(warnings));
    if (!(await lstat(pdf).catch(() => null))?.isFile()) throw new Error('文档没有生成 PDF，请检查是否包含可排版的正文。');
    await mkdir(outputDir, { recursive: true });
    stagedPdf = path.join(outputDir, `.${randomUUID()}.pdf`);
    await copyFile(pdf, stagedPdf);
    await publishSyncTeX({ outputDir, stagedPdf, projectRoot, workDir, sourceDir, job,
      warn(message) { warnings.push(message); logs.push(message); } });
    return { ok: true, log: logs.join('\n'), errors: [], ...metadata() };
  } catch (error) {
    let dependencies;
    if (failedStyle && errors.length) {
      // Diagnose on failure only; an optional or computed package must never
      // prevent an otherwise valid manuscript from compiling.
      const missing = await additionalMissingStyles({
        executable:engineExecutable, engine, workDir, projectRoot, main, environment,
        deadline:Math.min(deadline, Date.now() + 5000),
      }, failedStyle, errors[0].file).catch(() => []);
      dependencies = {...resolveDependencies([failedStyle, ...missing], distribution), engine};
      if (missing.length) {
        const report = '还缺少以下模板依赖：' + missing.join('、') + '。';
        errors[0].message = '缺少 LaTeX 依赖文件 ' + failedStyle + '。' + report +
          dependencyInstallHint([failedStyle, ...missing], distribution);
        logs.push(report);
      }
      logs.push(dependencyInstallHint(dependencies.files, distribution));
    }
    const message = error.message;
    logs.push(message);
    return { ok: false, log: logs.join('\n'), errors: errors.length ? errors : [{ file: main, line: null, message }], dependencies, ...metadata() };
  } finally {
    if (stagedPdf) await rm(stagedPdf, { force: true });
    if (projectRoot) await rm(projectRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}
