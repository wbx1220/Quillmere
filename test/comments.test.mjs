import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Collaboration } from '../collaboration.mjs';
import { CommentStore } from '../comments.mjs';
import { mapRange } from '../annotation-range.mjs';

const owner = {id:'owner', name:'主笔', role:'owner'};
const reviewer = {id:'li', name:'李老师', role:'reviewer'};
const viewer = {id:'wu', name:'吴', role:'viewer'};
const filename = '章节/实验.tex', project = 'p';

async function setup(t, text) {
  const dir = await mkdtemp(path.join(tmpdir(),'moye-comments-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  let counter = 0, failWrite = false;
  const getDocument = (...args) => core.get(...args);
  const makeStore = () => new CommentStore({directory:() => dir,getDocument});
  const comments = makeStore();
  const core = new Collaboration({read:async () => text, write:async (_id, _path, next) => { text = next; }});
  const version = () => core.get(project,filename);
  const list = () => comments.list(project,filename);
  async function create(start,end,author = owner) {
    const {epoch,revision,content} = await version();
    return comments.change(project,{action:'create',path:filename,epoch,revision,start,end,quote:content.slice(start,end),
      body:'请核对测量单位。',requestId:'new-' + ++counter},author);
  }
  async function edit(parts) {
    const {epoch,revision,content} = await version();
    let cursor = 0, next = '';
    for (const part of parts) {
      if (typeof part === 'string') next += part;
      else {
        if (part > 0) next += content.slice(cursor,cursor+part);
        cursor += Math.abs(part);
      }
    }
    await comments.prepareWrite(project,filename,content,next,parts);
    if (failWrite) return;
    return core.submit(project,filename,{epoch,revision,clientId:'a',sequence:++counter,operation:parts});
  }
  return {dir,comments,makeStore,version,list,create,edit,fail:value => { failWrite = value; },external:value => { text = value; }};
}

test('comments follow the selected occurrence through edits, with exact UTF-16 boundaries, then retain a detached discussion', async t => {
  const prefix = '甲😀\r\n';
  const s = await setup(t,prefix + '单位，单位，又一处单位');
  const start = prefix.length + 3, end = start + 2;
  await s.create(start,end);
  const {content} = await s.version();
  await s.edit([start,'边界',1,'内',1,'后',content.length-end]);
  let [thread] = (await s.list()).threads;
  assert.equal(thread.quote,'单位');
  assert.equal(thread.currentQuote,'单内位');
  assert.deepEqual(thread.range,{start:start+2,end:end+3,detached:false});
  const nextLength = (await s.version()).content.length;
  await s.edit([thread.range.start, -3, nextLength-thread.range.end]);
  [thread] = (await s.list()).threads;
  assert.equal(thread.range.detached,true);
  assert.equal(thread.quote,'单位');
  assert.equal(thread.messages[0].author.name,'主笔');
  assert.equal(thread.currentQuote,'');
});

test('a sent comment can cross a peer insertion while composing; a removed selection cannot be transferred to matching words elsewhere', async t => {
  const s = await setup(t,'AA BB AA');
  const {epoch,revision} = await s.version();
  const create = {action:'create',path:filename,requestId:'one',epoch,revision,start:6,end:8,quote:'AA',body:'第二处'};
  await s.edit(['开头',8]);
  const [thread] = (await s.comments.change(project,create,reviewer)).threads;
  assert.equal(thread.range.start,8);
  await s.edit([8,-2]);
  await assert.rejects(s.comments.change(project,{...create,requestId:'two'},reviewer),err => err.status === 409);
  assert.equal((await s.comments.change(project,create,reviewer)).threads.length,1);
});

test('persisted comments and replies support retry, role-based resolve and reopen', async t => {
  const s = await setup(t,'ABC');
  const {threads:[thread]} = await s.create(0,2);
  const data = {path:filename,threadId:thread.id};
  const reply = {...data,action:'reply',requestId:'reply1',body:'已查证。',author:{name:'伪造'}};
  await s.comments.change(project,reply,reviewer);
  await s.comments.change(project,reply,reviewer);
  const reloaded = s.makeStore();
  const [persisted] = (await reloaded.list(project,filename)).threads;
  assert.equal(persisted.messages.length,2);
  assert.deepEqual(persisted.messages[1].author,{id:reviewer.id,name:reviewer.name});
  const resolve = {...data,action:'resolve'};
  await assert.rejects(reloaded.change(project,resolve,reviewer),err=>err.status === 403);
  await assert.rejects(reloaded.change(project,reply,viewer),err=>err.status === 403);
  assert.equal((await reloaded.change(project,resolve,owner)).threads[0].resolved,true);
  await assert.rejects(reloaded.change(project,{...reply,requestId:'new'},reviewer),err=>err.status === 409);
  assert.equal((await reloaded.change(project,{...data,action:'reopen'},owner)).threads[0].resolved,false);
});

test('restart after a failed source write uses old anchors; unrelated file contents safely detach them', async t => {
  const s = await setup(t,'abc DEF');
  await s.create(4,7);
  s.fail(true);
  await s.edit(['wo',7]);
  assert.equal((await s.makeStore().list(project,filename)).threads[0].range.start,4);
  s.fail(false);
  await s.edit(['!',7]);
  assert.equal((await s.makeStore().list(project,filename)).threads[0].range.start,5);
  s.external('DEF is unrelated');
  assert.equal((await s.makeStore().list(project,filename)).threads[0].range.detached,true);
  assert.deepEqual(mapRange(1,1,[1,'ABC',1]),{start:4,end:4,detached:false});
});

test('adding discussion beyond the storage budget leaves the previous metadata intact', async t => {
  const s = await setup(t,'abc');
  const {threads:[thread]} = await s.create(0,1);
  const file = path.join(s.dir,'comments.json');
  const book = JSON.parse(await readFile(file,'utf8')), messages = book.files[0].threads[0].messages;
  const base = messages[0], padded = {...base,body:'x'.repeat(12000)};
  const budget = 8 * 1024 * 1024, entrySize = Buffer.byteLength(JSON.stringify(padded)) + 1;
  const count = Math.floor((budget - 1024 - Buffer.byteLength(JSON.stringify(book))) / entrySize);
  for (let i=0; i<count; i++) messages.push(padded);
  messages.push({...base,body:'x'.repeat(Math.max(1,budget - 512 - Buffer.byteLength(JSON.stringify(book)) - entrySize + 12000))});
  const previous = JSON.stringify(book);
  assert.ok(Buffer.byteLength(previous) < budget);
  await writeFile(file,previous);
  await assert.rejects(s.comments.change(project,{path:filename,threadId:thread.id,action:'reply',
    requestId:'too-much',body:'a'.repeat(12000)},owner),e=>e.status === 413);
  assert.equal(await readFile(file,'utf8'),previous);
});
