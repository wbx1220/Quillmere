import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { strToU8, unzipSync, zipSync } from 'fflate';

const entry = fileURLToPath(new URL('../server.mjs', import.meta.url));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAwAAAAICAIAAABChommAAAAFElEQVR4nGNkaGhgIASYCKoY9ooAL/cBEDR+AwkAAAAASUVORK5CYII=', 'base64');

async function startStudio(t, seed) {
  const data = await mkdtemp(path.join(tmpdir(), 'moye-import-test-'));
  if (seed) await seed(data);
  const server = spawn(process.execPath, [entry], {
    env: { ...process.env, PORT: '0', LATEX_STUDIO_DATA: data },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let stderr = '';
  server.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const closed = once(server, 'close');
  t.after(async () => {
    server.kill();
    await closed;
    await rm(data, { recursive: true, force: true, maxRetries: 3 });
  });
  for await (const line of createInterface({ input: server.stdout })) {
    const origin = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (origin) return origin;
  }
  throw new Error('Server failed to start: ' + stderr);
}

test('dashboard orders legacy projects by saved manuscript and settings, independently of opening or building', async t => {
  const legacy = 'research-notes';
  const peer = 'c423efb5-c42c-4836-b0e4-d68ccb4d153c';
  const older = new Date('2021-01-01T00:00:00Z');
  const recent = new Date('2024-09-19T12:00:00Z');
  let projectsDir;
  const origin = await startStudio(t, async data => {
    projectsDir = path.join(data, 'projects');
    for (const id of [legacy, peer]) {
      const dir = path.join(projectsDir, id);
      await mkdir(path.join(dir, 'source', 'sections'), { recursive: true });
      await mkdir(path.join(dir, 'output'));
      for (const [file, content] of [
        ['project.json', JSON.stringify({ name: '同名论文', main: 'main.tex' })],
        ['source/main.tex', 'Example manuscript'],
        ['source/sections/appendix.tex', 'Appendix'],
      ]) {
        const filename = path.join(dir, file);
        await writeFile(filename, content);
        await utimes(filename, older, older);
      }
      await writeFile(path.join(dir, 'output', 'document.log'), 'more recent build output');
    }
  });
  const list = async () => (await (await fetch(origin + '/api/projects')).json()).projects;
  const dates = async () => (await list()).map(p => [p.id, p.updatedAt]);
  const initially = await dates();
  assert.deepEqual(initially, [peer, legacy].map(id => [id, older.toISOString()]));
  const chapter = path.join(projectsDir, legacy, 'source', 'sections', 'appendix.tex');
  await utimes(chapter, recent, recent);
  assert.deepEqual(await dates(), [[legacy, recent.toISOString()], [peer, older.toISOString()]]);
  const endpoint = origin + '/api/projects/' + peer;
  assert.ok((await fetch(endpoint)).ok);
  assert.ok((await fetch(endpoint + '/document?path=main.tex')).ok);
  const changeSettings = engine => fetch(endpoint + '/main', { method: 'PUT',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path:'main.tex', engine }) });
  assert.ok((await changeSettings('xelatex')).ok);
  assert.deepEqual(await dates(), [[legacy, recent.toISOString()], [peer, older.toISOString()]]);
  assert.ok((await changeSettings('lualatex')).ok);
  assert.equal((await list())[0].id, peer);
});

test('import, edit, upload, compile and export preserve a nested manuscript', { timeout: 120_000 }, async (t) => {
  const origin = await startStudio(t);
  const root = '期刊投稿/';
  const main = root + 'manuscript.tex';
  const chapter = root + 'sections/results.tex';
  const image = root + 'figures/raw/信号图.png';
  const uploadPath = root + 'figures/revised/第二版.png';
  const emptyDir = root + 'appendices/';
  const tex = String.raw`\documentclass{article}
\usepackage{graphicx}
\begin{document}
\input{sections/results}
\end{document}`;
  const contents = {
    [main]: strToU8(tex),
    [chapter]: strToU8(String.raw`Original figure: \includegraphics{figures/raw/信号图.png}`),
    [image]: png,
    [emptyDir]: new Uint8Array(),
  };
  const imported = await fetch(origin + '/api/projects/import?name=Paper', {
    method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: zipSync(contents),
  });
  const project = await imported.json();
  assert.ok(imported.ok, JSON.stringify(project));
  assert.equal(project.main, main);
  assert.equal(project.engine, 'auto');
  const latest = async () => (await (await fetch(origin + '/api/projects')).json()).projects[0];
  assert.equal((await latest()).updatedAt, project.updatedAt);
  const base = origin + '/api/projects/' + project.id;
  const details = await (await fetch(base)).json();
  assert.equal(details.files.find(f => f.path === image)?.kind, 'image');
  assert.ok(details.directories.includes(emptyDir.slice(0, -1)));

  const upload = () => fetch(base + '/images?path=' + encodeURIComponent(uploadPath), {
    method: 'POST', headers: { 'Content-Type': 'image/png' }, body: png,
  });
  assert.ok((await upload()).ok);
  assert.equal((await upload()).status, 409);
  const asset = await fetch(base + '/asset?path=' + encodeURIComponent(uploadPath));
  assert.equal(asset.headers.get('Content-Type')?.split(';')[0], 'image/png');
  assert.deepEqual(Buffer.from(await asset.arrayBuffer()), png);

  const revised = String.raw`\includegraphics{figures/raw/信号图.png}
\includegraphics{figures/revised/第二版.png}`;
  const put = await fetch(base + '/files', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: chapter, content: revised }) });
  assert.ok(put.ok);
  const saved = await latest();
  assert.equal(saved.id, project.id);
  assert.ok(saved.updatedAt > project.updatedAt);
  const build = await (await fetch(base + '/compile', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
  assert.equal(build.ok, true, build.log);
  assert.equal(build.engine, 'pdflatex');
  assert.equal((await latest()).updatedAt, saved.updatedAt);
  const pdf = await fetch(origin + build.pdfUrl);
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');

  const archive = unzipSync(new Uint8Array(await (await fetch(base + '/source.zip')).arrayBuffer()));
  assert.deepEqual(Object.keys(archive).sort(), [...Object.keys(contents), uploadPath].sort());
  assert.deepEqual(Buffer.from(archive[chapter]), Buffer.from(revised));
  assert.deepEqual(Buffer.from(archive[image]), png);
  assert.deepEqual(Buffer.from(archive[uploadPath]), png);

  const settings = engine => fetch(base + '/main', { method: 'PUT',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: main, engine }) });
  assert.equal((await settings('unsupported')).status, 400);
  assert.ok((await settings('lualatex')).ok);
  const changed = await (await fetch(base)).json();
  assert.equal(changed.engine, 'lualatex');
  assert.equal(changed.pdfUrl, null);
  assert.equal((await fetch(base + '/pdf')).status, 404);
  assert.equal((await (await settings()).json()).engine, 'lualatex');
  assert.ok((await settings('auto')).ok);
  assert.ok((await (await fetch(base)).json()).pdfUrl);
});
