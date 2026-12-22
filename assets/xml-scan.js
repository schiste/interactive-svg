// Finds where things are in XML source, so that a file can be edited in place instead of being
// reserialised. It assumes well-formed input: check with DOMParser first.
//
// Returns tokens { type, start, end }, type being pi, comment, cdata, doctype, open or close.
// Open and close tokens also carry `name`; open ones `selfClosing` and `attrs`, a list of
// { name, start, end, valueStart, valueEnd } (values are raw, entities not decoded).

const SPACE = /\s/;

export function scanXml(text) {
  const tokens = [];
  let i = 0;
  const until = (mark, from) => {
    const at = text.indexOf(mark, from);
    return at < 0 ? text.length : at + mark.length;
  };
  while (i < text.length) {
    const start = text.indexOf('<', i);
    if (start < 0) break;
    if (text.startsWith('<!--', start)) {
      i = until('-->', start + 4);
      tokens.push({ type: 'comment', start, end: i });
    } else if (text.startsWith('<![CDATA[', start)) {
      i = until(']]>', start + 9);
      tokens.push({ type: 'cdata', start, end: i });
    } else if (text.startsWith('<?', start)) {
      i = until('?>', start + 2);
      tokens.push({ type: 'pi', start, end: i, name: /^[^\s?]*/.exec(text.slice(start + 2, start + 200))[0] });
    } else if (text.startsWith('<!', start)) {
      i = doctypeEnd(text, start);
      tokens.push({ type: 'doctype', start, end: i });
    } else if (text[start + 1] === '/') {
      i = until('>', start);
      tokens.push({ type: 'close', start, end: i, name: text.slice(start + 2, i - 1).trim() });
    } else {
      const token = openTag(text, start);
      i = token.end;
      tokens.push(token);
    }
  }
  return tokens;
}

function doctypeEnd(text, start) {
  let i = start + 2;
  let inSubset = false;
  const skip = (mark, from) => { // to the end of what must not be read as markup
    const at = text.indexOf(mark, from);
    i = at < 0 ? text.length : at + mark.length - 1;
  };
  while (i < text.length) {
    const c = text[i];
    if (c === '"' || c === "'") skip(c, i + 1);
    else if (text.startsWith('<!--', i)) skip('-->', i + 4);
    else if (text.startsWith('<?', i)) skip('?>', i + 2);
    else if (c === '[') inSubset = true;
    else if (c === ']') inSubset = false;
    else if (c === '>' && !inSubset) return i + 1;
    i++;
  }
  return text.length;
}

function openTag(text, start) {
  let i = start + 1;
  while (!SPACE.test(text[i]) && text[i] !== '>' && text[i] !== '/') i++;
  const token = { type: 'open', start, end: 0, name: text.slice(start + 1, i), attrs: [], selfClosing: false };
  for (;;) {
    while (SPACE.test(text[i])) i++;
    if (i >= text.length) break;
    if (text[i] === '>') { i++; break; }
    if (text[i] === '/') { token.selfClosing = true; i++; continue; }
    const attr = { start: i };
    while (text[i] !== '=' && !SPACE.test(text[i])) i++;
    attr.name = text.slice(attr.start, i);
    while (text[i] !== '"' && text[i] !== "'") i++;
    attr.valueStart = i + 1;
    attr.valueEnd = text.indexOf(text[i], i + 1);
    i = attr.end = attr.valueEnd + 1;
    token.attrs.push(attr);
  }
  token.end = i;
  return token;
}
