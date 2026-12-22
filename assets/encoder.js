// Turns an author's scripted SVG into one Wikimedia Commons accepts: the code moves, as plain
// readable text, into an inert metadata element at the end of the file.
//
//   <metadata id="isvg-behaviour" data-isvg-version="1" data-isvg-autoplay="tour"
//             data-isvg-sha256="HEX"><![CDATA[ JavaScript ]]></metadata>
//
// Commons refuses elements outside its list of namespaces, so the block is an SVG <metadata>
// rather than an element of our own (see commons-filter.js). Nothing is disguised: if Commons
// would refuse the result, checkSvg() says so, and the author decides.
//
// The file is edited in place: everything that is not code keeps its exact bytes. The parsed
// document is only used to understand it.

import { scanXml } from './xml-scan.js';
import { scanJs, significant } from './js-scan.js';
import { codeWarnings, documentNames, freeNames, rewriteRoot, topLevelFunctions, usesWord } from './js-rewrite.js';

const VERSION = '1';
const MAX_CODE_BYTES = 256 * 1024;
const BLOCK_ID = 'isvg-behaviour';
const OLD_NS = 'https://interactive-svg.toolforge.org/ns/1';
const SVG_NS = 'http://www.w3.org/2000/svg';
const XHTML_NS = 'http://www.w3.org/1999/xhtml';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

const JS_TYPES = /^(|(text|application)\/(x-)?(java|ecma)script|text\/(jscript|livescript|javascript1\.[0-5]))$/i;
// In a standalone SVG, browsers attach these root attributes to the window.
const WINDOW_EVENTS = new Set(['resize', 'scroll', 'unload', 'error', 'abort']);
const EVENT_NAMES = {
  begin: 'beginEvent', end: 'endEvent', repeat: 'repeatEvent',
  webkitanimationstart: 'webkitAnimationStart', webkitanimationend: 'webkitAnimationEnd',
  webkitanimationiteration: 'webkitAnimationIteration', webkittransitionend: 'webkitTransitionEnd',
};
const READY = 'isvgload';

export async function encode(svgText) {
  const report = { changes: [], warnings: [], errors: [] };
  const done = (svg = null, code = '') => ({ svg: report.errors.length ? null : svg, code, ...report });
  const text = svgText.replace(/^\ufeff/, '');

  const file = parse(text, report);
  if (!file) return done();
  checkExternal(file, report);
  const edits = [];
  const scripts = takeScripts(file, edits, report);
  const handlers = takeHandlers(file, edits, scripts, report);
  if (report.errors.length) return done();
  if (!scripts.length && !handlers.length) {
    const commented = file.tokens.some((t) => t.type === 'comment' && /<script|\son\w+\s*=/i.test(text.slice(t.start, t.end)));
    report.errors.push({ code: 'no-code', message: `This file has no script to convert${commented ? ' (there is one, but inside a comment, so it never runs)' : ''}. If it is interactive through CSS or SMIL alone, upload it to Commons as it is.` });
    return done();
  }

  // A raw carriage return (from &#13;) would read back from the file as a line feed.
  const code = `\n${assemble(scripts, handlers, report)}\n`.replace(/\r\n?/g, '\n');
  checkSyntax(code, 'syntax-combined', 'The scripts do not work once joined', report);
  const bytes = new TextEncoder().encode(code).length;
  if (bytes > MAX_CODE_BYTES) {
    report.errors.push({ code: 'too-large', message: `The code is ${Math.ceil(bytes / 1024)} KiB. The limit is ${MAX_CODE_BYTES / 1024} KiB.` });
  }
  if (report.errors.length) return done(null, code);

  const selfRunning = [...scripts.map((s) => s.code), ...handlers.filter((h) => h.onReady).map((h) => h.body)]
    .some((c) => usesWord(c, 'requestAnimationFrame', 'setInterval'));
  const block = await makeBlock(file, code, selfRunning ? 'self' : 'tour');
  fixEncodingDeclaration(file, edits, report);
  const svg = applyEdits(text, appendToRoot(file, edits, block));
  if (readBack(svg) !== code) {
    report.errors.push({ code: 'internal', message: 'The converted file did not read back correctly. Please report this file.' });
  }
  return done(svg, code);
}

// --- Reading the file ---

function parse(text, report) {
  const fail = (code, message) => { report.errors.push({ code, message }); return null; };
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const problem = doc.querySelector('parsererror');
  if (problem) return fail('invalid-xml', `The file is not well-formed XML: ${problem.textContent.trim().split('\n').slice(0, 2).join(' ').slice(0, 300)}`);
  const root = doc.documentElement;
  if (root.localName !== 'svg' || root.namespaceURI !== SVG_NS) return fail('not-svg', 'The root element is not <svg xmlns="http://www.w3.org/2000/svg">.');
  if (doc.querySelector('[data-isvg-version]') || doc.getElementsByTagNameNS(OLD_NS, '*').length) {
    return fail('already-encoded', 'This file already carries an interactive-svg code block. Convert the original scripted file instead.');
  }
  const tokens = scanXml(text);
  const elements = [...doc.getElementsByTagName('*')];
  const open = tokens.filter((t) => t.type === 'open');
  if (open.length !== elements.length || open.some((t, i) => t.name !== elements[i].tagName)) {
    return fail('entity-markup', 'The file builds elements from entities in its DOCTYPE. Expand them and try again.');
  }
  // Pair each element with its place in the source, and find where each one ends.
  const tagOf = new Map(elements.map((element, i) => [element, open[i]]));
  const stack = [];
  for (const t of tokens) {
    if (t.type === 'open' && t.selfClosing) t.outerEnd = t.end;
    else if (t.type === 'open') stack.push(t);
    else if (t.type === 'close') {
      const opened = stack.pop();
      opened.closeStart = t.start;
      opened.outerEnd = t.end;
    }
  }
  return { text, doc, root, tokens, elements, tagOf };
}

const attributeToken = (file, element, attr) => file.tagOf.get(element).attrs.find((a) => a.name === attr.name);

// Browsers ignore white space and control characters in the scheme.
// eslint-disable-next-line no-control-regex
const cleanUrl = (value) => value.replace(/^[\x00-\x20]+/, '').replace(/[\t\n\r]/g, '');
const isLocal = (url) => url === '' || url.startsWith('#') || /^data:/i.test(url);

function checkExternal({ text, tokens, elements }, report) {
  const external = (what, url) => report.errors.push({ code: 'external-resource', message: `${what} is loaded from ${url.slice(0, 200)}. Everything must be inside the file: embed it, or remove it.` });
  const checkCss = (css, where) => {
    const bare = css.replace(/\/\*[\s\S]*?\*\//g, ' ');
    for (const [, quoted, plain] of bare.matchAll(/@import\s+(?:url\(\s*)?(?:["']([^"']*)["']|([^\s"');]+))/gi)) external(`A stylesheet (${where})`, quoted ?? plain);
    for (const [, , quoted, plain] of bare.replace(/@import[^;]*;?/gi, ' ').matchAll(/url\(\s*(?:(["'])(.*?)\1|([^"')\s]*))\s*\)/gi)) {
      if (!isLocal(quoted ?? plain)) external(`An image or font (${where})`, quoted ?? plain);
    }
    if (/:root\b/.test(bare)) report.warnings.push({ code: 'css-root', message: 'The CSS uses :root. In the player that is the page, not the drawing: use "svg" instead.' });
  };
  for (const t of tokens) {
    if (t.type === 'pi' && /^xml-stylesheet$/i.test(t.name)) {
      external('A stylesheet (<?xml-stylesheet?>)', /href\s*=\s*["']([^"']*)/.exec(text.slice(t.start, t.end))?.[1] ?? 'an unknown address');
    }
  }
  for (const element of elements) {
    if (element.localName === 'script') continue;
    if (element.localName === 'style') checkCss(element.textContent, '<style>');
    for (const attr of element.attributes) {
      if (attr.localName === 'href' || attr.localName === 'src') {
        const url = cleanUrl(attr.value);
        if (element.localName !== 'a' && !isLocal(url) && !/^javascript:/i.test(url)) external(`<${element.tagName}>`, url);
      } else if (!attr.name.startsWith('on') && /url\(/i.test(attr.value)) checkCss(attr.value, `${attr.name} of <${element.tagName}>`);
    }
  }
}

// --- Taking the code out ---

function takeScripts(file, edits, report) {
  const classic = [];
  const modules = [];
  let number = 0;
  for (const element of file.elements) {
    if (element.localName !== 'script' || ![SVG_NS, XHTML_NS].includes(element.namespaceURI)) continue;
    number++;
    const name = `Script ${number}`;
    const link = element.getAttribute('src') ?? element.getAttribute('href') ?? element.getAttributeNS(XLINK_NS, 'href');
    if (link !== null) {
      const shown = link.length > 100 ? `${link.slice(0, 97)}...` : link;
      report.errors.push({ code: 'external-script', message: `${name} is loaded from ${shown}. Paste its code into the file, between <script> and </script>.` });
      continue;
    }
    // Browsers run the element's own text only: not comments, nor child elements.
    const own = [...element.childNodes].filter((n) => n.nodeType === 3 || n.nodeType === 4).map((n) => n.data).join('');
    const code = own.replace(/\r\n?/g, '\n').replace(/^([ \t]*\n)+/, '').trimEnd();
    const type = (element.getAttribute('type') ?? '').trim();
    edits.push(removal(file, file.tagOf.get(element)));
    if (/^module$/i.test(type)) {
      if (usesWord(code, 'import', 'export', 'await')) {
        report.errors.push({ code: 'module-script', message: `${name} is a module that uses import, export or await. Only classic scripts can be stored.` });
        continue;
      }
      report.warnings.push({ code: 'module-script', message: `${name} is a module. It imports nothing, so it is stored as a classic script, after the others; its variables become global.` });
      if (code) modules.push({ name, code });
      continue;
    }
    if (!JS_TYPES.test(type)) {
      report.warnings.push({ code: 'data-block', message: `${name} has type "${type}", which is not JavaScript. It was left out of the code and removed, because Commons refuses any <script>. If the code reads it, put the data in the code.` });
      continue;
    }
    if (element.hasAttribute('onload') || element.hasAttribute('onerror')) {
      report.warnings.push({ code: 'script-event', message: `${name} has an onload or onerror attribute, which was dropped.` });
    }
    if (code) classic.push({ name, code });
  }
  const scripts = [...classic, ...modules];
  for (const { name, code } of scripts) checkSyntax(code, 'syntax', `${name} contains an error`, report);
  if (scripts.length) report.changes.push({ code: 'script', message: `Moved ${scripts.length} script${scripts.length > 1 ? 's' : ''} into the code block.` });
  return scripts;
}

function takeHandlers(file, edits, scripts, report) {
  const handlers = [];
  const ids = new Map();
  for (const { id } of file.elements) if (id) ids.set(id, (ids.get(id) ?? 0) + 1);
  const allText = file.text;
  let next = 1;
  let assigned = 0;
  const targetOf = (element) => {
    if (element === file.root) return 'isvg.root';
    if (!element.id) {
      while (allText.includes(`isvg-${next}`)) next++;
      element.id = `isvg-${next++}`;
      const tag = file.tagOf.get(element);
      const at = tag.start + 1 + tag.name.length;
      const empty = tag.attrs.find((a) => a.name === 'id');
      if (empty) edits.push({ start: empty.valueStart, end: empty.valueEnd, text: element.id });
      else edits.push({ start: at, end: at, text: ` id="${element.id}"` });
      assigned++;
    } else if (ids.get(element.id) > 1) {
      const twins = file.elements.filter((e) => e.id === element.id);
      return `isvg.root.querySelectorAll(${quote(`#${CSS.escape(element.id)}`)})[${twins.indexOf(element)}]`;
    }
    return quote(`#${CSS.escape(element.id)}`);
  };

  for (const element of file.elements) {
    if (element.localName === 'script' || ![SVG_NS, XHTML_NS].includes(element.namespaceURI)) continue;
    const isRoot = element === file.root;
    for (const attr of [...element.attributes].filter((a) => !a.namespaceURI && /^on/i.test(a.name))) {
      const where = `${attr.name} on <${element.tagName}>`;
      const type = attr.name.slice(2);
      edits.push(attributeRemoval(file, element, attr));
      if (!(attr.name in element) && !(isRoot && WINDOW_EVENTS.has(type))) {
        report.warnings.push({ code: 'unknown-handler', message: `Removed ${where}: browsers do not run it${attr.name === attr.name.toLowerCase() ? '' : ` (names are case-sensitive: ${attr.name.toLowerCase()})`}.` });
        continue;
      }
      if (!attr.value.trim()) continue;
      if (!compiles(attr.value)) {
        report.warnings.push({ code: 'broken-handler', message: `Removed ${where}: it is not valid JavaScript, so it never ran (${attr.value.slice(0, 80)}).` });
        continue;
      }
      if (type === 'load' && !isRoot && ['image', 'use', 'feImage'].includes(element.localName)) {
        report.warnings.push({ code: 'load-timing', message: `${where} may not run: the element can finish loading before the code starts. Prefer onload on the root <svg>.` });
      }
      handlers.push({ element, target: targetOf(element), type: EVENT_NAMES[type] ?? type, body: attr.value, isRoot, onReady: isRoot && type === 'load' });
      report.changes.push({ code: 'handler', message: `Moved ${where}${element.id ? ` (id "${element.id}")` : ''} into the code block.` });
    }
    takeJavascriptLink(file, element, edits, handlers, targetOf, report);
  }
  if (assigned) report.changes.push({ code: 'ids', message: `Added an id to ${assigned} element${assigned > 1 ? 's' : ''} so the code can find ${assigned > 1 ? 'them' : 'it'}.` });
  if (handlers.length) handlerWarnings(handlers, scripts, report);
  return handlers;
}

function takeJavascriptLink(file, element, edits, handlers, targetOf, report) {
  if (element.localName !== 'a') return;
  const links = [...element.attributes].filter((a) => a.localName === 'href' && (!a.namespaceURI || a.namespaceURI === XLINK_NS));
  const effective = links.find((a) => !a.namespaceURI) ?? links[0];
  for (const attr of links) {
    const url = cleanUrl(attr.value);
    if (!/^javascript:/i.test(url)) continue;
    // "#" keeps the hand cursor and the keyboard; the handler stops the jump.
    const token = attributeToken(file, element, attr);
    edits.push({ start: token.valueStart, end: token.valueEnd, text: '#' });
    if (attr !== effective) continue;
    let body = url.slice('javascript:'.length);
    try { body = decodeURIComponent(body); } catch { /* a lone %: browsers keep it too */ }
    if (!compiles(body)) {
      report.warnings.push({ code: 'broken-handler', message: `A javascript: link was disabled: it is not valid JavaScript (${body.slice(0, 80)}).` });
      body = '';
    }
    handlers.push({ element, target: targetOf(element), type: 'click', body, isLink: true });
    report.changes.push({ code: 'javascript-link', message: `Turned a javascript: link (id "${element.id}") into a click handler.` });
  }
}

function handlerWarnings(handlers, scripts, report) {
  const warn = (code, message) => report.warnings.push({ code, message });
  const all = scripts.map((s) => s.code).join('\n;\n');
  const t = significant(scanJs(all));
  if (t.some((x) => x.text === 'cloneNode')) warn('clone', 'The code copies elements with cloneNode(). Copies used to keep their on... attributes; now handlers must be added to each copy.');
  const names = new Set(handlers.map((h) => `on${h.type}`));
  const assigned = t.find((x, i) => x.type === 'word' && names.has(x.text) && t[i - 1]?.text === '.' && t[i + 1]?.text === '=');
  const byName = t.find((x, i) => x.type === 'string' && /^.on[a-z]/.test(x.text) && /^(get|set|remove|has)Attribute$/.test(t[i - 2]?.text ?? ''));
  if (assigned || byName) warn('handler-replaced', `The code reads or replaces a handler (${(assigned ?? byName).text}). Handlers from the drawing are now listeners, so assigning a new one adds to them instead of replacing them.`);
}

// --- Writing the code ---

// Handlers come first. A handler attribute took effect as soon as its element was read, before
// any script could find that element and add listeners of its own; this keeps that order.
function assemble(scripts, handlers, report) {
  const names = documentNames([...scripts.map((s) => s.code), ...handlers.map((h) => h.body)]);
  let replaced = 0;
  const unresolved = new Set();
  const rewrite = (code, bare) => {
    const result = rewriteRoot(code, { names, bare });
    replaced += result.count;
    result.unresolved.forEach((u) => unresolved.add(u));
    return result.code;
  };

  const parts = [];
  if (handlers.length) {
    const lines = handlers.map((h) => handlerCode({ ...h, body: rewrite(h.body, true) }, report));
    if (handlers.some((h) => h.onReady)) {
      lines.push(`window.addEventListener('load', function () { isvg.root.dispatchEvent(new Event('${READY}')); }, { once: true });`);
    }
    parts.push(`// Event handlers, moved from the drawing's attributes.\n${lines.join('\n')}`);
  }
  for (const { name, code } of scripts) {
    const body = rewrite(code, false);
    parts.push(scripts.length > 1 ? `// ${name}\n${body}` : body);
  }
  // The lone semicolon keeps a script that ends without one from swallowing the next.
  const code = parts.reduce((all, part) => `${all}${endsStatement(all) ? '' : '\n;'}\n\n${part}`);

  if (replaced) report.changes.push({ code: 'root', message: `Replaced document.documentElement or document.rootElement with isvg.root (${replaced} time${replaced > 1 ? 's' : ''}).` });
  if (unresolved.size) report.warnings.push({ code: 'root-unclear', message: `Check by hand: ${[...unresolved].slice(0, 5).join(', ').slice(0, 300)}. If it means the drawing's root, write isvg.root.` });
  if (parts.length > 1) joinWarnings(scripts, report);
  if (usesWord(code, 'isvg') && freeNamesDeclare(code, 'isvg')) report.warnings.push({ code: 'name-clash', message: 'The code declares something called "isvg", the name the player uses. Rename it.' });
  report.warnings.push(...codeWarnings(code));
  return code;
}

function freeNamesDeclare(code, name) {
  const t = significant(scanJs(code));
  return t.some((x, i) => x.text === name && ['var', 'let', 'const', 'function', 'class'].includes(t[i - 1]?.text));
}

function endsStatement(code) {
  const last = significant(scanJs(code)).at(-1);
  return !last || last.text === ';';
}

function joinWarnings(scripts, report) {
  if (scripts.length > 1) report.warnings.push({ code: 'joined', message: `The drawing has ${scripts.length} scripts, now joined into one. If one of them fails, those after it no longer run.` });
  if (scripts.some((s) => /^.use strict.$/.test(significant(scanJs(s.code))[0]?.text ?? ''))) {
    report.warnings.push({ code: 'strict', message: 'A script starts with "use strict". Joined with other code, that applies to all of it or to none; check that everything still works.' });
  }
  const seen = new Set();
  const twice = new Set();
  for (const { code } of scripts) {
    const names = new Set(topLevelFunctions(code));
    for (const n of names) (seen.has(n) ? twice : seen).add(n);
  }
  if (twice.size) report.warnings.push({ code: 'function-twice', message: `Several scripts define ${[...twice].map((n) => `${n}()`).join(', ')}. Joined, only the last definition counts, even for the earlier scripts.` });
}

function handlerCode(handler, report) {
  const { target, type, element, isLink, isRoot, onReady } = handler;
  let body = handler.body.trim();
  const words = new Set(significant(scanJs(body)).filter((t) => t.type === 'word').map((t) => t.text));
  const parameter = words.has('event') && !words.has('evt') ? 'event' : 'evt';
  if (words.has('event') && words.has('evt')) body = `var event = evt; ${body}`;
  if (isLink) body = linkBody(body, words);
  else {
    body = returnValue(body, parameter);
    if (needsElementScope(body, element)) {
      // Attribute code sees the element's and the document's properties as if they were variables.
      body = `with (document) with (this) { ${endWithBreak(body)}}`;
      report.warnings.push({ code: 'handler-scope', message: `A handler on <${element.tagName}> uses properties of the element or the document by their bare names; "with" keeps that working. Writing this.name is clearer.` });
    }
  }
  const usesParameter = usesWord(body, parameter, 'arguments');
  const layout = /\n|\/\/|<!--/.test(body) ? `\n${body}\n` : ` ${body} `;
  const fn = `function (${usesParameter ? parameter : ''}) {${layout}}`;

  if (onReady) return `isvg.on(${target}, '${READY}', ${fn});`;
  if (isRoot && WINDOW_EVENTS.has(type)) return `window.addEventListener('${type}', ${fn});`;
  // A standalone drawing receives keys on its root; in a page they go to the page.
  if (isRoot && type.startsWith('key')) return `window.addEventListener('${type}', (${fn}).bind(isvg.root));`;
  return `isvg.on(${target}, '${type}', ${fn});`;
}

const endWithBreak = (body) => (/\/\/|<!--/.test(body) ? `${body}\n` : `${body} `);

function linkBody(body, words) {
  const run = words.has('this') || words.has('return') ? `(function () { ${endWithBreak(body)}}).call(window);` : closed(body);
  return `if (evt.defaultPrevented) return; evt.preventDefault();${body ? ` ${run}` : ''}`;
}

// In an attribute, returning false cancels the event. A listener has to say so.
function returnValue(body, parameter) {
  const t = significant(scanJs(body));
  const returns = t.filter((x) => x.type === 'word' && x.text === 'return').length;
  if (!returns) return closed(body);
  const tail = t.at(-1)?.text === ';' ? t.slice(0, -1) : t;
  const at = tail.length - 2;
  const plain = returns === 1 && tail[at]?.text === 'return' && ['true', 'false'].includes(tail[at + 1].text)
    && (at === 0 || [';', '}'].includes(tail[at - 1].text));
  if (plain) {
    const before = body.slice(0, tail[at].start);
    const after = body.slice(t.at(-1).end);
    const stop = tail[at + 1].text === 'false' ? `${parameter}.preventDefault();` : '';
    return `${before}${stop}${after}`.trim();
  }
  return `if ((() => { ${endWithBreak(body)}})() === false) ${parameter}.preventDefault();`;
}

function closed(body) {
  const all = scanJs(body);
  const last = significant(all).at(-1);
  if (!last || last.text === ';' || last.text === '}') return body;
  return `${body.slice(0, last.end)};${body.slice(last.end)}`;
}

function needsElementScope(body, element) {
  const doc = element.ownerDocument;
  return freeNames(body).some((name) => !(name in Object.prototype) && !['evt', 'event', 'isvg', 'document', 'location'].includes(name)
    && (name in element || (name in doc && !(name in window)) || ['open', 'close'].includes(name)));
}

function quote(text) {
  return `'${text.replace(/[\\']/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}'`;
}

// Compiles without running. Where the page's own policy forbids that, the check is skipped.
function compiles(code) {
  try {
    new Function(code); // eslint-disable-line no-new-func, no-new
    return true;
  } catch (error) {
    return !(error instanceof SyntaxError);
  }
}

function checkSyntax(code, key, message, report) {
  try {
    new Function(code); // eslint-disable-line no-new-func, no-new
  } catch (error) {
    if (error instanceof SyntaxError) report.errors.push({ code: key, message: `${message}: ${error.message}.` });
  }
}

// --- Writing the file ---

// Removes an element, and its line if nothing else is on it.
function removal({ text }, tag) {
  let { start, outerEnd: end } = tag;
  const before = /(^|\n)[ \t]*$/.exec(text.slice(Math.max(0, start - 200), start));
  const after = /^[ \t]*\r?\n/.exec(text.slice(end, end + 200));
  if (before && after) {
    start -= before[0].length - before[1].length;
    end += after[0].length;
  }
  return { start, end, text: '' };
}

function attributeRemoval(file, element, attr) {
  const token = attributeToken(file, element, attr);
  let { start } = token;
  while (/\s/.test(file.text[start - 1])) start--;
  return { start, end: token.end, text: '' };
}

async function makeBlock(file, code, autoplay) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  // The root may use a prefix for SVG (<svg:svg>); the block must be in the same namespace.
  const prefix = file.root.prefix ? `${file.root.prefix}:` : '';
  const id = file.doc.getElementById(BLOCK_ID) ? '' : ` id="${BLOCK_ID}"`;
  return `<${prefix}metadata${id} data-isvg-version="${VERSION}" data-isvg-autoplay="${autoplay}" data-isvg-sha256="${hex}">`
    + `<![CDATA[${code.replaceAll(']]>', ']]]]><![CDATA[>')}]]></${prefix}metadata>\n`;
}

// The block goes last: it is an appendix, and the drawing stays at the top of the source.
function appendToRoot(file, edits, block) {
  const tag = file.tagOf.get(file.root);
  if (!tag.selfClosing) return [...edits, { start: tag.closeStart, end: tag.closeStart, text: /\n[ \t]*$/.test(file.text.slice(0, tag.closeStart)) ? block : `\n${block}` }];
  const slash = file.text.lastIndexOf('/', tag.end);
  return [...edits, { start: slash, end: tag.end, text: `>\n${block}</${tag.name}>` }];
}

function fixEncodingDeclaration(file, edits, report) {
  const declaration = file.tokens[0]?.type === 'pi' && file.tokens[0].name === 'xml' ? file.tokens[0] : null;
  if (!declaration) return;
  const m = /(encoding\s*=\s*["'])([^"']*)/.exec(file.text.slice(declaration.start, declaration.end));
  if (!m || /^utf-?8$/i.test(m[2])) return;
  const start = declaration.start + m.index + m[1].length;
  edits.push({ start, end: start + m[2].length, text: 'UTF-8' });
  report.changes.push({ code: 'encoding', message: `Changed the declared encoding from ${m[2]} to UTF-8, which is how the file is saved.` });
}

function applyEdits(text, edits) {
  let out = '';
  let at = 0;
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  for (const e of edits) {
    if (e.start < at) continue; // inside something already removed
    out += text.slice(at, e.start) + e.text;
    at = e.end;
  }
  return out + text.slice(at);
}

function readBack(svg) {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  return doc.querySelector('metadata[data-isvg-version]')?.textContent;
}
