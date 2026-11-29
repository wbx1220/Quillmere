import test from 'node:test';
import assert from 'node:assert/strict';
import TextOperation from 'ot/lib/text-operation.js';
import {Collaboration} from '../collaboration.mjs';

globalThis.ot = {TextOperation};
const {createCollaboration,inputOperation,rawOffset,displayOffset,transformOffset} = await import('../public/collab-client.js');

test('browser edits preserve original line endings, insertion position and whole Unicode characters', () => {
  const text = '甲\r\n😀aa\r\n乙';
  const op = inputOperation(text,'甲\n😁aa\n乙',[2,4]);
  assert.deepEqual(op.ops,[3,'😁',-2,5]);
  assert.equal(op.apply(text),'甲\r\n😁aa\r\n乙');
  assert.deepEqual(inputOperation('aaa','aaaa',[1,1]).ops,[1,'a',2]);
  assert.equal(inputOperation(text,'甲\n😀aa\n\n乙',[7,7]).apply(text),'甲\r\n😀aa\r\n\r\n乙');
  assert.equal(rawOffset(text,4),5);
  assert.equal(displayOffset(text,5),4);
  const insert = TextOperation.fromJSON([3,'字',8]);
  assert.equal(transformOffset(3,insert),4);
  assert.equal(transformOffset(3,insert,false),3);
});

const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));
async function until(check) {
  const end = Date.now() + 4000;
  while (!check()) {
    assert.ok(Date.now() < end,'timed out waiting for collaboration state');
    await sleep(5);
  }
}
function setup(t) {
  const sources = [];
  class Stream extends EventTarget {
    constructor() { super(); sources.push(this); }
    close() { this.closed = true; }
    send(type,data = {}) {
      if (!this.closed && !this.offline) this.dispatchEvent(new MessageEvent(type,{data:JSON.stringify(data)}));
    }
  }
  const previous = globalThis.EventSource;
  globalThis.EventSource = Stream;
  t.after(() => { globalThis.EventSource = previous; });
  let disk = 'abcd', queue = Promise.resolve();
  const store = new Collaboration({
    read:async () => disk, write:async (_id,_path,value) => { disk = value; },
    onCommit:(_id,path,entry) => sources.forEach(source => source.send('operation',{path,...entry})),
  });
  function tab() {
    const file = {path:'main.tex',content:disk,saved:disk};
    const control = {file, beforePost:null, afterPost:null};
    const api = async (path,method,request) => {
      if (control.source.offline) throw new Error('offline');
      if (method === 'POST') await control.beforePost?.(request);
      const params = new URL(path,'http://example.test').searchParams;
      const response = queue.then(() => method === 'POST' ? store.submit('test',file.path,request) :
        store.get('test',file.path,{epoch:params.get('epoch'),revision:Number(params.get('revision'))}));
      queue = response.catch(() => {});
      const result = await response;
      if (method === 'POST') await control.afterPost?.(request);
      return result;
    };
    const session = createCollaboration({base:'/test',guest:false,api,findFile:() => file,onState(){},onMetadata(){},onRemote(){}});
    t.after(() => session.close());
    control.session = session; control.source = sources.at(-1);
    control.edit = (value) => {
      const op = inputOperation(file.content,value);
      file.content = op.apply(file.content); session.local(file,op);
    };
    session.watch(file); return control;
  }
  return {tab, disk:() => disk, external(value) { disk = value; }};
}
test('an outstanding edit and a buffered edit transform across a concurrent commit', async t => {
  const server = setup(t), a = server.tab(), b = server.tab();
  await until(() => a.file.collabReady && b.file.collabReady);
  const posted = Promise.withResolvers(), release = Promise.withResolvers();
  a.beforePost = async () => { posted.resolve(); await release.promise; };
  a.edit('a甲bcd'); const saved = a.session.flush();
  await posted.promise;
  a.edit('a甲bcd乙');
  b.edit('ab丙cd'); await b.session.flush();
  release.resolve(); await saved;
  await until(() => a.file.content === b.file.content);
  assert.equal(server.disk(),'a甲b丙cd乙');
  assert.equal(a.file.saved,server.disk());
  assert.equal(b.file.content,server.disk());
});

test('reconnecting after a lost acknowledgement avoids duplication and applies subsequent offline edits', async t => {
  const server = setup(t), a = server.tab(), b = server.tab();
  await until(() => a.file.collabReady && b.file.collabReady);
  a.afterPost = () => { a.source.offline = true; throw new Error('lost acknowledgement'); };
  a.edit('甲abcd');
  await assert.rejects(a.session.flush(),/lost acknowledgement/);
  a.edit('甲abcd草稿');
  await until(() => b.file.content === '甲abcd');
  b.edit('甲ab乙cd'); await b.session.flush();
  a.afterPost = null; a.source.offline = false; a.source.send('sync');
  await until(() => !a.session.dirty(a.file) && !b.session.dirty(b.file) && a.file.content === b.file.content);
  assert.equal(a.file.content,'甲ab乙cd草稿');
});

test('remote changes wait for the end of an input method composition', async t => {
  const server = setup(t), a = server.tab(), b = server.tab();
  await until(() => a.file.collabReady && b.file.collabReady);
  a.file.composing = true;
  a.edit('ab拼cd');
  b.edit('abcd稿'); await b.session.flush();
  assert.equal(a.file.content,'ab拼cd');
  a.edit('ab拼音cd'); a.file.composing = false; a.session.compositionEnd(a.file);
  await a.session.flush();
  assert.equal(server.disk(),'ab拼音cd稿');
});

test('a new epoch with competing text keeps the author draft until explicit recovery', async t => {
  const server = setup(t), a = server.tab();
  await until(() => a.file.collabReady);
  a.source.offline = true; a.edit('abcd本地');
  server.external('abcd远端'); a.source.offline = false; a.source.send('sync');
  await until(() => a.file.conflict);
  assert.equal(a.file.content,'abcd本地'); assert.equal(server.disk(),'abcd远端');
  await assert.rejects(a.session.flush(),/本地草稿/);
  await a.session.useLatest(a.file);
  assert.equal(a.file.content,'abcd远端'); assert.equal(a.session.dirty(a.file),false);
});
