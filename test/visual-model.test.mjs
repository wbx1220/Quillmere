import test from 'node:test';
import assert from 'node:assert/strict';
import {bibitemKeys, bibliographyKeys, escapeVisualText, labelKeys, parseVisualSource} from '../public/visual-model.js';

function inspect(source) {
  const tokens = parseVisualSource(source);
  let cursor = 0;
  for (const node of tokens) {
    assert.equal(node.start,cursor);
    assert.ok(node.start <= node.from && node.from <= node.to && node.to <= node.end);
    assert.ok(node.end > node.start);
    cursor = node.end;
  }
  assert.equal(cursor,source.length);
  return tokens.map(node => ({...node,payload:source.slice(node.from,node.to),original:source.slice(node.start,node.end)}));
}

test('document and child file retain all source spans, Unicode, CRLF and spacing around inline objects', () => {
  const source = [
    '% a fake \\begin{document}', '\\documentclass{article}',
    '\\newcommand{\\demo}{\\begin{document}}', '\\begin{document}',
    '\\begin{abstract}', 'A 😀 and 山 with $ a+b $ and \\citep[see {p.~2}][4]{first,second}.',
    '\\end{abstract}', '\\input{章节/结果}', '\\end{document}', 'tail % stored', ''
  ].join('\r\n');
  const nodes = inspect(source);
  assert.equal(nodes[0].boundary,'preamble');
  assert.equal(nodes[0].original.split('\r\n').length,4);
  assert.equal(nodes.at(-1).original,'\\end{document}\r\ntail % stored\r\n');
  assert.equal(nodes.find(n => n.kind === 'math').payload,'a+b');
  assert.deepEqual(nodes.filter(n => n.kind === 'text').map(n => n.payload), ['A 😀 and 山 with ', ' and ', '.']);
  const cite = nodes.find(n => n.kind === 'citation');
  assert.equal(cite.payload,'first,second');
  const changed = source.slice(0,cite.from) + 'third' + source.slice(cite.to);
  assert.equal(changed,source.replace('{first,second}','{third}'));
  assert.ok(nodes.filter(n => n.kind === 'break').every(n => n.original === '\r\n'));
  assert.equal(inspect('\\section*[Short]{正文} \\textbf{Bold} \\emph{话} \\eqref{eq:a}').map(n => n.kind).join(','),
    'heading,text,bold,text,italic,text,reference');
});

test('math edit targets retain delimiters, alignment count, labels, comments and whitespace', () => {
  const source = [
    '\\begin{alignat*}{2}', '  % Retain original indent',
    '  \\label{eq:a}', '  a &= \\begin{aligned}b + c\\end{aligned}',
    '  \\tag*{A}\\label{eq:b} % tail', '\\end{alignat*}', '\\(x\\) and \\[y\\] and $$z$$ and $p\\$q$'
  ].join('\r\n');
  const math = inspect(source).filter(n => n.kind === 'math');
  assert.deepEqual(math.map(n => [n.display,n.payload]), [
    [true,'a &= \\begin{aligned}b + c\\end{aligned}'],[false,'x'],[true,'y'],[true,'z'],[false,'p\\$q']
  ]);
  const eq = math[0];
  assert.equal(source.slice(0,eq.from) + 'a &= d' + source.slice(eq.to),source.replace(eq.payload,'a &= d'));
  assert.deepEqual(labelKeys(source), ['eq:a','eq:b']);
});

test('opaque constructs do not expose their contents or create false document boundaries', () => {
  const source = [
    '\\newcommand\\fake[1]{\\begin{document}\\label{macro}}',
    '\\begin{mystery}', '  {\\end{mystery}}',
    '  \\begin{inner}not editable\\end{inner}', '\\end{mystery}',
    '\\begin{verbatim}', '\\begin{document} % \\label{verbatim}', '\\end{verbatim}',
    '\\verb|$x$ % \\label{fake}|',
    '\\lstinline[language=TeX]|\\begin{document}\\label{lst}|',
    '\\mintinline{tex}!\\begin{document}\\label{mint}!',
    '\\iffalse\\section{Invisible}\\label{off}\\fi',
    '% \\label{comment}', '\\section[Short]{Nested \\textbf{heading}}',
    '\\section{Final} end \\label{real}', '\\endinput', '\\label{ignored}'
  ].join('\n');
  const nodes = inspect(source);
  assert.equal(nodes.some(n => n.boundary),false);
  assert.deepEqual(nodes.filter(n => n.kind === 'heading').map(n => n.payload),['Final']);
  assert.deepEqual(labelKeys(source),['real']);
  assert.ok(nodes.some(n => n.kind === 'raw' && n.original.startsWith('\\begin{mystery}') && n.original.endsWith('\\end{mystery}')));
  assert.equal(inspect('\\newcommand{\\foo}{unfinished').at(-1).kind,'raw');
  assert.equal(inspect('\\begin{equation}x=1').at(-1).kind,'raw');
  assert.equal(inspect('\\documentclass{article}\r\nsome preamble').length,1);
});

test('comments between command and argument keep their spelling without confusing document detection', () => {
  const source = '\\documentclass{article}\r\n\\begin % open\r\n{document}\r\n\\section% keep\r\n {正文}\r\n\\begin{equation}q\\label{e:q}\\end{equation}\r\n\\end{document}\r\n\\label{unused}';
  const nodes = inspect(source);
  assert.equal(nodes[0].boundary,'preamble');
  const section = nodes.find(n => n.kind === 'heading');
  assert.equal(section.payload,'正文');
  assert.ok(section.original.includes('% keep\r\n'));
  assert.deepEqual(labelKeys(source),['e:q']);
});

test('BibTeX candidates omit definitions, comments, nested entry-like text and duplicate keys', () => {
  const bib = [
    '% @article{ignored,}', '@string{journal="J"}', '@comment{ @book{inside, year=2000} }',
    '@preamble{"@article{string,}"}', '@article{smith:2024, title={Nested {x} @article{not-a-key,a=1}}}',
    '@book(中文键, title="Title (Part 1)", year=2020)', '@book{smith:2024, title={Duplicate}}'
  ].join('\r\n');
  assert.deepEqual(bibliographyKeys(bib),['smith:2024','中文键']);
  assert.deepEqual(bibitemKeys('% \\bibitem{ignored}\n\\begin{thebibliography}{9}\n\\bibitem[Smith]{smith:2024} Text\n\\end{thebibliography}'),['smith:2024']);
});

test('typesetting-sensitive literal characters round trip to protected visual glyphs', () => {
  const plain = '100% & #1 = $5_ {x} \\ ~ ^';
  const encoded = escapeVisualText(plain);
  assert.equal(encoded,'100\\% \\& \\#1 = \\$5\\_ \\{x\\} \\textbackslash{} \\textasciitilde{} \\textasciicircum{}');
  assert.equal(inspect(encoded).map(n => n.literal ?? n.payload).join(''),plain);
});

test('maketitle refers back to simple declarations, excluding inactive and opaque content', () => {
  const source = [
    '\\documentclass{article}', '% \\title{fake}', '\\title[Short]{一个题目}',
    '\\newcommand{\\override}{\\title{fake}}', '\\ifdraft \\title{Draft}\\fi',
    '\\author{旧名}', '\\author{Complex \\thanks{skip}}', '\\date{}',
    '\\begin{document}', '\\maketitle', '\\begin{abstract}正文\\end{abstract}', '\\end{document}'
  ].join('\r\n');
  const nodes = inspect(source), title = nodes.find(node => node.command === 'maketitle');
  assert.deepEqual(Object.keys(title.fields).sort(),['date','title']);
  const field = title.fields.title;
  assert.equal(source.slice(field.from,field.to),'一个题目');
  assert.equal(source.slice(0,field.from) + '改题' + source.slice(field.to),source.replace('一个题目','改题'));
  assert.equal(title.fields.date.from,title.fields.date.to);
  assert.deepEqual(nodes.filter(n => n.environment === 'abstract').map(n => n.opening),[true,false]);
});
