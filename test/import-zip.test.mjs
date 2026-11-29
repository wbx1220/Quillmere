import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { extractProjectZip, isProjectPathComponent } from '../import-zip.mjs';

const article = strToU8('\\documentclass{article}\n\\begin{document}Paper\\end{document}\n');
const archive = entries => Buffer.from(zipSync(entries));

async function target(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'moye-import-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const destination = path.join(root, 'source');
  await mkdir(destination);
  return destination;
}

test('preserves the wrapper, nested UTF-8 names, binary resources, hidden files and empty folders', async t => {
  const destination = await target(t);
  const image = Uint8Array.of(137, 80, 78, 71, 0, 13, 255);
  const bytes = archive({
    '论文/sections/研究.tex': strToU8('% \\documentclass{memoir}\n第一章'),
    '论文/figures/结果.png': image,
    '论文/empty/': new Uint8Array(),
    '论文/.gitignore': strToU8('*.aux'),
    '论文/manuscript.tex': article,
  });
  const result = await extractProjectZip(bytes, destination);
  assert.deepEqual(result, { main: '论文/manuscript.tex', candidates: ['论文/manuscript.tex', '论文/sections/研究.tex'] });
  assert.deepEqual(await readFile(path.join(destination, '论文/figures/结果.png')), Buffer.from(image));
  assert.equal(await readFile(path.join(destination, '论文/.gitignore'), 'utf8'), '*.aux');
  assert.deepEqual(await readdir(path.join(destination, '论文/empty')), []);
});

test('prefers a root main.tex and offers other TeX files to the selector', async t => {
  const destination = await target(t);
  const result = await extractProjectZip(archive({ 'paper.tex': article, 'main.tex': strToU8('\\input{paper}') }), destination);
  assert.deepEqual(result, { main: 'main.tex', candidates: ['main.tex', 'paper.tex'] });
});

test('rejects invalid path components, links, duplicate and conflicting entries', async t => {
  const destination = await target(t);
  for (const name of ['', '.', '..', 'a/b', 'a\\b', 'd:', 'a\0b', 'con .tex', 'AUX', 'foo.', '文稿 ', 'exampl~1.tex']) {
    assert.equal(isProjectPathComponent(name), false, name);
  }
  for (const entries of [
    { 'dir/../note.tex': article },
    { '/note.tex': article },
    { 'main.tex': article, 'FIG/a.png': new Uint8Array(), 'fig/b.png': new Uint8Array() },
    { 'main.tex': article, 'main.tex/part.tex': article },
    { 'main.tex': article, 'link': [strToU8('main.tex'), { os: 3, attrs: 0o120777 * 65536 }] },
  ]) {
    await assert.rejects(extractProjectZip(archive(entries), destination), { status: 400 });
  }
  // A ZIP central directory can repeat a name, unlike a JavaScript property map.
  const duplicate = archive({ 'main.tex': article, 'same.tex': article });
  const marker = Buffer.from('same.tex');
  for (let pos = duplicate.indexOf(marker); pos !== -1; pos = duplicate.indexOf(marker, pos + marker.length)) {
    duplicate.write('main.tex', pos);
  }
  await assert.rejects(extractProjectZip(duplicate, destination), { status: 400 });
  assert.deepEqual(await readdir(destination), []);
});

test('bad checksums, inflated size claims and missing TeX documents leave the target untouched', async t => {
  const destination = await target(t);
  const crcMismatch = archive({ 'main.tex': [article, { level: 0 }] });
  const offset = crcMismatch.indexOf(Buffer.from(article));
  assert.ok(offset > 0);
  crcMismatch[offset] ^= 1;
  await assert.rejects(extractProjectZip(crcMismatch, destination), { status: 400 });

  const excessive = archive({ 'main.tex': [article, { level: 6 }] });
  const central = excessive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  excessive.writeUInt32LE(65 * 1024 * 1024, central + 24);
  await assert.rejects(extractProjectZip(excessive, destination), { status: 413 });
  await assert.rejects(extractProjectZip(archive({ 'notes.txt': article }), destination), { status: 422 });
  assert.deepEqual(await readdir(destination), []);
});
