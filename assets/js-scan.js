// A small JavaScript tokenizer: enough to tell code from strings, comments, templates and
// regular expressions, so that a rewrite never touches text that only looks like code.
//
// Returns tokens { type, start, end, text }. Types: word (identifiers and keywords), number,
// string, template (the literal parts), regex, comment, punct. Whitespace is not reported.

const WORD_START = /[\p{ID_Start}$_\\#]/u;
const WORD = /[\p{ID_Continue}$\\\u200c\u200d]/u;
const PUNCT = ['>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??=',
  '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=',
  '&=', '|=', '^=', '<<', '>>', '**'];
// After these words a slash starts a regular expression, not a division.
const BEFORE_REGEX = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw',
  'new', 'else', 'do', 'instanceof', 'yield', 'await']);
const PAREN_BEFORE_REGEX = new Set(['if', 'while', 'for', 'with']);

export function scanJs(code) {
  const tokens = [];
  const braces = []; // true where the brace opened a ${ } in a template
  const parens = []; // the token before each open parenthesis
  let lastSignificant = null;
  let closedParenAfter = null;
  let i = 0;

  const push = (type, end) => {
    const token = { type, start: i, end, text: code.slice(i, end) };
    tokens.push(token);
    if (type !== 'comment') lastSignificant = token;
    i = end;
  };
  const lineEnd = (from) => {
    const m = /[\n\r\u2028\u2029]/g;
    m.lastIndex = from;
    return m.exec(code)?.index ?? code.length;
  };
  const regexAllowed = () => {
    const t = lastSignificant;
    if (!t) return true;
    if (t.type === 'word') return BEFORE_REGEX.has(t.text);
    if (t.type !== 'punct') return t.type === 'template' && t.text.endsWith('${');
    if (t.text === ')') return PAREN_BEFORE_REGEX.has(closedParenAfter?.text);
    return t.text !== ']' && t.text !== '++' && t.text !== '--';
  };
  // From just after ` or }, to just after the closing ` or the next ${.
  const templateEnd = (from) => {
    let j = from;
    while (j < code.length) {
      if (code[j] === '\\') j += 2;
      else if (code[j] === '`') return { end: j + 1, open: false };
      else if (code.startsWith('${', j)) return { end: j + 2, open: true };
      else j++;
    }
    return { end: code.length, open: false };
  };
  const template = () => {
    const { end, open } = templateEnd(i + 1);
    push('template', end);
    if (open) braces.push(true);
  };

  while (i < code.length) {
    const c = String.fromCodePoint(code.codePointAt(i));
    if (/[\s\ufeff]/.test(c)) { i++; continue; }
    if (code.startsWith('//', i) || code.startsWith('<!--', i)) { push('comment', lineEnd(i)); continue; }
    if (code.startsWith('-->', i) && /(^|[\n\r])\s*(\/\*.*\*\/\s*)?$/.test(code.slice(code.lastIndexOf('\n', i - 1) + 1, i))) {
      push('comment', lineEnd(i));
      continue;
    }
    if (code.startsWith('/*', i)) {
      const end = code.indexOf('*/', i + 2);
      push('comment', end < 0 ? code.length : end + 2);
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < code.length && code[j] !== c && !/[\n\r]/.test(code[j])) j += code[j] === '\\' ? 2 : 1;
      push('string', Math.min(j + 1, code.length));
      continue;
    }
    if (c === '`') { template(); continue; }
    if (c === '}' && braces.pop()) { template(); continue; }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(code[i + 1] ?? ''))) {
      const m = /0[xob][\da-f_]+n?|(\d[\d_]*)?\.?\d*[\d_]*(e[+-]?\d+)?n?/iy;
      m.lastIndex = i;
      push('number', i + m.exec(code)[0].length);
      continue;
    }
    if (WORD_START.test(c)) {
      let j = i + c.length;
      while (j < code.length) {
        const next = String.fromCodePoint(code.codePointAt(j));
        if (!WORD.test(next)) break;
        j += next.length;
      }
      push('word', j);
      continue;
    }
    if (c === '/' && regexAllowed()) {
      let j = i + 1;
      let inClass = false;
      while (j < code.length && !/[\n\r]/.test(code[j]) && (inClass || code[j] !== '/')) {
        if (code[j] === '\\') j++;
        else if (code[j] === '[') inClass = true;
        else if (code[j] === ']') inClass = false;
        j++;
      }
      j++;
      while (/[a-z]/i.test(code[j] ?? '')) j++;
      push('regex', Math.min(j, code.length));
      continue;
    }
    if (c === '(') parens.push(lastSignificant);
    if (c === ')') closedParenAfter = parens.pop();
    if (c === '{') braces.push(false);
    const optionalChain = code.startsWith('?.', i) && /[0-9]/.test(code[i + 2] ?? '');
    const p = (!optionalChain && PUNCT.find((x) => code.startsWith(x, i))) || c;
    push('punct', i + p.length);
  }
  return tokens;
}

export const significant = (tokens) => tokens.filter((t) => t.type !== 'comment');
