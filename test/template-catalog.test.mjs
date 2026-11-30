import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTemplateCatalog } from '../template-catalog.mjs';

const registry = 'https://raw.githubusercontent.com/wbx1220/Quillmere/main/templates.json';
const downloadUrl = 'https://example.com/author-template.tex';
const main = '模板/文章.tex';
const body = Buffer.from('\ufeff\\documentclass{article}\r\n\\begin{document}\r\nA template.\r\n\\end{document}\r\n');

function item(fields = {}) {
  return {id:'test-template', title:'Example Template', aliases:['exam'], publisher:'Example',
    kind:'journal', version:'v1', sourceUrl:'https://example.com/authors', downloadUrl, format:'tex',
    main, engine:'pdflatex', ...fields};
}

async function setup(t, {fetcher, entry = item(), updatedAt = '2026-10-01', cache} = {}) {
  const root = await mkdtemp(path.join(tmpdir(),'quillmere-catalog-test-'));
  t.after(() => rm(root,{recursive:true,force:true,maxRetries:3}));
  const bundledFile = path.join(root,'templates.json'), cacheFile = path.join(root,'template-index.json');
  await writeFile(bundledFile, JSON.stringify({updatedAt,templates:[entry]}));
  if (cache) await writeFile(cacheFile, JSON.stringify(cache));
  const cached = [];
  const catalog = createTemplateCatalog({bundledFile, cacheFile, fetcher,
    async cacheCatalog(value) { cached.push(value); }});
  return {catalog,cached};
}

test('offline catalogue stays available and keeps the most recent validated index on refresh', async t => {
  const cache = {updatedAt:'2026-11-01', templates:[item({version:'v2'})]};
  let reply;
  const fetcher = async url => {
    assert.equal(url.href, registry);
    if (!reply) throw Error('offline');
    return Response.json(reply);
  };
  const {catalog,cached} = await setup(t,{fetcher,cache});
  const offline = await catalog.list();
  assert.equal(offline.templates[0].version,'v2');
  assert.equal(offline.templates[0].main,undefined);
  assert.equal((await catalog.list({refreshNow:true})).refreshError !== undefined,true);
  reply = {updatedAt:'2026-10-03', templates:[item()]};
  assert.equal((await catalog.list({refreshNow:true})).updatedAt,'2026-11-01');
  reply = {updatedAt:'2026-11-10', templates:[item({version:'v3'})]};
  const refreshed = await catalog.list({refreshNow:true});
  assert.equal(refreshed.updatedAt,'2026-11-10');
  assert.equal(refreshed.templates[0].version,'v3');
  assert.equal(cached.length,1);
});

test('only the selected template is fetched and the original bytes are preserved after verification', async t => {
  const path = 'https://assets.example.com/author-template.tex';
  const sha256 = createHash('sha256').update(body).digest('hex');
  const visited = [];
  const fetcher = async (url, options) => {
    visited.push(url.href);
    assert.equal(options.redirect,'manual');
    return url.href === downloadUrl ? Response.redirect(path,302) : new Response(body);
  };
  const {catalog} = await setup(t,{fetcher, entry:item({sha256,redirectHosts:['assets.example.com']})});
  await assert.rejects(catalog.download('no-such-template'),{status:404});
  assert.deepEqual(visited,[]);
  const result = await catalog.download('test-template');
  assert.deepEqual(visited,[downloadUrl,path]);
  assert.deepEqual(result.bytes,body);
  assert.equal(result.main,main);
  assert.equal(result.engine,'pdflatex');
  assert.equal(result.template.sha256,sha256);
});

test('malformed content, an oversized response, an invalid sum and unlisted redirects are rejected', async t => {
  const fetcher = async () => reply();
  let reply = () => Response.redirect('https://other.example.com/unexpected',302);
  const {catalog} = await setup(t,{fetcher});
  await assert.rejects(catalog.download('test-template'),{status:502, message:/未核验/});
  reply = () => new Response('<html>download</html>',{headers:{'content-type':'text/html'}});
  await assert.rejects(catalog.download('test-template'),{status:502});
  reply = () => new Response('no TeX document');
  await assert.rejects(catalog.download('test-template'),{status:422});
  reply = () => new Response(new Uint8Array(4 * 1024 * 1024 + 1));
  await assert.rejects(catalog.download('test-template'),{status:413});
  const pinned = await setup(t,{entry:item({sha256:'0'.repeat(64)}),fetcher:async () => new Response(body)});
  await assert.rejects(pinned.catalog.download('test-template'),{status:502,message:/已变更/});
});
