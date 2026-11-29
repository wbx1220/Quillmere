import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { unzipSync } from 'fflate';
import { createSourceArchive } from '../archive.mjs';
import { compileProject } from '../compiler.mjs';

test('a chapter error preserves the previous PDF and the latest source remains exportable', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'moye-publishing-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sourceDir = path.join(root, 'source');
  const outputDir = path.join(root, 'output');
  const chapter = 'sections/result.tex';
  await mkdir(path.join(sourceDir, 'sections'), { recursive: true });
  await writeFile(path.join(sourceDir, 'main.tex'), String.raw`\documentclass{article}
\begin{document}
\input{sections/result}
\end{document}
`);
  await writeFile(path.join(sourceDir, chapter), 'First result.\n');
  const options = { sourceDir, outputDir, main: 'main.tex' };
  const first = await compileProject(options);
  assert.equal(first.ok, true, first.log);
  const pdfFile = path.join(outputDir, 'document.pdf');
  const lastGood = await readFile(pdfFile);
  assert.equal(lastGood.subarray(0, 5).toString(), '%PDF-');

  const revision = 'First result.\n\\MoyeUndefinedCommand\n';
  await writeFile(path.join(sourceDir, chapter), revision);
  const next = await compileProject(options);
  assert.equal(next.ok, false);
  assert.ok(next.errors.some(error => error.file === chapter && error.line === 2), next.log);
  assert.deepEqual(await readFile(pdfFile), lastGood);

  const archive = unzipSync(await createSourceArchive(sourceDir));
  assert.deepEqual(Object.keys(archive).sort(), ['main.tex', chapter]);
  assert.equal(Buffer.from(archive[chapter]).toString('utf8'), revision);
});

test('a nested main resolves local and archive-root sources and reports project-relative errors', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'moye-nested-main-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sourceDir = path.join(root, 'source');
  const main = 'paper/manuscript.tex';
  const chapter = 'paper/sections/part.tex';
  await mkdir(path.join(sourceDir, 'paper/sections'), { recursive: true });
  await writeFile(path.join(sourceDir, main), String.raw`\documentclass{article}
\begin{document}
\input{sections/part}
\input{common-material}
\end{document}`);
  await writeFile(path.join(sourceDir, chapter), 'Chapter text.\n');
  await writeFile(path.join(sourceDir, 'common-material.tex'), 'Shared text.\n');
  const options = { sourceDir, main, outputDir: path.join(root, 'output') };
  const built = await compileProject(options);
  assert.ok(built.ok, built.log);
  await writeFile(path.join(sourceDir, chapter), 'Chapter text.\n\\MoyeBrokenCommand\n');
  const failed = await compileProject(options);
  assert.ok(failed.errors.some(error => error.file === chapter && error.line === 2), failed.log);
});
