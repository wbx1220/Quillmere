import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import TextOperation from 'ot/lib/text-operation.js';
import { ReviewStore } from '../review.mjs';
import { Collaboration } from '../collaboration.mjs';

globalThis.ot = {TextOperation};
const {reviewEdits} = await import('../public/review.js');
const project = 'paper', name = 'main.tex';
const reviewer = {id:'r', name:'审阅甲', role:'reviewer'};
const owner = {id:'o', name:'主笔', role:'owner'};
const viewer = {id:'v', name:'读者', role:'viewer'};

async function setup(t, content) {
  const dir = await mkdtemp(path.join(tmpdir(),'moye-review-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const source = path.join(dir,'main.tex');
  await writeFile(source,content);
  const state = {source};
  function restart() {
    state.collab = new Collaboration({
      read:() => readFile(source,'utf8'),
      write: async (id, file, after, before, parts) => {
        await state.store.prepare(id,file,before,after,parts);
        if (state.failWrite) throw Error('simulated write failure');
        await writeFile(source,after);
      },
    });
    state.store = new ReviewStore({collaboration:state.collab, directory:() => dir,
      async writeJson(file,data) {
        const tmp = file + '.new'; await writeFile(tmp,JSON.stringify(data)); await rename(tmp,file);
      }});
  }
  restart();
  state.restart = restart;
  state.doc = () => state.collab.get(project,name);
  state.list = () => state.store.list(project,name);
  state.mutate = (member,body) => state.store.mutate(project,member,{path:name,...body});
  state.change = async operation => state.collab.submit(project,name,{
    ...await state.doc(), clientId:randomUUID(), sequence:1, operation,
  },owner.id);
  state.proposal = async operation => {
    const {content,epoch,revision} = await state.doc();
    return {action:'suggest',requestId:randomUUID(),epoch,revision,
      edits:reviewEdits(content,TextOperation.fromJSON(operation))};
  };
  return state;
}

test('separate review changes are attributed, retried once, and decided individually', async t => {
  const app = await setup(t,'甲乙\r\n😀稿');
  const draft = await app.proposal([1,'编',-1,4,'新',1]);
  const {items} = await app.mutate(reviewer,draft);
  assert.deepEqual(items.map(({removed,inserted}) => [removed,inserted]),[['乙','编'],['','新']]);
  assert.deepEqual(items[0].author,{id:'r',name:'审阅甲'});
  assert.deepEqual((await app.mutate(reviewer,draft)).items,items);
  assert.equal((await app.doc()).content,'甲乙\r\n😀稿');
  await assert.rejects(app.mutate(viewer,draft), {status:403});
  await assert.rejects(app.mutate(reviewer,{action:'accept',id:items[0].id}), {status:403});
  const accept = {action:'accept',id:items[0].id}, reject = {action:'reject',id:items[1].id};
  await app.change(['前',7]);
  await app.mutate(owner,accept); await app.mutate(owner,accept);
  await app.mutate(owner,reject); await app.mutate(owner,reject);
  assert.equal((await app.doc()).content,'前甲编\r\n😀稿');
  assert.deepEqual((await app.list()).items,[]);
  await assert.rejects(app.mutate(owner,{action:'accept',id:items[1].id}), {status:409});
});

test('stale drafts rebase across disjoint edits and conflicting target text cannot be accepted',async t => {
  const app = await setup(t,'甲文章乙');
  const draft = await app.proposal([1,'稿',-2,1]);
  await app.change(['序',4]);
  const {items:[item]} = await app.mutate(reviewer,draft);
  assert.equal(item.start,2);
  await app.change([3,'补',2]);
  assert.equal((await app.list()).items[0].conflict,true);
  await assert.rejects(app.mutate(owner,{action:'accept',id:item.id}), {status:409});
  assert.equal((await app.doc()).content,'序甲文补章乙');
  await assert.rejects(app.mutate(reviewer,{...draft,requestId:randomUUID()}),{status:409});
  await app.mutate(owner,{action:'reject',id:item.id});
});

test('prepared decisions survive failed source writes, worker restarts, and out-of-band replacements',async t => {
  const app = await setup(t,'abc');
  const {items:[item]} = await app.mutate(reviewer,await app.proposal([1,'x',2]));
  const accept = {action:'accept',id:item.id};
  app.failWrite = true;
  await assert.rejects(app.mutate(owner,accept), /write failure/);
  assert.equal((await app.list()).items[0].status,'pending');
  assert.equal((await app.doc()).content,'abc');
  app.failWrite = false; app.restart();
  await app.mutate(owner,accept);
  app.restart();
  await app.mutate(owner,accept);
  assert.equal((await app.doc()).content,'axbc');
  const {items:[second]} = await app.mutate(reviewer,await app.proposal([2,-1,1]));
  await writeFile(app.source,'zzbc'); app.restart();
  assert.equal((await app.list()).items[0].conflict,true);
  await assert.rejects(app.mutate(owner,{action:'accept',id:second.id}),{status:409});
  assert.equal((await app.doc()).content,'zzbc');
});
