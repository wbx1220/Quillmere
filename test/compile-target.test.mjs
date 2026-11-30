import assert from 'node:assert/strict';
import test from 'node:test';
import {compileTarget} from '../public/compile-target.js';

function manuscript() {
  const sources = {
    'main.tex': String.raw`\documentclass{article}
\input{chapters/shared}`,
    'submission/supplement.tex': String.raw`\documentclass{article}
\input{chapters/part}`,
    'submission/chapters/part.tex': String.raw`\input{chapters/part}
\include{chapters/detail}
\input{chapters/shared}`,
    'submission/chapters/detail.tex': 'Appendix observations.',
    'chapters/shared.tex': 'A shared chapter.',
    'unreferenced.tex': 'Notes only.',
  };
  const files = new Map(Object.entries(sources).map(([path, content]) => [path, {path, content}]));
  const target = path => compileTarget(files.get(path), 'main.tex', files);
  return {files, target};
}

test('follows standalone files and nested chapter inputs in the entry working directory', () => {
  const {target} = manuscript();
  assert.equal(target('submission/supplement.tex').path, 'submission/supplement.tex');
  assert.equal(target('submission/chapters/detail.tex').path, 'submission/supplement.tex');
  assert.equal(target('chapters/shared.tex').path, 'main.tex');
  assert.equal(target('unreferenced.tex').path, 'main.tex');
});

test('honors an explicit relative root and reacts to edits of either chapter or parent', () => {
  const {files, target} = manuscript();
  const path = 'submission/chapters/detail.tex', chapter = files.get(path);
  chapter.content = '% !TeX root = "../../main.tex"\r\nObservations.';
  assert.equal(target(path).path, 'main.tex');
  chapter.content = '% !TeX root = ../../../outside.tex\nObservations.';
  assert.equal(target(path).path, null);
  assert.match(target(path).error, /root/);
  chapter.content = 'Observations.';
  assert.equal(target(path).path, 'submission/supplement.tex');
  files.get('submission/chapters/part.tex').content = '% \\include{chapters/detail}';
  assert.equal(target(path).path, 'main.tex');
});

test('TeX commands printed as examples or in comments do not make a chapter standalone', () => {
  const {files, target} = manuscript();
  const path = 'submission/chapters/detail.tex';
  files.get(path).content = String.raw`% \begin{document}
\begin{verbatim}
% !TeX root = missing.tex
\documentclass{book}
\end{verbatim}
\verb|\begin{document}| appeared in 50\% of observations.`;
  assert.equal(target(path).path, 'submission/supplement.tex');
});
