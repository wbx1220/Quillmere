import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const [destination, serverPath] = process.argv.slice(2);
if (!destination) throw new Error('用法：node benchmark/run-moye.mjs <新结果目录> [server.mjs 路径]');
const out = path.resolve(destination);
await mkdir(path.dirname(out), { recursive: true });
await mkdir(out);
const cases = ['journal-pdftex', 'thesis-xetex', 'references-luatex'];
const server = path.resolve(serverPath || path.join(here, '../server.mjs'));
const data = await mkdtemp(path.join(tmpdir(), 'moye-comparison-'));
const child = spawn(process.execPath, [server], {
  env: { ...process.env, PORT: '0', LATEX_STUDIO_DATA: data },
  stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
});
const closed = once(child, 'close');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

async function checked(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  return response;
}

try {
  let origin;
  for await (const line of createInterface({ input: child.stdout })) {
    origin = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (origin) break;
  }
  if (!origin) throw new Error('测试服务未能启动。');
  const results = [];
  for (const name of cases) {
    const directory = path.join(out, name);
    await mkdir(directory);
    const zip = await readFile(path.join(here, 'archives', name + '.zip'));
    const project = await (await checked(origin + '/api/projects/import?name=' + name, {
      method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: zip,
    })).json();
    const build = await (await checked(origin + '/api/projects/' + project.id + '/compile', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    })).json();
    await writeFile(path.join(directory, 'compile.txt'), build.log || '', 'utf8');
    let pdfHash = null;
    if (build.ok) {
      const pdf = Buffer.from(await (await checked(origin + build.pdfUrl)).arrayBuffer());
      if (pdf.subarray(0, 5).toString() !== '%PDF-') throw new Error('PDF 响应无效。');
      await writeFile(path.join(directory, 'document.pdf'), pdf);
      pdfHash = sha(pdf);
    }
    results.push({ case: name, zipSha256: sha(zip), main: project.main, ok: build.ok,
      engine: build.engine ?? null, engineVersion: build.engineVersion ?? null,
      bibliography: build.bibliography ?? null, bibliographyEntries: build.bibliographyEntries ?? null,
      passes: build.passes ?? null, warnings: build.warnings ?? [], errors: build.errors, pdfSha256: pdfHash });
    console.log(name, build.ok ? 'PDF' : '编译失败');
  }
  await writeFile(path.join(out, 'manifest.json'), JSON.stringify({ results }, null, 2) + '\n');
  if (results.some(result => !result.ok)) process.exitCode = 1;
} finally {
  child.kill();
  try { await closed; } finally { await rm(data, { recursive: true, force: true, maxRetries: 3 }); }
}
