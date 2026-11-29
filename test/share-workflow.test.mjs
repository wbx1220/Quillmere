import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../server.mjs', import.meta.url));
const request = (url, method = 'GET', body) => fetch(url, {
  method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});
async function success(url, method, body) {
  const result = await request(url, method, body);
  const value = await result.json();
  assert.ok(result.ok, JSON.stringify(value));
  return value;
}

async function launch(data) {
  const server = spawn(process.execPath, [entry], {
    env: { ...process.env, LATEX_STUDIO_DATA: data, PORT: '0', MOYE_SHARE_HOST: '127.0.0.1', MOYE_SHARE_PORT: '0' },
    windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
  });
  const closed = once(server, 'close');
  let origin;
  for await (const line of createInterface({ input: server.stdout })) {
    origin = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (origin) break;
  }
  assert.ok(origin);
  return { origin, close: async () => { server.kill(); await closed; } };
}

test('invited editors merge and retry on a project-scoped listener, then lose access on revocation', { timeout: 25000 }, async t => {
  const data = await mkdtemp(path.join(tmpdir(), 'moye-share-'));
  const { origin, close } = await launch(data);
  t.after(async () => {
    await close(); await rm(data, { recursive: true, force: true, maxRetries: 3 });
  });
  const { id } = await success(origin + '/api/projects', 'POST', { name: 'Collaborative manuscript' });
  const owner = origin + '/api/projects/' + id;
  const filename = 'sections/shared.tex';
  await success(owner + '/files', 'PUT', { path: filename, createOnly: true, content: 'abc' });
  assert.equal((await success(owner + '/share')).url, null);
  const invite = new URL((await success(owner + '/share', 'POST', {})).url);
  assert.notEqual(invite.origin, origin);
  assert.equal((await success(owner + '/share', 'POST', {})).url, invite.href);
  const token = invite.hash.slice('#join='.length).split('.')[1];
  const guest = invite.origin + '/api/shared/' + id + '/' + token;
  assert.equal((await success(guest)).id, id);
  assert.equal((await request(invite.origin + '/api/projects')).status, 403);
  assert.equal((await request(guest + '/compile', 'POST', {})).status, 403);
  assert.equal((await request(guest.replace(id, 'research-notes'))).status, 403);

  const query = '?path=' + encodeURIComponent(filename);
  const initial = await success(guest + '/document' + query);
  const makeEdit = operation => ({ path: filename, epoch: initial.epoch, revision: initial.revision, clientId: randomUUID(), sequence: 1, operation });
  const left = makeEdit(['甲', 3]), right = makeEdit([3, '乙']);
  const events = await fetch(guest + '/events?clientId=' + left.clientId);
  assert.match(events.headers.get('content-type'), /text\/event-stream/);
  await Promise.all([success(owner + '/ops', 'POST', left), success(guest + '/ops', 'POST', right)]);
  await success(guest + '/ops', 'POST', right);
  const latest = await success(owner + '/document' + query);
  assert.equal(latest.content, '甲abc乙');
  assert.equal(latest.revision, initial.revision + 2);
  const caughtUp = await success(guest + '/document' + query + '&epoch=' + initial.epoch + '&revision=' + initial.revision);
  assert.equal(caughtUp.operations.length, 2);
  assert.equal(await readFile(path.join(data, 'projects', id, 'source', filename), 'utf8'), latest.content);
  assert.equal((await request(owner + '/files', 'PUT', { path: filename, content: 'stale' })).status, 409);

  // Keep the listener up so the revoked URL can be checked against a live server.
  await success(origin + '/api/projects/research-notes/share', 'POST', {});
  await success(owner + '/share', 'DELETE');
  const stream = await events.text();
  for (const event of ['sync', 'presence', 'operation', 'revoked']) assert.ok(stream.includes('event: ' + event));
  assert.equal((await request(guest + '/ops', 'POST', right)).status, 403);
  assert.equal((await request(guest)).status, 403);
  assert.notEqual((await success(owner + '/share', 'POST', {})).url, invite.href);
});

function guestBase(invitation) {
  const url = new URL(invitation);
  const [projectId, token] = url.hash.slice('#join='.length).split('.');
  return url.origin + '/api/shared/' + projectId + '/' + token;
}

test('project filing and renaming survive restart, copies keep only the manuscript, and invitations stay scoped', async t => {
  const data = await mkdtemp(path.join(tmpdir(), 'quillmere-project-management-'));
  let service = await launch(data);
  t.after(async () => {
    await service.close();
    await rm(data, { recursive: true, force: true, maxRetries: 3 });
  });
  const projects = () => service.origin + '/api/projects';
  const id = 'research-notes';
  const original = () => projects() + '/' + id;
  const listIds = async query => (await success(projects() + query)).projects.map(p => p.id);
  const record = path.join(data, 'projects', id);
  const source = path.join(record, 'source');
  const main = '投稿/论文.tex';
  const bytes = Buffer.from([0, 255, 127, 103]);
  await mkdir(path.join(source, '投稿', 'figures', 'empty'), { recursive: true });
  await writeFile(path.join(source, main), 'Original paper.');
  await writeFile(path.join(source, '投稿', 'figures', 'raw.bin'), bytes);
  await success(original() + '/main', 'PUT', { path:main, engine:'lualatex' });
  const stored = JSON.parse(await readFile(path.join(record, 'project.json')));
  await writeFile(path.join(record, 'project.json'), JSON.stringify({ ...stored, extra:'preserved' }));
  const [before] = (await success(projects())).projects;
  const invite = await success(original() + '/share', 'POST', {});
  const guest = guestBase(invite.url);
  for (const fields of [{}, { name:' ' }, { state:'deleted' }, { name:'bad', state:'trashed' }]) {
    assert.equal((await request(original(), 'PATCH', fields)).status, 400);
  }
  assert.equal((await request(projects() + '?state=other')).status, 400);
  assert.equal((await request(guest, 'PATCH', { name:'not allowed' })).status, 403);
  assert.equal((await request(guest + '/copy', 'POST', { name:'not allowed' })).status, 403);
  const streams = await fetch(guest + '/events?clientId=' + randomUUID(), {signal:AbortSignal.timeout(8000)});
  const reader = streams.body.getReader();
  try {
    await Promise.all([success(original(), 'PATCH', { name:'  第一版  ' }),
      success(original(), 'PATCH', { state:'archived' })]);
    let received = '';
    const decoder = new TextDecoder();
    while (!received.includes('第一版')) {
      const {done,value} = await reader.read();
      assert.ok(!done);
      received += decoder.decode(value, {stream:true});
    }
    assert.match(received, /event: project-name/);
  } finally { await reader.cancel(); }
  assert.deepEqual(await listIds(''), []);
  const [archived] = (await success(projects() + '?state=archived')).projects;
  assert.equal(archived.name, '第一版');
  assert.equal(archived.updatedAt, before.updatedAt);
  assert.equal((await success(guest)).state, undefined);
  assert.equal((await success(guest)).name, archived.name);
  assert.equal((await success(original(), 'PATCH', {state:'trashed'})).updatedAt, before.updatedAt);
  assert.deepEqual(await listIds('?state=archived'), []);
  assert.equal((await success(guest + '/document?path=' + encodeURIComponent(main))).content, 'Original paper.');
  await service.close();
  service = await launch(data);
  assert.deepEqual(await listIds(''), []);
  assert.deepEqual(await listIds('?state=trashed'), [id]);
  assert.equal((await success(original(), 'PATCH', {state:'active'})).id, id);
  assert.deepEqual(await listIds(''), [id]);
  const recoveredInvite = await success(original() + '/share');
  assert.equal(new URL(recoveredInvite.url).hash, new URL(invite.url).hash);
  await writeFile(path.join(record, 'comments.json'), '{"threads":[]}');
  await writeFile(path.join(record, 'output', 'old-result.log'), 'old build');
  const copied = await success(original() + '/copy', 'POST', {name:'独立副本'});
  assert.notEqual(copied.id, id);
  assert.equal(copied.main, main);
  assert.equal(copied.engine, 'lualatex');
  assert.equal(copied.state, 'active');
  const copy = projects() + '/' + copied.id;
  assert.equal((await success(copy + '/share')).url, null);
  const copiedDir = path.join(data, 'projects', copied.id);
  assert.deepEqual((await readdir(copiedDir)).sort(), ['output', 'project.json', 'source']);
  assert.deepEqual(await readdir(path.join(copiedDir, 'output')), []);
  assert.deepEqual(await readdir(path.join(copiedDir, 'source', '投稿', 'figures', 'empty')), []);
  assert.deepEqual(await readFile(path.join(copiedDir, 'source', '投稿', 'figures', 'raw.bin')), bytes);
  await success(copy + '/files', 'PUT', {path:main, content:'Independent revision.'});
  assert.equal(await readFile(path.join(source, main), 'utf8'), 'Original paper.');
  assert.equal(JSON.parse(await readFile(path.join(record, 'project.json'))).extra, 'preserved');
});

test('named invitations persist per person, enforce live role changes, and migrate an existing link', { timeout: 25000 }, async t => {
  const data = await mkdtemp(path.join(tmpdir(), 'moye-members-'));
  let service = await launch(data);
  t.after(async () => {
    await service.close(); await rm(data, { recursive: true, force: true, maxRetries: 3 });
  });
  await service.close();
  const oldToken = 'a'.repeat(43);
  const project = 'research-notes';
  await writeFile(path.join(data, 'projects', project, 'invite.json'), JSON.stringify({ token: oldToken }));
  service = await launch(data);
  let owner = service.origin + '/api/projects/' + project;
  const old = await success(owner + '/share');
  assert.equal(new URL(old.url).hash, '#join=' + project + '.' + oldToken);
  assert.equal((await success(guestBase(old.url))).me.role, 'editor');
  const base = owner + '/members';
  await success(base + '?memberId=owner', 'PATCH', { name: '李老师' });
  const created = await success(base, 'POST', { name: '张同学', role: 'viewer' });
  const reader = created.members.at(-1);
  const writer = (await success(base, 'POST', { name: '王同学', role: 'editor' })).members.at(-1);
  assert.notEqual(reader.url, writer.url);
  const readerApi = guestBase(reader.url), writerApi = guestBase(writer.url);
  assert.deepEqual((await success(readerApi)).me, { id: reader.id, name: '张同学', role: 'viewer' });
  assert.equal((await success(owner)).me.name, '李老师');
  assert.equal((await request(readerApi + '/members?memberId=' + reader.id, 'PATCH', { role: 'editor' })).status, 403);
  assert.equal((await request(base, 'POST', { name: '   ', role: 'viewer' })).status, 400);
  assert.equal((await request(base, 'POST', { name: '王', role: 'owner' })).status, 400);
  const filename = 'members.tex', clientId = randomUUID();
  await success(owner + '/files', 'PUT', { path: filename, createOnly: true, content: 'ab' });
  const snapshot = await success(readerApi + '/document?path=' + filename);
  const edit = { path: filename, epoch: snapshot.epoch, revision: 0, clientId, sequence: 1, operation: [1, '甲', 1] };
  const denied = await request(readerApi + '/ops', 'POST', { ...edit, role: 'editor', memberId: writer.id });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).code, 'READ_ONLY');
  // Two different members can safely use the same window id/sequence.
  const first = await success(writerApi + '/ops', 'POST', { ...edit, memberId: reader.id });
  assert.equal(first.operations[0].memberId, writer.id);
  const events = await fetch(readerApi + '/events?clientId=' + clientId);
  await success(base + '?memberId=' + reader.id, 'PATCH', { role: 'editor' });
  await success(readerApi + '/ops', 'POST', { ...edit, revision: 1, operation: [3, '乙'] });
  await success(base + '?memberId=' + reader.id, 'PATCH', { role: 'viewer' });
  assert.equal((await request(readerApi + '/ops', 'POST', { ...edit, sequence: 2 })).status, 403);
  const state = await success(readerApi + '/document?path=' + filename);
  assert.equal(state.content, 'a甲b乙');
  assert.equal(state.revision, 2);
  await success(base + '?memberId=' + reader.id, 'DELETE');
  const stream = await events.text();
  assert.match(stream, /event: access\ndata: [^\n]*"role":"editor"/);
  assert.match(stream, /event: access\ndata: [^\n]*"role":"viewer"/);
  assert.match(stream, /event: revoked/);
  assert.ok(!stream.includes(new URL(writer.url).hash.split('.')[1]));
  assert.equal((await request(readerApi)).status, 403);
  assert.equal((await success(writerApi)).me.role, 'editor');
  await success(base + '?memberId=' + writer.id, 'PATCH', { name: '王教授', role: 'viewer' });
  await service.close();
  service = await launch(data);
  owner = service.origin + '/api/projects/' + project;
  const restored = await success(owner + '/members');
  assert.equal(restored.owner.name, '李老师');
  assert.deepEqual(restored.members.map(m => m.id), ['legacy', writer.id]);
  const restoredWriter = restored.members.at(-1);
  assert.equal(new URL(restoredWriter.url).hash, new URL(writer.url).hash);
  assert.deepEqual((await success(guestBase(restoredWriter.url))).me, { id: writer.id, name: '王教授', role: 'viewer' });
});
