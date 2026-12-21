// Rewrites author code for its new home: the code used to run in an SVG document and will run
// in an HTML document with the drawing inline. Works on tokens, never on strings or comments.

import { scanJs, significant } from './js-scan.js';

const ROOT_NAMES = new Set(['documentElement', 'rootElement']);
const isDot = (t) => t?.text === '.' || t?.text === '?.';
const isWord = (t, text) => t?.type === 'word' && (text === undefined || t.text === text);

export function usesWord(code, ...words) {
  return significant(scanJs(code)).some((t) => t.type === 'word' && words.includes(t.text));
}

// Variables holding the document: `var doc = evt.target.ownerDocument`, `svgDocument = document`.
// Shared by all pieces of code of a file, since a script's globals are visible to the others.
export function documentNames(pieces) {
  const names = new Set();
  const lists = pieces.map((code) => significant(scanJs(code)));
  for (let size = -1; size !== names.size;) {
    size = names.size;
    for (const t of lists) {
      for (let i = 1; i < t.length - 1; i++) {
        if (t[i].text !== '=' || !isWord(t[i - 1]) || isDot(t[i - 2])) continue;
        const end = chainEnd(t, i + 1);
        // Only when the chain is the whole value, not the start of `document.title` or a call.
        const after = t[end + 1]?.text;
        if (end > i && isDocument(t, end, names) && !['(', '[', '+', '?'].includes(after)) names.add(t[i - 1].text);
      }
    }
  }
  return names;
}

// Last token of `a.b.c` starting at i, or i - 1 if there is no such chain.
function chainEnd(t, i) {
  if (!isWord(t[i])) return i - 1;
  while (isDot(t[i + 1]) && isWord(t[i + 2])) i += 2;
  return i;
}

const chainStart = (t, i) => {
  while (isDot(t[i - 1]) && isWord(t[i - 2])) i -= 2;
  return i;
};

// Whether the chain ending at token i names the document.
function isDocument(t, i, names) {
  const start = chainStart(t, i);
  if (isDot(t[start - 1])) return isWord(t[i], 'ownerDocument'); // f(x).ownerDocument
  if (isWord(t[i], 'ownerDocument')) return true;
  if (start === i) return isWord(t[i], 'document') || names.has(t[i].text);
  return isWord(t[i], 'document') && i - start === 2 && ['window', 'self', 'globalThis'].includes(t[start].text);
}

// document.documentElement -> isvg.root, through any expression that is clearly the document.
// `bare` also takes a lone `documentElement`, which works in a handler attribute.
// Returns { code, count, unresolved }: `unresolved` lists uses left alone.
export function rewriteRoot(code, { names = new Set(), bare = false } = {}) {
  const t = significant(scanJs(code));
  const edits = [];
  const unresolved = [];
  for (let i = 0; i < t.length; i++) {
    if (t[i].type === 'string' || t[i].type === 'template') {
      if (/documentElement|rootElement/.test(t[i].text)) unresolved.push(t[i].text);
      continue;
    }
    if (!isWord(t[i]) || !ROOT_NAMES.has(t[i].text)) continue;
    if (!isDot(t[i - 1])) {
      if (bare) edits.push({ start: t[i].start, end: t[i].end });
      else if (['{', ','].includes(t[i - 1]?.text)) unresolved.push(t[i].text);
      continue;
    }
    const start = chainStart(t, i);
    const pure = !isDot(t[start - 1]);
    if (pure && isDocument(t, i - 2, names)) edits.push({ start: t[start].start, end: t[i].end });
    else unresolved.push(code.slice(t[start].start, t[i].end));
  }
  let out = '';
  let at = 0;
  for (const e of edits) {
    out += `${code.slice(at, e.start)}isvg.root`;
    at = e.end;
  }
  return { code: out + code.slice(at), count: edits.length, unresolved };
}

// Names declared at the top level by `function name`, to spot scripts that redefine each other's.
export function topLevelFunctions(code) {
  const t = significant(scanJs(code));
  const names = [];
  let depth = 0;
  t.forEach((token, i) => {
    if (token.type === 'template') {
      if (token.text.startsWith('}')) depth--;
      if (token.text.endsWith('${')) depth++;
    } else if (token.type === 'punct') {
      if ('([{'.includes(token.text)) depth++;
      if (')]}'.includes(token.text)) depth--;
    } else if (depth === 0 && isWord(token, 'function') && isWord(t[i + 1]) && !['=', '(', ','].includes(t[i - 1]?.text)) names.push(t[i + 1].text);
  });
  return names;
}

// Identifiers a piece of code takes from its surroundings (approximate: it knows declarations by
// their keyword only, which is enough for the one-liners found in handler attributes).
export function freeNames(code) {
  const t = significant(scanJs(code));
  const declared = new Set();
  const used = new Set();
  t.forEach((token, i) => {
    if (!isWord(token) || isDot(t[i - 1])) return;
    const before = t[i - 1]?.text;
    if (['var', 'let', 'const', 'function', 'class'].includes(before)) declared.add(token.text);
    else if (!(t[i + 1]?.text === ':' && ['{', ','].includes(before))) used.add(token.text);
  });
  return [...used].filter((n) => !declared.has(n));
}

// Things that worked, or half worked, in an SVG document and do not in the player.
// Each rule: [code, message, test(tokens, i)].
const FRAMES = new Set(['parent', 'top', 'opener', 'frameElement']);
const STORAGE = new Set(['localStorage', 'sessionStorage', 'indexedDB', 'cookie']);
const NETWORK = new Set(['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'sendBeacon']);
const TREE = new Set(['firstChild', 'lastChild', 'childNodes', 'children', 'firstElementChild', 'lastElementChild']);
const called = (t, i) => t[i + 1]?.text === '(';
// A global, or a property of the window: not `box.top`, `{ top: 1 }` or `var top`.
const isGlobal = (t, i) => (isDot(t[i - 1])
  ? ['window', 'self', 'globalThis'].includes(t[i - 2]?.text) && !isDot(t[i - 3])
  : t[i + 1]?.text !== ':' && !['var', 'let', 'const', 'function'].includes(t[i - 1]?.text));

const RULES = [
  ['create-element', 'document.createElement() makes HTML elements, which a drawing does not show. Use document.createElementNS("http://www.w3.org/2000/svg", name).',
    (t, i) => isWord(t[i], 'createElement') && isDot(t[i - 1])],
  ['frame-access', 'The code uses parent, top or opener. It runs in a sandboxed frame and cannot reach the page around it.',
    (t, i) => FRAMES.has(t[i].text) && isGlobal(t, i)],
  ['storage', 'The code uses browser storage or cookies. They are not available in the sandbox and raise an error.',
    (t, i) => STORAGE.has(t[i].text) && (t[i].text === 'cookie' ? t[i - 2]?.text === 'document' : isGlobal(t, i))],
  ['network', 'The code loads something from the network. The player blocks every request.',
    (t, i) => (NETWORK.has(t[i].text) && (isGlobal(t, i) || t[i].text === 'sendBeacon')) || (isWord(t[i], 'import') && called(t, i))],
  ['eval', 'The code runs text as code (eval, new Function, or a string passed to a timer). The player blocks that.',
    (t, i) => (isWord(t[i], 'eval') && called(t, i) && isGlobal(t, i)) || (isWord(t[i], 'Function') && called(t, i))
      || (['setTimeout', 'setInterval'].includes(t[i].text) && called(t, i) && t[i + 2]?.type === 'string')],
  ['dialogs', 'alert(), confirm() and prompt() do nothing in the sandbox.',
    (t, i) => ['alert', 'confirm', 'prompt'].includes(t[i].text) && called(t, i) && isGlobal(t, i)],
  ['popups', 'window.open() is blocked in the sandbox.',
    (t, i) => isWord(t[i], 'open') && called(t, i) && isDot(t[i - 1]) && t[i - 2]?.text === 'window'],
  ['location', 'The code reads or changes the address (location or history). In the player that is not the address of the file, and changing it may fail.',
    (t, i) => (isWord(t[i], 'location') && (isGlobal(t, i) || t[i - 2]?.text === 'document')) || (isWord(t[i], 'history') && isGlobal(t, i) && isDot(t[i + 1]))],
  ['document-tree', 'The code walks the document from its top (such as document.firstChild). The drawing is no longer at the top; start from isvg.root.',
    (t, i) => TREE.has(t[i].text) && isDot(t[i - 1]) && isWord(t[i - 2], 'document') && !isDot(t[i - 3])],
  ['document-write', 'document.write() and document.currentScript do not work here.',
    (t, i) => ['write', 'writeln', 'currentScript'].includes(t[i].text) && isDot(t[i - 1]) && isWord(t[i - 2], 'document')],
  ['root-load', 'The code waits for "load" on the root element. Not every browser sends it to a drawing inside a page: use window.addEventListener("load", ...).',
    (t, i) => rootListener(t, i, /^(load|SVGLoad)$/)],
  ['root-keys', 'The code listens for keys on the root element. In the player, keys go to the page: use window.addEventListener(...).',
    (t, i) => rootListener(t, i, /^key/)],
];

function rootListener(t, i, type) {
  if (!isWord(t[i], 'isvg') || !isWord(t[i + 2], 'root') || !isDot(t[i + 3])) return false;
  if (isWord(t[i + 4], 'addEventListener')) return t[i + 6]?.type === 'string' && type.test(t[i + 6].text.slice(1, -1));
  return /^on/.test(t[i + 4]?.text ?? '') && t[i + 5]?.text === '=' && type.test(t[i + 4].text.slice(2));
}

const NAMESPACES = /^https?:\/\/(www\.w3\.org|www\.inkscape\.org|creativecommons\.org|purl\.org|sodipodi\.|inkscape\.)/;

export function codeWarnings(code) {
  const t = significant(scanJs(code));
  const found = new Map();
  t.forEach((token, i) => {
    if (token.type === 'word') {
      for (const [key, message, test] of RULES) if (!found.has(key) && test(t, i)) found.set(key, message);
    } else if (token.type === 'string') {
      const url = token.text.slice(1, -1);
      if (/^(https?:)?\/\/\w/.test(url) && !NAMESPACES.test(url) && !found.has('external-url')) {
        found.set('external-url', `The code mentions ${url}. The player loads nothing from other sites, and links out of the drawing do nothing.`);
      }
    }
  });
  return [...found].map(([key, message]) => ({ code: key, message }));
}
