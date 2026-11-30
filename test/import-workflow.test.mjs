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

test('standalone uploads keep bytes, respect collisions and set an empty project’s first TeX entry', async t => {
  const origin = await startStudio(t, async data => {
    const project = path.join(data, 'projects', 'research-notes');
    await mkdir(path.join(project, 'source'), {recursive:true});
    await mkdir(path.join(project, 'output'));
    await writeFile(path.join(project, 'project.json'), JSON.stringify({name:'Empty manuscript', main:null}));
  });
  const base = origin + '/api/projects/research-notes';
  const upload = (path, body) => fetch(base + '/upload?' + new URLSearchParams({path}), {
    method:'POST', headers:{'Content-Type':'application/octet-stream'}, body,
  });
  const main = '投稿/附录.tex', content = '\ufeff% TeX source\r\n';
  const first = await upload(main, Buffer.from(content));
  assert.equal(first.status, 201);
  assert.deepEqual(await first.json(), {ok:true, path:main, main, content});
  assert.equal((await upload(main, Buffer.from('replacement'))).status, 409);
  assert.equal((await upload('../outside.tex', Buffer.from('escape'))).status, 400);
  assert.equal((await upload('figures/broken.png', Buffer.from('broken'))).status, 422);

  const legacy = Buffer.from([0xe9, 0x0d, 0x0a]);
  const second = await upload('投稿/old.bib', legacy);
  assert.equal(second.status, 201);
  assert.deepEqual(await second.json(), {ok:true, path:'投稿/old.bib', main, kind:'asset'});
  const dataset = Buffer.from([0, 2, 0xff, 0x0d, 0x0a]);
  const contenders = await Promise.all([upload('投稿/data.bin', dataset), upload('投稿/data.bin', dataset)]);
  assert.deepEqual(contenders.map(response => response.status).sort(), [201,409]);
  const downloaded = await fetch(base + '/asset?' + new URLSearchParams({path:'投稿/data.bin', download:'1'}));
  assert.match(downloaded.headers.get('Content-Disposition'), /^attachment;/);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), dataset);
  const project = await (await fetch(base)).json();
  assert.equal(project.main, main);
  assert.deepEqual(project.directories, ['投稿']);
  const exported = unzipSync(new Uint8Array(await (await fetch(base + '/source.zip')).arrayBuffer()));
  assert.deepEqual(Object.keys(exported).sort(), [main, '投稿/old.bib', '投稿/data.bin'].sort());
  assert.deepEqual(Buffer.from(exported[main]), Buffer.from(content));
  assert.deepEqual(Buffer.from(exported['投稿/old.bib']), legacy);
  assert.deepEqual(Buffer.from(exported['投稿/data.bin']), dataset);
});

test('compiling a second entry preserves the first entry PDF, SyncTeX and project default', {timeout:120_000}, async t => {
  const origin = await startStudio(t);
  const extra = '附录/supplement.tex';
  const source = label => ['\\documentclass{article}','\\begin{document}',label,'\\end{document}'].join('\n');
  const imported = await fetch(origin + '/api/projects/import?name=Two', {method:'POST',
    headers:{'Content-Type':'application/zip'}, body:zipSync({'main.tex':strToU8(source('Primary study')), [extra]:strToU8(source('Supplement'))})});
  const project = await imported.json();
  assert.equal(project.main,'main.tex');
  const base = origin + '/api/projects/' + project.id;
  const build = async target => (await fetch(base + '/compile', {method:'POST',
    headers:{'Content-Type':'application/json'}, body:JSON.stringify({target})})).json();
  const first = await build(), second = await build(extra);
  assert.ok(first.ok,first.log);
  assert.ok(second.ok,second.log);
  assert.equal(second.target,extra);
  const status = await (await fetch(base + '/compile?' + new URLSearchParams({target:extra}))).json();
  assert.equal(status.pdfUrl,second.pdfUrl);
  const details = await (await fetch(base)).json();
  assert.equal(details.main,'main.tex');
  assert.equal(details.pdfUrl,first.pdfUrl);
  const bodies = [];
  for (const proof of [first,second]) {
    const response = await fetch(origin + proof.pdfUrl);
    assert.ok(response.ok);
    bodies.push(Buffer.from(await response.arrayBuffer()));
    const query = new URL(proof.pdfUrl, origin).searchParams;
    query.set('path',proof.target); query.set('line','3');
    const forward = await (await fetch(base + '/synctex?' + query)).json();
    assert.equal(forward.page,1, JSON.stringify(forward));
    query.set('path',proof === first ? extra : 'main.tex');
    assert.equal((await fetch(base + '/synctex?' + query)).status,404);
  }
  assert.notDeepEqual(...bodies);
  const edit = await fetch(base + '/files', {method:'PUT', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({path:extra, content:source('\\UndefinedSupplementCommand')})});
  assert.ok(edit.ok);
  const failed = await build(extra);
  assert.equal(failed.ok,false);
  assert.equal(failed.pdfUrl,second.pdfUrl);
  assert.equal((await (await fetch(base)).json()).pdfUrl,first.pdfUrl);
});
