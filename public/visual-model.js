// Offsets always refer to the supplied source, including CRLF and UTF-16 pairs.
// A token owns [start,end); only [from,to) is offered to a visual input.
const headings = new Map(Object.entries({part:1, chapter:1, section:2, subsection:3, subsubsection:4, paragraph:5, subparagraph:6}));
const titleCommands = new Set(['title','author','date']);
const simpleText = value => !/[\\{}$%#&_^~\r\n]/.test(value);
const citations = new Set('cite Cite citep Citep citet Citet citealt citealp citeauthor citeyear citeyearpar parencite Parencite textcite Textcite autocite Autocite footcite supercite'.split(' '));
const references = new Set('ref eqref pageref autoref cref Cref nameref vref Vref'.split(' '));
const mathEnvs = new Set('math displaymath equation equation* align align* alignat alignat* gather gather* multline multline* flalign flalign* eqnarray eqnarray*'.split(' '));
const textEnvs = new Map(Object.entries({abstract:'摘要', quote:'引文', quotation:'引文', center:'居中', flushleft:'左对齐', flushright:'右对齐', itemize:'无序列表', enumerate:'有序列表', description:'描述列表'}));
const verbatimEnvs = new Set('verbatim verbatim* Verbatim BVerbatim LVerbatim lstlisting minted comment filecontents filecontents* luacode luacode*'.split(' '));
const definitions = new Set('def edef xdef gdef newcommand renewcommand providecommand DeclareRobustCommand newenvironment renewenvironment NewDocumentCommand RenewDocumentCommand ProvideDocumentCommand DeclareDocumentCommand NewDocumentEnvironment RenewDocumentEnvironment newif'.split(' '));
const primitiveConditions = new Set('if ifcase ifcat ifdim ifeof iffalse ifhbox ifhmode ifinner ifmmode ifnum ifodd iftrue ifvbox ifvmode ifvoid ifx ifdefined ifcsname ifincsname iffontchar'.split(' '));
const literals = new Map(Object.entries({'%':'%', '$':'$', '#':'#', '&':'&', '_':'_', '{':'{', '}':'}', textbackslash:'\\', textasciitilde:'~', textasciicircum:'^'}));
const escapeText = new Map([...literals].map(([name, char]) => [char, '\\' + name + (name.length > 1 ? '{}' : '')]));
export function escapeVisualText(text) {
  return text.replace(/[#$%&_{}\\~^]/g, char => escapeText.get(char));
}

const commandPattern = /\\([A-Za-z@]+|[\s\S]|$)/y;
function commandAt(text, pos) {
  commandPattern.lastIndex = pos;
  const found = commandPattern.exec(text);
  return {name:found[1], end:commandPattern.lastIndex};
}
function lineEnd(text, pos) {
  while (pos < text.length && text[pos] !== '\r' && text[pos] !== '\n') pos++;
  return pos;
}
function nextNonSpace(text, pos) {
  while (pos < text.length && /[ \t\r\n]/.test(text[pos])) pos++;
  return pos;
}
function argumentStart(text, pos) {
  let next = nextNonSpace(text,pos);
  while (text[next] === '%') next = nextNonSpace(text,lineEnd(text,next));
  return next;
}
function verbEnd(text, pos) {
  if (text[pos] === '*') pos++;
  if (pos >= text.length || /[\r\n]/.test(text[pos])) return pos;
  const delimiter = text[pos++];
  while (pos < text.length && text[pos] !== delimiter && !/[\r\n]/.test(text[pos])) pos++;
  return text[pos] === delimiter ? pos + 1 : pos;
}
function groupAt(text, start) {
  const brace = text[start] === '{';
  if (!brace && text[start] !== '[') return null;
  let depth = 1, braces = 0, p = start + 1;
  while (p < text.length) {
    const char = text[p++];
    if (char === '\\') {
      const cmd = commandAt(text,p - 1);
      p = cmd.name === 'verb' ? verbEnd(text,cmd.end) : cmd.end;
    } else if (char === '%') p = lineEnd(text,p);
    else if (brace) {
      if (char === '{') depth++;
      if (char === '}' && --depth === 0) break;
    } else if (char === '{') braces++;
    else if (char === '}' && braces) braces--;
    else if (!braces && char === '[') depth++;
    else if (!braces && char === ']' && --depth === 0) break;
  }
  return {start,end:p,complete:depth === 0};
}
const inlineVerbatim = new Set(['verb','Verb','lstinline','mintinline']);
function inlineVerbatimEnd(text, cmd) {
  let pos = cmd.end;
  if (cmd.name === 'verb') return verbEnd(text,pos);
  if (text[pos] === '*') pos++;
  if (text[pos] === '[') pos = groupAt(text,pos).end;
  if (cmd.name === 'mintinline') {
    const language = groupAt(text,argumentStart(text,pos));
    if (!language || !language.complete) return lineEnd(text,pos);
    pos = nextNonSpace(text,language.end);
  }
  return text[pos] === '{' ? groupAt(text,pos).end : verbEnd(text,pos);
}
function argumentsAt(text, pos, firstRequiredOnly = false) {
  if (text[pos] === '*') pos++;
  let required;
  for (;;) {
    const next = argumentStart(text,pos);
    const group = groupAt(text,next);
    if (!group) break;
    pos = group.end;
    if (text[next] === '{' && !required) required = group;
    if (!group.complete || (firstRequiredOnly && required)) break;
  }
  return {end:pos, required};
}
function envAt(text, pos) {
  const start = argumentStart(text,pos);
  if (text[start] !== '{') return null;
  const match = /^\{([A-Za-z@][A-Za-z0-9@*_-]*)\}/.exec(text.slice(start,start + 130));
  return match && {name:match[1],end:start + match[0].length};
}
function verbatimEnd(text, env) {
  const marker = '\\end{' + env.name + '}';
  let at = env.end;
  while ((at = text.indexOf(marker,at)) !== -1) {
    let line = at;
    while (line > env.end && /[ \t]/.test(text[line - 1])) line--;
    if (line === env.end || /[\r\n]/.test(text[line - 1])) return {start:at,end:at + marker.length};
    at += marker.length;
  }
  return null;
}
function endOfEnv(text, env) {
  if (verbatimEnvs.has(env.name)) return verbatimEnd(text,env);
  const stack = [env.name];
  for (let pos = env.end; pos < text.length;) {
    const start = pos, char = text[pos++];
    if (char === '%') { pos = lineEnd(text,pos); continue; }
    if (char === '{') { pos = groupAt(text,start).end; continue; }
    if (char !== '\\') continue;
    const cmd = commandAt(text,start);
    pos = cmd.end;
    if (inlineVerbatim.has(cmd.name)) { pos = inlineVerbatimEnd(text,cmd); continue; }
    if (cmd.name !== 'begin' && cmd.name !== 'end') continue;
    const tag = envAt(text,pos);
    if (!tag) continue;
    pos = tag.end;
    if (cmd.name === 'begin') {
      if (verbatimEnvs.has(tag.name)) pos = verbatimEnd(text,tag)?.end ?? text.length;
      else stack.push(tag.name);
    } else {
      if (stack.pop() !== tag.name) return null;
      if (!stack.length) return {start,end:pos};
    }
  }
  return null;
}
function endOfMath(text, pos, close) {
  while (pos < text.length) {
    if (text.startsWith(close,pos)) return pos;
    const char = text[pos++];
    if (char === '%') pos = lineEnd(text,pos);
    if (char === '\\') {
      const cmd = commandAt(text,pos - 1);
      if (cmd.name === 'end' && envAt(text,cmd.end)?.name === 'document') return -1;
      pos = cmd.end;
    }
  }
  return -1;
}
function definitionEnd(text, cmd) {
  let pos = nextNonSpace(text,cmd.end);
  if (text[pos] === '*') pos = nextNonSpace(text,pos + 1);
  if (text[pos] === '\\') pos = commandAt(text,pos).end;
  if (['def','gdef','edef','xdef'].includes(cmd.name)) {
    while (pos < text.length) {
      if (text[pos] === '{') return groupAt(text,pos).end;
      if (text[pos] === '%') pos = lineEnd(text,pos);
      else if (text[pos] === '\\') pos = commandAt(text,pos).end;
      else pos++;
    }
  }
  return argumentsAt(text,pos).end;
}
function isConditional(text, cmd) {
  if (primitiveConditions.has(cmd.name)) return true;
  // User-defined \newif switches usually take no brace argument. High-level
  // predicates such as \ifthenelse take their branches in balanced groups.
  return cmd.name.startsWith('if') && text[nextNonSpace(text,cmd.end)] !== '{';
}
function conditionalEnd(text, pos) {
  let level = 1;
  while (pos < text.length) {
    const char = text[pos++];
    if (char === '%') { pos = lineEnd(text,pos); continue; }
    if (char !== '\\') continue;
    const cmd = commandAt(text,pos - 1);
    pos = cmd.end;
    if (inlineVerbatim.has(cmd.name)) pos = inlineVerbatimEnd(text,cmd);
    else if (isConditional(text,cmd)) level++;
    else if (cmd.name === 'fi' && --level === 0) return pos;
  }
  return pos;
}

function raw(start, end, label, display = false, other = {}) {
  return {kind:'raw',start,end,from:start,to:end,label,display,...other};
}
// Keep equation indentation, labels and numbering directives at the boundaries
// outside the editable expression. Interior align-row directives remain visible.
function mathToken(text, start, end, from, to, display, environment) {
  let first = to, last = to;
  for (let pos = from; pos < to;) {
    const at = pos, char = text[pos++];
    if (/[ \t\r\n]/.test(char)) continue;
    if (char === '%') { pos = lineEnd(text,pos); continue; }
    if (char === '\\') {
      const cmd = commandAt(text,at);
      pos = cmd.end;
      if (cmd.name === 'notag' || cmd.name === 'nonumber') continue;
      if (cmd.name === 'label' || cmd.name === 'tag') {
        const key = argumentsAt(text,pos,true).required;
        if (key?.complete && key.end <= to) { pos = key.end; continue; }
      }
    }
    first = Math.min(first,at);
    last = pos;
  }
  return {kind:'math',start,end,from:first,to:last,display,environment};
}
const structured = new Set([...headings.keys(),'textbf','textit','emph', ...citations, ...references]);
function commandToken(text, start) {
  const cmd = commandAt(text,start), {name,end} = cmd;
  if (inlineVerbatim.has(name)) return raw(start,inlineVerbatimEnd(text,cmd),'逐字文本');
  if (definitions.has(name)) return raw(start,definitionEnd(text,cmd),'宏定义',true);
  if (isConditional(text,cmd)) {
    return raw(start,conditionalEnd(text,end),'条件排版',true);
  }
  if (name === '(' || name === '[') {
    const stop = endOfMath(text,end,name === '(' ? '\\)' : '\\]');
    return stop < 0 ? raw(start,text.length,'未闭合公式',true) : mathToken(text,start,stop + 2,end,stop,name === '[');
  }
  if (name === 'begin' || name === 'end') {
    const tag = envAt(text,end);
    if (tag) {
      if (tag.name === 'document') return raw(start,tag.end,name === 'begin' ? '导言区' : '文档结尾',true,{boundary:name === 'begin' ? 'preamble' : 'end'});
      const display = textEnvs.get(tag.name);
      if (display) return raw(start,tag.end,name === 'begin' ? display : display + '结束',true,
        {environment:tag.name,opening:name === 'begin'});
      if (name === 'begin') {
        const close = endOfEnv(text,tag);
        if (close && mathEnvs.has(tag.name)) {
          let from = tag.end;
          if (tag.name.startsWith('alignat')) {
            const columns = groupAt(text,nextNonSpace(text,from));
            if (!columns?.complete) return raw(start,close.end,tag.name,true);
            from = columns.end;
          }
          return mathToken(text,start,close.end,from,close.start,tag.name !== 'math',tag.name);
        }
        return raw(start,close?.end ?? text.length,tag.name,true);
      }
      return raw(start,tag.end,tag.name,true);
    }
  }
  if (literals.has(name)) {
    const literal = literals.get(name);
    return raw(start,end + (name.length > 1 && text.startsWith('{}',end) ? 2 : 0),literal,false,{literal});
  }
  const args = argumentsAt(text,end,structured.has(name) || titleCommands.has(name));
  if (titleCommands.has(name)) {
    const field = args.required;
    const node = raw(start,args.end,'\\' + name,true,{command:name});
    if (field?.complete && simpleText(text.slice(field.start + 1,field.end - 1))) {
      node.field = {kind:'text',start:field.start + 1,end:field.end - 1,from:field.start + 1,to:field.end - 1};
    }
    return node;
  }
  if (structured.has(name) && args.required?.complete) {
    const from = args.required.start + 1, to = args.required.end - 1, value = text.slice(from,to);
    const base = {start,end:args.end,from,to,command:name};
    if (citations.has(name) || references.has(name)) {
      if (!/[\\{}%#]/.test(value)) return {...base,kind:citations.has(name) ? 'citation' : 'reference'};
    } else if (simpleText(value)) {
      if (headings.has(name)) return {...base,kind:'heading',level:headings.get(name)};
      return {...base,kind:name === 'textbf' ? 'bold' : 'italic'};
    }
  }
  const structural = ['documentclass','usepackage','maketitle','tableofcontents','input','include','subfile','bibliography','printbibliography','item','endinput'].includes(name) || headings.has(name);
  const include = ['input','include','subfile'].includes(name) && args.required?.complete;
  const label = include ? text.slice(start,args.end) : '\\' + name;
  return raw(start,name === 'endinput' ? text.length : args.end,label,structural,{command:name});
}

export function parseVisualSource(text) {
  const tokens = [];
  const fields = {};
  let sawClass = false, sawDocument = false;
  for (let pos = 0; pos < text.length;) {
    const start = pos, char = text[pos];
    let token;
    if (char === '\\') {
      token = commandToken(text,start);
      if (titleCommands.has(token.command)) {
        if (token.field) fields[token.command] = token.field;
        else delete fields[token.command];
      }
      if (token.command === 'maketitle') token.fields = {...fields};
      if (token.command === 'documentclass') sawClass = true;
      if (token.boundary === 'preamble') {
        sawDocument = true;
        tokens.length = 0;
        token.start = token.from = 0;
      }
      if (token.boundary === 'end') token.end = token.to = text.length;
    } else if (char === '\r' || char === '\n') {
      const end = char === '\r' && text[pos + 1] === '\n' ? pos + 2 : pos + 1;
      token = {kind:'break',start,end,from:start,to:end};
    } else if (char === '%') {
      token = raw(start,lineEnd(text,pos),'注释');
    } else if (char === '$') {
      const delimiter = text[pos + 1] === '$' ? '$$' : '$', from = pos + delimiter.length;
      const stop = endOfMath(text,from,delimiter);
      token = stop < 0 ? raw(start,text.length,'未闭合公式',true) : mathToken(text,start,stop + delimiter.length,from,stop,delimiter.length === 2);
    } else if (char === '{') {
      token = raw(start,groupAt(text,pos).end,'LaTeX 分组');
    } else if (/[}&#_^~]/.test(char)) {
      token = raw(start,pos + 1,char,false,char === '~' ? {literal:'\u00a0'} : {});
    } else {
      while (pos < text.length && !/[\\\r\n%$\{\}&#_^~]/.test(text[pos])) pos++;
      token = {kind:'text',start,end:pos,from:start,to:pos};
    }
    tokens.push(token);
    pos = token.end;
  }
  if (sawClass && !sawDocument) return [raw(0,text.length,'导言区',true,{boundary:'preamble'})];
  return tokens;
}

// Work with commands that TeX reads, skipping printed examples, definitions and comments.
function walkCommands(text, visit) {
  for (let pos = 0; pos < text.length;) {
    const char = text[pos++];
    if (char === '%') { pos = lineEnd(text,pos); continue; }
    if (char !== '\\') continue;
    const cmd = commandAt(text,pos - 1);
    pos = cmd.end;
    if (inlineVerbatim.has(cmd.name)) pos = inlineVerbatimEnd(text,cmd);
    else if (cmd.name === 'detokenize') pos = argumentsAt(text,pos,true).end;
    else if (definitions.has(cmd.name)) pos = definitionEnd(text,cmd);
    else if (cmd.name === 'iffalse') pos = conditionalEnd(text,pos);
    else if (cmd.name === 'endinput') break;
    else if (cmd.name === 'end' && envAt(text,pos)?.name === 'document') break;
    else if (cmd.name === 'begin') {
      const tag = envAt(text,pos);
      if (tag && verbatimEnvs.has(tag.name)) pos = verbatimEnd(text,tag)?.end ?? text.length;
      else visit(cmd, tag);
    } else pos = visit(cmd) ?? pos;
  }
}

export function compileStructure(text) {
  const inputs = [];
  let standalone = false;
  walkCommands(text, (cmd, tag) => {
    if (cmd.name === 'documentclass' || cmd.name === 'documentstyle' || tag?.name === 'document') standalone = true;
    if (cmd.name !== 'include' && cmd.name !== 'input') return;
    const arg = argumentsAt(text,cmd.end,true).required;
    if (!arg?.complete) return;
    const name = text.slice(arg.start + 1,arg.end - 1).trim();
    if (name && !/[\\{}#%]/.test(name)) inputs.push(name);
    return arg.end;
  });
  return {standalone, inputs};
}

function texKeys(text, command) {
  const keys = new Set();
  walkCommands(text, cmd => {
    if (cmd.name !== command) return;
    const arg = argumentsAt(text,cmd.end,true).required;
    if (!arg?.complete) return;
    const value = text.slice(arg.start + 1,arg.end - 1);
    if (value && !/[\\{}%,\s]/.test(value)) keys.add(value);
    return arg.end;
  });
  return [...keys];
}

export const labelKeys = text => texKeys(text,'label');
export const bibitemKeys = text => texKeys(text,'bibitem');

export function bibliographyKeys(text) {
  const keys = new Set(), header = /@([a-z]+)\s*([{(])/iy;
  for (let pos = 0; pos < text.length;) {
    const char = text[pos++];
    if (char === '%') { pos = lineEnd(text,pos); continue; }
    if (char !== '@') continue;
    header.lastIndex = pos - 1;
    const match = header.exec(text);
    if (!match) continue;
    const entry = match[1].toLowerCase(), braces = match[2] === '{';
    pos = header.lastIndex;
    if (!['string','preamble','comment'].includes(entry)) {
      const start = nextNonSpace(text,pos);
      let end = start;
      while (end < text.length && !/[\s,{}()]/.test(text[end])) end++;
      if (end > start && text[nextNonSpace(text,end)] === ',') keys.add(text.slice(start,end));
    }
    let depth = braces ? 1 : 0, quoted = false;
    while (pos < text.length) {
      const current = text[pos++];
      if (current === '\\') { pos++; continue; }
      if (current === '{') depth++;
      if (current === '}') {
        depth--;
        if (braces && !depth) break;
      }
      if (!braces && !depth) {
        if (current === '"') quoted = !quoted;
        if (!quoted && current === ')') break;
      }
    }
  }
  return [...keys];
}
