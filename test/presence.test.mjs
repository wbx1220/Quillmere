import assert from 'node:assert/strict';
import test from 'node:test';
import {roster, updateCursor, advanceCursors} from '../presence.mjs';

const file = 'chapters/第一章.tex';
function session(id, clientId, role = 'editor') {
  return {member:{id,name:id,role,token:'private link'}, clientId};
}

test('roster includes authorized public identities and removes closed sessions', () => {
  const author = session('周', 'first', 'owner'), reader = session('张', 'second', 'viewer');
  const room = new Set([author, reader]);
  const members = roster(room);
  assert.equal(members.count, 2);
  assert.deepEqual(members.peers[1], {clientId:'second',member:{id:'张',name:'张',role:'viewer'},cursor:null});
  room.delete(reader);
  assert.deepEqual(roster(room).peers.map(peer => peer.member.name), ['周']);
});

test('a reader can move their own cursor across revisions and cannot impersonate another member', async () => {
  const reader = session('张', 'second', 'viewer'), author = session('周', 'first');
  const room = new Set([author, reader]);
  const epoch = 'a', get = async (_, options) => options.epoch ?
    {operations:[{revision:1,operation:['注',4]}], epoch, revision:1} :
    {epoch, revision:1, content:'注😀甲乙'};
  const cursor = {path:file, epoch, revision:0, offset:2};
  await updateCursor(room, '张', {clientId:'second',cursor}, get);
  assert.deepEqual(reader.cursor, {...cursor,revision:1,offset:3});
  await assert.rejects(updateCursor(room, '张', {clientId:'first',cursor}, get), {status:409});
  assert.equal(author.cursor, undefined);
  await assert.rejects(updateCursor(room, '张', {clientId:'second',cursor:{...cursor,offset:5}},get),{status:400});
  await assert.rejects(updateCursor(room, '张', {clientId:'second',cursor:{...cursor,epoch:'old'}},get),{status:409});
  await updateCursor(room, '张', {clientId:'second',cursor:null}, get);
  assert.equal(reader.cursor, null);
});

test('an accepted edit carries same-file carets forward and clears positions from a replaced file', () => {
  const peers = [session('周','a'),session('吴','b'),session('林','c'),session('张','d')];
  const make = (path, epoch, offset) => ({path,epoch,revision:5,offset});
  const [outside, inside, other, replaced] = peers;
  outside.cursor = make(file,'abc',4); inside.cursor = make(file,'abc',2);
  other.cursor = make('notes.tex','other',3); replaced.cursor = make(file,'old',3);
  assert.ok(advanceCursors(peers,file,{epoch:'abc',revision:6,operation:[1,'X',-2,2]}));
  assert.deepEqual(outside.cursor,{...make(file,'abc',3),revision:6});
  assert.deepEqual(inside.cursor,{...make(file,'abc',2),revision:6});
  assert.deepEqual(other.cursor,make('notes.tex','other',3));
  assert.equal(replaced.cursor,null);
});
