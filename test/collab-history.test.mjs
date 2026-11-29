import assert from 'node:assert/strict';
import test from 'node:test';
import TextOperation from 'ot/lib/text-operation.js';
import UndoManager from 'ot/lib/undo-manager.js';
import {beginComposition, finishComposition, historyEdit, recordEdit, resetHistory, transformHistory} from '../public/edit-history.js';

globalThis.ot = {TextOperation,UndoManager};
const {createCollaboration, inputOperation} = await import('../public/collab-client.js');

function local(file, operation, inputType = 'insertFromPaste') {
  recordEdit(file,operation,file.content,inputType);
  file.content = operation.apply(file.content);
}
function remote(file, operation) {
  transformHistory(file,operation);
  file.content = operation.apply(file.content);
}
function undo(file, redo = false) {
  const operation = historyEdit(file,redo);
  if (operation) file.content = operation.apply(file.content);
  return operation;
}
const op = parts => TextOperation.fromJSON(parts);

test('selective undo and redo retain another author’s edits inside and around a local insertion', () => {
  const file = {content:'a\r\nb'};
  local(file,op([3,'甲😀乙',1]));
  remote(file,op([4,'李',3, '尾',1]));
  assert.equal(file.content,'a\r\n甲李😀乙尾b');
  undo(file);
  assert.equal(file.content,'a\r\n李尾b');
  remote(file,op(['新',file.content.length]));
  undo(file,true);
  assert.equal(file.content,'新a\r\n甲李😀乙尾b');
});

test('undo restores a local replacement and skips locally inserted text already removed by the peer', () => {
  const file = {content:'first last'};
  local(file,op(['title',-5,5]));
  remote(file,op([1,-3,1,'!',5]));
  assert.equal(file.content,'te! last');
  undo(file);
  assert.equal(file.content,'first! last');
  undo(file,true);
  assert.equal(file.content,'te! last');
  remote(file,op([-2,6]));
  undo(file);
  assert.equal(file.content,'first! last');
});

test('input methods commit one undo group, typing is grouped and histories stay with their files', () => {
  const file = {content:'😀a'}, other = {content:'x'};
  beginComposition(file);
  for (const text of ['😀na','😀nia','😀你a']) local(file,inputOperation(file.content,text),'insertCompositionText');
  assert.equal(historyEdit(file),null);
  finishComposition(file);
  local(other,op([1,'b']),'insertText');
  local(other,op([2,'c']),'insertText');
  remote(file,op([3,'好',1]));
  undo(file); assert.equal(file.content,'😀好a');
  undo(other); assert.equal(other.content,'x');
  undo(file,true); assert.equal(file.content,'😀你好a');
  resetHistory(file);
  assert.equal(historyEdit(file),null);
  undo(other,true); assert.equal(other.content,'xbc');
  undo(other); local(other,op([1,'d']));
  assert.equal(historyEdit(other,true),null);
});

const tick = () => new Promise(resolve => setTimeout(resolve,5));
async function until(check) {
  const end = Date.now() + 3000;
  while (!check()) { assert.ok(Date.now() < end,'collaboration timed out'); await tick(); }
}
function open(t, file, api) {
  const old = globalThis.EventSource;
  let stream;
  globalThis.EventSource = class extends EventTarget {
    constructor() { super(); stream = this; }
    close() {}
  };
  const session = createCollaboration({base:'/p',api,guest:true,me:{role:'editor'},findFile:() => file,
    onRemote(){}, onState(){}, onMetadata(){}});
  t.after(() => { session.close(); globalThis.EventSource = old; });
  const emit = (type,data) => stream.dispatchEvent(new MessageEvent(type,{data:JSON.stringify(data)}));
  session.watch(file);
  return {session,emit};
}

test('a server-ordered concurrent operation rebases the undo stack before acknowledging the pending local edit', async t => {
  const file = {path:'main.tex',content:'ab',saved:'ab'};
  const posted = Promise.withResolvers(), ack = Promise.withResolvers();
  let version = 0;
  const {session,emit} = open(t,file,async (_url,method,body) => {
    if (method !== 'POST') return {epoch:'e',revision:0,content:'ab'};
    if (!version) {
      posted.resolve(); await ack.promise;
      version = 2;
      return {epoch:'e', revision:2, operations:[
        {revision:1, clientId:'peer', sequence:1, operation:[1,'合',1]},
        {revision:2, clientId:body.clientId, sequence:body.sequence, operation:[2,'甲乙',1]},
      ]};
    }
    return {epoch:'e', revision:++version, operations:[{revision:version,clientId:body.clientId,
      sequence:body.sequence, operation:body.operation}]};
  });
  emit('sync',{});
  await until(() => file.collabReady);
  const insertion = op([1,'甲乙',1]);
  local(file,insertion); session.local(file,insertion);
  const flushed = session.flush(); await posted.promise;
  assert.equal(session.cursorVersion(file),null);
  assert.equal(session.cursorOffset(file,{path:file.path,epoch:'e',revision:0,offset:2}),4);
  ack.resolve(); await flushed;
  assert.equal(file.content,'a合甲乙b');
  session.local(file,undo(file)); await session.flush();
  assert.equal(file.content,'a合b'); assert.equal(file.saved,file.content);
  assert.deepEqual(session.cursorVersion(file),{epoch:'e',revision:3});
  assert.equal(session.cursorOffset(file,{path:file.path,epoch:'e',revision:0,offset:2}),null);
  session.local(file,undo(file,true)); await session.flush();
  assert.equal(file.content,'a合甲乙b');
});

test('a viewer downgrade keeps an in-flight draft and continues reading the authoritative document', async t => {
  const file = {path:'main.tex',content:'ab',saved:'ab'};
  let serverText = 'ab', epoch = 'one', count = 0;
  const posted = Promise.withResolvers(), denied = Promise.withResolvers();
  const {session,emit} = open(t,file,async (_url,method) => {
    if (method !== 'POST') return {epoch,revision:0,content:serverText};
    count++; posted.resolve(); await denied.promise;
    throw Object.assign(new Error('只读'),{status:403,code:'READ_ONLY',me:{role:'viewer'}});
  });
  emit('sync',{}); await until(() => file.collabReady);
  const insertion = op([1,'草稿',1]);
  local(file,insertion); session.local(file,insertion);
  const flushed = session.flush(); await posted.promise;
  serverText = 'a新b'; epoch = 'two'; denied.resolve(); await flushed;
  await until(() => file.content === 'a新b' && file.collabReady);
  assert.equal(file.readOnly,true); assert.equal(file.permissionDraft,'a草稿b');
  assert.equal(historyEdit(file),null); assert.equal(count,1);
  serverText = 'a更新b'; epoch = 'three';
  emit('operation',{path:file.path,epoch,revision:0});
  await until(() => file.content === 'a更新b');
  assert.equal(file.permissionDraft,'a草稿b');
  emit('access',{me:{role:'editor'}}); assert.equal(file.readOnly,false);
});

test('a new server epoch clears an old author undo even when the snapshot has identical text', async t => {
  const file = {path:'main.tex',content:'ab',saved:'ab'};
  let epoch = 'one', text = file.content, revision = 0;
  const {session,emit} = open(t,file,async (_url,method,body) => {
    if (method !== 'POST') return {epoch,revision,content:text};
    text = op(body.operation).apply(text);
    return {epoch, revision:++revision, operations:[{revision, clientId:body.clientId, sequence:body.sequence, operation:body.operation}]};
  });
  emit('sync',{}); await until(() => file.collabReady);
  const insertion = op([2,'甲']);
  local(file,insertion); session.local(file,insertion); await session.flush();
  epoch = 'two'; revision = 0; emit('sync',{});
  await until(() => session.cursorVersion(file)?.epoch === epoch);
  assert.equal(file.content,'ab甲'); assert.equal(historyEdit(file),null);
});
