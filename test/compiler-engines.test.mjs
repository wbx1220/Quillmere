import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { compileProject, missingEngineDependency, usesEcBitmapFonts } from '../compiler.mjs';
import { additionalMissingStyles, dependencyInstallHint, literalDependencies, resolveDependencies } from '../tex-dependencies.mjs';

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
  assert.deepEqual(result.dependencies.unknown, ['qm-test-missing-style.sty']);
  assert.deepEqual(result.dependencies.packages, []);
  if (result.engineVersion?.includes('MiKTeX')) assert.match(first.message, /MiKTeX Console/);
  assert.match(result.log, /LaTeX Error:\s*File .*qm-test-missing-style\.sty/);
});

test('journal and conference files resolve only to verified providers for the active distribution', () => {
  const files = ['IEEEtran.cls', 'IEEEtran.bst', 'acmart.cls', 'llncs.cls', 'elsarticle.cls',
    'algorithmic.sty', 'algpseudocode.sty', 'tabularx.sty', 'bm.sty', 'makecell.sty'];
  const common = ['ieeetran', 'acmart', 'llncs', 'elsarticle', 'algorithms', 'algorithmicx'];
  assert.deepEqual(resolveDependencies(files, 'texlive').packages, [...common, 'tools', 'makecell']);
  assert.deepEqual(resolveDependencies(files, 'miktex').packages, [...common, 'latex-tools', 'makecell']);
  assert.deepEqual(resolveDependencies(files, null).unknown, files);
  const local = ['icml2026.sty', 'sections/makecell.sty', 'publisher-private.cls', 'missing.bib'];
  assert.deepEqual(resolveDependencies(local, 'texlive').unknown, local);
  assert.deepEqual(resolveDependencies(local, 'miktex').packages, []);
});

test('a missing TeX font metric resolves to the supplying package, ordinary font warnings do not', () => {
  const output = './example_paper.tex:138: Font OT1/pcr/m/n/10=pcrr7t at 10.0pt not loadable: Metric (TFM) file not found.';
  assert.equal(missingEngineDependency(output), 'pcrr7t.tfm');
  for (const distribution of ['texlive', 'miktex']) {
    assert.deepEqual(resolveDependencies(['pcrr7t.tfm'], distribution).packages, ['courier']);
  }
  assert.equal(missingEngineDependency('LaTeX Font Warning: Some font shapes were not available.'), undefined);
});

test('missing BibTeX style is diagnosed independently of the manuscript bibliography', async t => {
  const main = bibtexPaper.replace('{plain}', '{qm-test-unpublished}');
  const result = await manuscript(t, {'main.tex':main, 'refs.bib':bib});
  assert.equal(result.ok, false);
  assert.deepEqual(result.dependencies?.unknown, ['qm-test-unpublished.bst'], result.log);
  assert.deepEqual(result.dependencies.packages, []);
  assert.match(result.errors[0].message, /qm-test-unpublished\.bst/);
});

test('diagnoses sibling dependencies in a project class without listing local, optional or unrelated files', async t => {
  const result = await manuscript(t, {
    'paper/main.tex': '\\documentclass{qm-class-fixture}\n\\begin{document}Text.\\end{document}',
    'qm-class-fixture.cls': '\\ProvidesClass{qm-class-fixture}\n\\LoadClass{article}\n' +
      '\\RequirePackage{qm-fixture-first,qm-fixture-second,amsmath,qm-fixture-local}\n' +
      '% \\RequirePackage{qm-fixture-comment}\n' +
      '\\iffalse\\RequirePackage{qm-fixture-inactive}\\fi\n' +
      '\\IfFileExists{qm-fixture-optional.sty}{\\RequirePackage{qm-fixture-optional}}{}\n',
    'qm-fixture-local.sty': '\\ProvidesPackage{qm-fixture-local}\n\\RequirePackage{qm-fixture-nested}',
    'other.tex': '\\documentclass{article}\\usepackage{qm-fixture-unrelated}',
  }, 'pdflatex', 'paper/main.tex');
  assert.equal(result.ok, false, result.log);
  assert.match(result.errors[0].message, /缺少 LaTeX 依赖文件 qm-fixture-first.sty/);
  assert.match(result.errors[0].message, /qm-fixture-second\.sty/);
  assert.match(result.errors[0].message, /qm-fixture-nested\.sty/);
  assert.doesNotMatch(result.errors[0].message, /qm-fixture-(?:local|inactive|comment|optional|unrelated)|amsmath/);
});

test('only recommends an installation command for a verified provider and distribution', () => {
  assert.match(dependencyInstallHint(['makecell.sty'], 'texlive'), /tlmgr install makecell/);
  assert.match(dependencyInstallHint(['makecell.sty'], 'miktex'), /miktex packages install makecell/);
  assert.doesNotMatch(dependencyInstallHint(['custom.sty'], 'texlive'), /tlmgr install/);
  const files = ['stfloats.sty', 'array.sty', 'dcolumn.sty', 'makecell.sty', 'custom.sty'];
  const tl = dependencyInstallHint(files, 'texlive');
  assert.match(tl, /tlmgr install sttools tools makecell。/);
  assert.match(tl, /tlmgr search --global --file "\/custom\\\.sty\$"/);
  const mik = dependencyInstallHint(files, 'miktex');
  assert.match(mik, /miktex packages install sttools latex-tools makecell。/);
  assert.match(mik, /查询 custom\.sty/);
  assert.doesNotMatch(dependencyInstallHint(['makecell.sty'], null), /tlmgr install|miktex packages install/);
});

test('parses literal preamble imports but ignores example files, macro bodies and font fallbacks', () => {
  const source = [
    '\\newif\\ifshow\\ifshow\\RequirePackage{qm-unused}\\fi',
    '\\newcommand{\\example}{\\usepackage{qm-unused}}',
    '\\begin{filecontents*}{example.tex}', '\\usepackage{qm-unused}', '\\end{filecontents*}',
    '\\RequirePackage[%', 'margin={1cm,2cm}', ']{geometry}',
    '\\file_if_exist:nTF { a.sty } {\\RequirePackage{a}} {\\RequirePackage{b}}',
    '\\RequirePackage{booktabs,makecell}\\input{setup/nested}',
    '\\begin{document}\\verb|\\usepackage{qm-unused}|',
  ].join('\n');
  assert.deepEqual(literalDependencies(source), ['geometry.sty', 'booktabs.sty', 'makecell.sty', 'setup/nested.tex']);
});

test('an absent matching locator leaves only the dependency reported by TeX', async t => {
  const workDir = await mkdtemp(path.join(tmpdir(), 'quillmere-locator-'));
  t.after(() => rm(workDir, {recursive:true, force:true}));
  await writeFile(path.join(workDir, 'main.tex'), '\\usepackage{first,second}');
  const extra = await additionalMissingStyles({executable:path.join(workDir, 'bin', 'xelatex'),
    engine:'xelatex', workDir, projectRoot:workDir, main:'main.tex', environment:process.env,
    deadline:Date.now() + 1500}, 'first.sty', 'main.tex');
  assert.deepEqual(extra, []);
});
