import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, stat, utimes, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { compileProject } from '../compiler.mjs';
import { publishSyncTeX, querySyncTeX } from '../synctex.mjs';

test('publishing after a clock rollback skips abandoned maps even if this build has no map', async t => {
  const outputDir = await mkdtemp(path.join(tmpdir(), 'moye-sync-generation-'));
  t.after(() => rm(outputDir, {recursive:true, force:true}));
  const pdf = path.join(outputDir, 'document.pdf'), stagedPdf = path.join(outputDir, '.new.pdf');
  await writeFile(pdf, 'old');
  await writeFile(stagedPdf, 'new');
  const oldTime = new Date('2025-05-02T12:00:00Z'), rolledBack = new Date('2025-05-01T12:00:00Z');
  await utimes(pdf, oldTime, oldTime);
  await utimes(stagedPdf, rolledBack, rolledBack);
  const orphan = oldTime.getTime() + 2000;
  await mkdir(path.join(outputDir, 'synctex-' + orphan));
  const metadata = path.join(outputDir, 'synctex-' + orphan, 'inputs.json');
  await writeFile(metadata,'[]');
  const warnings = [];
  await publishSyncTeX({outputDir, stagedPdf, workDir:outputDir, job:'missing', warn:m => warnings.push(m)});
  const version = (await stat(pdf)).mtimeMs;
  assert.ok(version > orphan);
  assert.equal(await readFile(pdf,'utf8'),'new');
  assert.equal(await readFile(metadata,'utf8'),'[]');
  assert.equal(warnings.length,1);
  await assert.rejects(querySyncTeX({outputDir,sourceDir:outputDir,
    params:new URLSearchParams({v:String(version),path:'main.tex',line:1})}), {status:409});
});

for (const engine of ['pdflatex', 'xelatex', 'lualatex']) {
  test(engine + ' maps a nested UTF-8 chapter on page two in both directions', async t => {
    const root = await mkdtemp(path.join(tmpdir(), 'moye-sync-test-'));
    t.after(() => rm(root, {recursive:true, force:true, maxRetries:3}));
    const sourceDir = path.join(root,'source'), outputDir = path.join(root,'output');
    const main = 'article/paper.tex', chapter = 'article/chapters/结果 v2.tex';
    const chapterFile = path.join(sourceDir,chapter);
    await mkdir(path.dirname(chapterFile), {recursive:true});
    await writeFile(path.join(sourceDir,main), String.raw`\documentclass{article}
\begin{document}
First page text.
\newpage
\input{chapters/结果 v2}
\end{document}
`);
    const text = '% chapter\nUnique result on page two.\n';
    await writeFile(chapterFile,text);
    const compile = () => compileProject({sourceDir, outputDir, main, engine});
    const result = await compile();
    assert.ok(result.ok,result.log);
    assert.ok(!result.warnings.some(w => w.includes('SyncTeX')),result.log);
    const v = String((await stat(path.join(outputDir,'document.pdf'))).mtimeMs);
    const query = (fields, version = v) => querySyncTeX({sourceDir,outputDir,params:new URLSearchParams({v:version,...fields})});
    const forward = await query({path:chapter,line:2});
    assert.equal(forward.page,2);
    assert.ok(forward.height > 0 && forward.width > 0);
    const backward = {page:2,x:forward.x + Math.min(forward.width*.5,20),y:forward.y + forward.height*.6};
    assert.deepEqual(await query(backward), {version:v,path:chapter,line:2});
    assert.equal((await query({path:main,line:3})).page,1);
    await assert.rejects(query({path:'outside.tex',line:1}), {status:404});
    if (engine === 'pdflatex') {
      await writeFile(chapterFile, text + '\\InvalidCommand\n');
      assert.equal((await compile()).ok,false);
      assert.equal(String((await stat(path.join(outputDir,'document.pdf'))).mtimeMs),v);
      await assert.rejects(query({path:chapter,line:2}), {status:409});
      await assert.rejects(query(backward), {status:409});
      // Unchanged source still corresponds to the last successful PDF.
      assert.equal((await query({path:main,line:3})).page,1);
      await writeFile(chapterFile, text + 'Next revision.');
      assert.ok((await compile()).ok);
      await assert.rejects(query({path:main,line:3}), {status:409});
    }
  });
}
