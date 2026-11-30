import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { compileProject, usesEcBitmapFonts } from '../compiler.mjs';

test('warns only for embedded EC/TC bitmaps in the pdfLaTeX font footer', () => {
  const summary = '\nOutput written on main.pdf (1 page, 14000 bytes).';
  const windows = '<C:\\TeX\\fon\r\nts/pk/ljfour/jknappen/ec/dpi600\\ecrm1\r\n095.pk>';
  const texLive = '</var/tex/fonts/pk/ljfour/jknappen/ec/tcrm1095.600pk>';
  const outline = '</tex/fonts/type1/public/cm-super/sfrm1095.pfb>';
  assert.equal(usesEcBitmapFonts('pdflatex', windows + ' ' + outline + summary), true);
  assert.equal(usesEcBitmapFonts('pdflatex', texLive + summary), true);
  assert.equal(usesEcBitmapFonts('xelatex', windows + summary), false);
  assert.equal(usesEcBitmapFonts('pdflatex', windows + '\nChecking font files.\n' + outline + summary), false);
  assert.equal(usesEcBitmapFonts('pdflatex', '</var/tex/fonts/pk/ljfour/public/cm/cmr10.600pk>' + summary), false);
  assert.equal(usesEcBitmapFonts('pdflatex', windows), false);
});

async function manuscript(t, files, engine = 'auto', main = 'main.tex') {
  const root = await mkdtemp(path.join(tmpdir(), 'moye-engines-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const sourceDir = path.join(root, 'source');
  for (const [filename, text] of Object.entries(files)) {
    const file = path.join(sourceDir, filename);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
  }
  return compileProject({ sourceDir, outputDir: path.join(root, 'output'), main, engine });
}

const bibtexPaper = String.raw`\documentclass{article}
\begin{document}
See \cite{known}.
\bibliographystyle{plain}
\bibliography{refs}
\end{document}`;
const bib = '@book{known,author={Jane Lin},title={Reference Result},publisher={Press},year={2020}}';

test('automatic pdfLaTeX rebuilds a stale bibliography and ignores imported driver state', async t => {
  const result = await manuscript(t, {
    'main.tex': bibtexPaper, 'refs.bib': bib,
    'main.bcf': 'obsolete control data', 'main.bbl': String.raw`\UnusableLegacyBibliographyCommand`,
  });
  assert.equal(result.ok, true, result.log);
  assert.equal(result.engine, 'pdflatex');
  assert.equal(result.bibliography, 'bibtex');
  assert.equal(result.bibliographyEntries, 1);
  assert.ok(result.warnings.some(warning => warning.includes('重新生成')));
  assert.ok(!result.warnings.some(warning => warning.includes('未解析')), result.log);
});

test('submission with only a BBL preserves its compiled references', async t => {
  const result = await manuscript(t, { 'main.tex': bibtexPaper, 'main.bbl': String.raw`\begin{thebibliography}{1}
\bibitem{known} Jane Lin. \emph{Reference Result}. Press, 2020.
\end{thebibliography}` });
  assert.equal(result.ok, true, result.log);
  assert.equal(result.bibliography, 'provided');
  assert.equal(result.bibliographyEntries, 1);
  assert.ok(result.warnings.some(warning => warning.includes('沿用导入')));
});

test('nested LuaLaTeX manuscript uses Biber with a project-root bibliography', { timeout: 145_000 }, async t => {
  const main = 'paper/manuscript.tex';
  const result = await manuscript(t, { 'refs.bib': bib, [main]: String.raw`% !TeX program = lualatex
\documentclass{article}
\usepackage[backend=biber]{biblatex}
\addbibresource{refs.bib}
\begin{document}
See \cite{known}. \printbibliography
\end{document}` }, 'auto', main);
  assert.equal(result.ok, true, result.log);
  assert.equal(result.engine, 'lualatex');
  assert.equal(result.bibliography, 'biber');
  assert.equal(result.bibliographyEntries, 1);
  assert.ok(!result.warnings.some(warning => warning.includes('未解析')), result.log);
});

test('explicit selection overrides a magic comment and reports custom build rules', async t => {
  const result = await manuscript(t, {
    'main.tex': '% !TeX program = pdflatex\n' + String.raw`\documentclass{article}\begin{document}Text.\end{document}`,
    'latexmkrc': '# project customization',
  }, 'xelatex');
  assert.equal(result.ok, true, result.log);
  assert.equal(result.engine, 'xelatex');
  assert.ok(result.warnings.some(warning => warning.includes('latexmkrc')));
});

test('reports a missing style as the primary build error with its source location', async t => {
  const main = 'paper/manuscript.tex';
  const result = await manuscript(t, {
    [main]: String.raw`\documentclass{article}
\usepackage{qm-test-missing-style}
\begin{document}Text.\end{document}`,
  }, 'pdflatex', main);

  assert.equal(result.ok, false);
  const [first] = result.errors;
  assert.equal(first.file, main);
  assert.ok([2, 3].includes(first.line), result.log);
  assert.match(first.message, /缺少 LaTeX 依赖文件 qm-test-missing-style\.sty/);
  assert.match(first.message, /安装包含该文件的宏包/);
  if (result.engineVersion?.includes('MiKTeX')) assert.match(first.message, /MiKTeX Console/);
  assert.match(result.log, /LaTeX Error:\s*File .*qm-test-missing-style\.sty/);
});
