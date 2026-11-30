// Run with node docs/design-preview/serve.mjs from a Quillmere source checkout.
import { cp, mkdir, mkdtemp, readFile, readdir, utimes, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { unzipSync } from 'fflate';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const designs = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(designs, '../..');
// These three historical studies were drawn for the original project table and
// toolbar. Serve their matching markup even when launched from a newer checkout.
const baseline = '2c21e3a2dc5156ac707448f40fe30867633219fb';
const original = unzipSync(execFileSync('git', [
  'archive', '--format=zip', baseline, '--', 'public', ':(top,glob)*.mjs',
], { cwd: root, maxBuffer: 16 * 1024 * 1024 }));
const stage = await mkdtemp(path.join(tmpdir(), 'quillmere-design-'));
const assets = path.join(stage, 'public', 'design-preview');
await Promise.all([
  cp(path.join(root, 'examples'), path.join(stage, 'examples'), { recursive: true }),
  cp(path.join(root, 'node_modules'), path.join(stage, 'node_modules'), { recursive: true }),
]);
for (const [name, bytes] of Object.entries(original)) {
  if (name.endsWith('/')) continue;
  const target = path.join(stage, name);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, bytes);
}
await mkdir(assets);
for (const name of await readdir(designs)) {
  if (/\.(html|css|png|js)$/.test(name)) await cp(path.join(designs, name), path.join(assets, name));
}
const gallery = path.join(assets, 'index.html');
await writeFile(gallery, (await readFile(gallery, 'utf8')).replace('<html lang="zh-CN">', '<html lang="zh-CN" data-demo>'));
for (const name of ['index.html', 'editor.html']) {
  const file = path.join(stage, 'public', name);
  const html = await readFile(file, 'utf8');
  await writeFile(file, html.replace('</head>', '<script src="/design-preview/theme.js"></script></head>'));
}

const papers = [
  ['有限采样下的信号重建', 'examples/paper', 'xelatex'],
  ['短时降水观测的误差分析', 'benchmark/fixtures/thesis-xetex', 'xelatex'],
  ['Repeatability of a small sensor array', 'benchmark/fixtures/journal-pdftex', 'pdflatex'],
  ['重复调查中的参考样本排序', 'benchmark/fixtures/references-luatex', 'lualatex'],
];
const store = path.join(stage, 'demo-papers');
for (const [index, [name, source, engine]] of papers.entries()) {
  const project = path.join(store, 'projects', index ? randomUUID() : 'research-notes');
  const sourceDir = path.join(project, 'source');
  await mkdir(path.join(project, 'output'), { recursive: true });
  await cp(path.join(root, source), sourceDir, { recursive: true });
  const meta = path.join(project, 'project.json');
  await writeFile(meta, JSON.stringify({ name, main: 'main.tex', engine }));
  const date = new Date(Date.now() - index * 86400000);
  for (const file of await readdir(sourceDir, { recursive: true, withFileTypes: true })) {
    if (file.isFile()) await utimes(path.join(file.parentPath, file.name), date, date);
  }
  await utimes(meta, date, date);
}
Object.assign(process.env, {
  LATEX_STUDIO_DATA: store, PORT: process.env.QUILLMERE_PREVIEW_PORT || '0',
  MOYE_SHARE_HOST: '127.0.0.1', MOYE_SHARE_PORT: '0',
});
console.log('Demo papers:', store);
console.log('Open /design-preview/index.html on the address below.');
await import(pathToFileURL(path.join(stage, 'server.mjs')).href);
