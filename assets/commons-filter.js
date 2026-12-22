// Tells an author, before an upload, whether Wikimedia Commons would probably refuse an SVG.
//
//   checkSvg(svgText) -> [{ code, message }]      empty: no known reason to refuse
//
// `code` is the identifier Commons reports; `message` is our own explanation. This is an
// independent prediction, written from the observed and documented behaviour of Commons and from
// the W3C specifications of XML and CSS, not from MediaWiki's code. Commons has the last word.
//
// It cannot predict AbuseFilter, the virus scanner, the checks of titles and duplicates, or human
// review. The list of namespaces is our own too: Commons publishes none.
//
// Everything runs in time proportional to the file, whatever the file contains.

const SVG_NS = 'http://www.w3.org/2000/svg';
const XHTML_NS = 'http://www.w3.org/1999/xhtml';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';

export function checkSvg(svgText) {
  const problems = new Map();
  const report = (code, message) => problems.set(`${code} ${message}`, { code, message });
  checkFileStart(svgText, report);
  const text = svgText.replace(/^\ufeff/, '');
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  if (doc.getElementsByTagNameNS(XHTML_NS, 'parsererror').length) {
    report('uploadinvalidxml', 'The file is not well-formed XML.');
  } else {
    checkDoctype(text, report);
    checkTree(doc, acceptedNamespaces(text), report);
  }
  return [...problems.values()];
}

const lower = (value) => value.toLowerCase();
const shorten = (value) => (value.length > 80 ? `${value.slice(0, 77)}...` : value);

// --- The start of the file ---
// Commons guesses the file type from the first bytes, without regard to where in the file it is
// looking: a comment, a title or stored code counts as much as a real tag.

const HTML_TAGS = ['<body', '<head', '<html', '<script'];
const SCRIPT_SCHEMES = ['javascript:', 'ecmascript:'];
const LINK_NAMES = ['href', 'src', 'data'];
const ENCODINGS = new Set([
  'utf-8', 'us-ascii', 'iso-8859-1', 'iso-8859-2', 'utf-16', 'utf-32',
  ...Array.from({ length: 9 }, (_, i) => `windows-${1250 + i}`),
]);

function checkFileStart(svgText, report) {
  const scripted = (what) => report('uploadscripted', `${what} Commons takes such a file for a web page or a script.`);
  const start = firstBytes(svgText, 1024);
  if (start.includes('<?php')) report('filetype-badmime', 'The first 1024 bytes contain "<?php", so Commons takes the file for a PHP program.');
  const plain = lower(start);
  if (/<!doctype\s+x?html/.test(plain)) scripted('The first 1024 bytes contain an HTML doctype.');
  for (const tag of HTML_TAGS) {
    if (plain.includes(tag)) scripted(`The first 1024 bytes contain "${tag}", even if only in a comment or in text.`);
  }
  const sign = scriptSign(resolveReferences(plain));
  if (sign) scripted(`The first 1024 bytes contain ${sign}.`);
  const declaration = declarationProblem(svgText.slice(0, 4096));
  if (declaration) scripted(declaration);
}

// Each UTF-16 unit takes at least one byte, so `count` units are always enough to encode.
function firstBytes(text, count) {
  const bytes = new TextEncoder().encode(text.slice(0, count)).subarray(0, count);
  return new TextDecoder().decode(bytes);
}

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function resolveReferences(text) {
  return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (all, hex, decimal, name) => {
    if (name) return NAMED[name] ?? all;
    const code = hex ? parseInt(hex, 16) : Number(decimal);
    return code <= 0x10ffff ? lower(String.fromCodePoint(code)) : all;
  });
}

// Looks at what stands on each side of every "=" and "(". The text is short, so slices are cheap.
function scriptSign(text) {
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '=' && text[i] !== '(') continue;
    const before = text.slice(0, i).trimEnd();
    const value = text.slice(i + 1).trimStart().replace(/^["']/, '').trimStart();
    const scheme = SCRIPT_SCHEMES.find((s) => value.startsWith(s));
    if (text[i] === '(') {
      if (scheme && before.endsWith('url')) return `url() with a "${scheme}" address`;
    } else {
      if (scheme && LINK_NAMES.some((name) => before.endsWith(name))) return `a link to a "${scheme}" address`;
      if (before.endsWith('type') && /^(\w+\/)?(x-)?(java|ecma)script/.test(value)) return 'the type of a script';
    }
  }
  return null;
}

function declarationProblem(text) {
  const start = text.search(/<\?xml\s/i);
  if (start < 0) return null;
  const end = text.indexOf('?>', start);
  if (end < 0) return 'The XML declaration is never closed.';
  const encoding = /\sencoding\s*=\s*["']([^"']*)/i.exec(text.slice(start, end))?.[1];
  if (encoding === undefined || ENCODINGS.has(lower(encoding))) return null;
  return `The XML declaration names the encoding "${shorten(encoding)}". Use UTF-8.`;
}

// --- DOCTYPE ---
// Read from the source, because the DOM does not show what is between the brackets. The file is
// known to be well-formed, so anything the patterns below do not match is a construct that Commons
// does not allow, not a mistake.

const W3C_DTDS = new Set([
  'http://www.w3.org/TR/2001/PR-SVG-20010719/DTD/svg10.dtd',
  'http://www.w3.org/TR/2001/REC-SVG-20010904/DTD/svg10.dtd',
  'http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd',
  'http://www.w3.org/Graphics/SVG/1.1/DTD/svg11-basic.dtd',
  'http://www.w3.org/Graphics/SVG/1.1/DTD/svg11-tiny.dtd',
]);

function checkDoctype(text, report) {
  const start = doctypeStart(text);
  if (start < 0) return;
  const at = { text, pos: start };
  take(at, /<!DOCTYPE\s+[^\s[>]+\s*/y);
  const external = take(at, /(SYSTEM|PUBLIC)\s*/y);
  if (external) {
    const publicId = external[1] === 'PUBLIC' ? takeLiteral(at) : '';
    const systemId = takeLiteral(at);
    if (!publicId.startsWith('-//W3C//') || !W3C_DTDS.has(systemId)) {
      report('upload-scripted-dtd', `The DOCTYPE refers to "${shorten(systemId)}". Commons accepts only the W3C's own SVG 1.0 and 1.1 DTDs. The DOCTYPE can simply be removed.`);
    }
  }
  if (!take(at, /\[/y)) return;
  while (!take(at, /\s*\]/y)) {
    if (!takeDeclaration(at)) {
      report('uploadinvalidxml', `The DOCTYPE contains something Commons does not allow: ${shorten(text.slice(at.pos, at.pos + 100).trim())}`);
      return;
    }
  }
}

// Only white space, comments and processing instructions can come before a DOCTYPE.
function doctypeStart(text) {
  let i = 0;
  for (;;) {
    i = text.indexOf('<', i);
    if (text.startsWith('<!--', i)) i = text.indexOf('-->', i + 4);
    else if (text.startsWith('<?', i)) i = text.indexOf('?>', i);
    else return text.startsWith('<!DOCTYPE', i) ? i : -1;
  }
}

// Matches a sticky pattern at the current position and moves past it.
function take(at, pattern) {
  pattern.lastIndex = at.pos;
  const match = pattern.exec(at.text);
  if (match) at.pos = pattern.lastIndex;
  return match;
}

const takeLiteral = (at) => take(at, /(?:"[^"]*"|'[^']*')\s*/y)[0].trimEnd().slice(1, -1);

function takeDeclaration(at) {
  take(at, /\s+/y);
  if (at.text.startsWith('<!--', at.pos)) {
    at.pos = at.text.indexOf('-->', at.pos + 4) + 3;
    return true;
  }
  const from = at.pos;
  const entity = take(at, /<!ENTITY\s+[^\s%]+\s+("[^"]*"|'[^']*')\s*>/y);
  if (entity && isPlainEntity(entity[1].slice(1, -1))) return true;
  const fixed = take(at, /<!ATTLIST\s+svg\s+xmlns:xlink\s+CDATA\s+#FIXED\s+["']([^"']*)["']\s*>/y);
  if (fixed?.[1] === XLINK_NS) return true;
  at.pos = from; // for the message
  return false;
}

function isPlainEntity(value) {
  if (value.length > 255 || value.includes('%')) return false;
  return /^&[^#&;][^&;]*;$/.test(value) || !value.replace(/&(amp|quot|apos);/g, '').includes('&');
}

// --- Namespaces ---
// Compiled from the formats that drawing and photo programs write, grouped by who defined them.
// Each entry is a common beginning and the endings it is known with.

const KNOWN_NAMESPACES = new Set([
  // W3C: the drawing itself, and RDF descriptions of it
  ['http://www.w3.org/', '2000/svg', '1999/02/22-rdf-syntax-ns#', '2000/01/rdf-schema#', '2003/12/exif/ns#', '2003/01/geo/wgs84_pos#'],
  // Authorship and licence
  ['http://purl.org/dc/', 'elements/1.0/', 'elements/1.1/', 'terms/', 'dcmitype/'],
  ['http://', 'creativecommons.org/ns#', 'web.resource.org/cc/'],
  // Free drawing programs
  ['http://', 'www.inkscape.org/namespaces/inkscape', 'sodipodi.sourceforge.net/DTD/sodipodi-0.dtd', 'inkscape.sourceforge.net/DTD/sodipodi-0.dtd', 'www.freesoftware.fsf.org/bkchem/cdml'],
  // Adobe: what Illustrator adds to a drawing
  ['http://ns.adobe.com/', 'AdobeIllustrator/10.0/', 'AdobeSVGViewerExtensions/3.0/', 'Extensibility/1.0/', 'Flows/1.0/', 'GenericCustomNamespace/1.0/', 'Graphs/1.0/', 'ImageReplacement/1.0/', 'SaveForWeb/1.0/', 'Variables/1.0/', 'XPath/1.0/'],
  // Adobe: the XMP packet, its general schemas, then its structures, then those of each program
  ['adobe:ns:meta/', ''],
  ['http://ns.adobe.com/xap/1.0/', '', 'bj/', 'g/', 'g/img/', 'mm/', 'rights/', 't/', 't/pg/'],
  ['http://ns.adobe.com/xap/1.0/sType/', 'Dimensions#', 'Font#', 'Job#', 'ManifestItem#', 'ResourceEvent#', 'ResourceRef#', 'Version#'],
  ['http://ns.adobe.com/', 'camera-raw-settings/1.0/', 'creatorAtom/1.0/', 'exif/1.0/', 'exif/1.0/aux/', 'illustrator/1.0/', 'iX/1.0/', 'lightroom/1.0/', 'pdf/1.3/', 'pdfx/1.3/', 'photoshop/1.0/', 'tiff/1.0/', 'xmp/1.0/DynamicMedia/', 'xmp/Identifier/qual/1.0/', 'xmp/InDesign/private'],
  // Photo metadata and archiving
  ['http://iptc.org/std/', 'Iptc4xmpCore/1.0/xmlns/', 'Iptc4xmpExt/2008-02-29/'],
  ['http://', 'cipa.jp/exif/1.0/', 'ns.useplus.org/ldf/xmp/1.0/', 'www.aiim.org/pdfa/ns/id/', 'www.digikam.org/ns/1.0/', 'www.metadataworkinggroup.com/schemas/regions/'],
  // Microsoft: Visio, and photos tagged in Windows
  ['http://', 'schemas.microsoft.com/visio/2003/SVGExtensions/', 'ns.microsoft.com/photo/1.0/', 'ns.microsoft.com/photo/1.2/'],
  // Maps
  ['http://www.opengis.net/', 'gml', 'gml/3.2'],
].flatMap(([start, ...ends]) => ends.map((end) => lower(start + end))));

// Illustrator declares its namespaces as entities (xmlns:x="&ns_extend;"). Commons does not expand
// them and accepts the names as they are, whatever they stand for; the DOM shows only what they
// stand for. So the values of the entities used in this way are accepted too.
function acceptedNamespaces(text) {
  const used = new Set(Array.from(text.matchAll(/["']&(ns_\w{1,60});["']/g), (m) => m[1]));
  const values = new Set();
  if (used.size) {
    for (const [, name, value] of text.matchAll(/<!ENTITY\s+(ns_\w{1,60})\s+["']([^"'<>]{1,255})["']/g)) {
      if (used.has(name)) values.add(lower(value));
    }
  }
  return (uri) => !uri || KNOWN_NAMESPACES.has(lower(uri)) || values.has(lower(uri)) || /^&ns_\w+;$/i.test(uri);
}

// --- Elements and attributes ---

const SCRIPT_ELEMENTS = new Set(['script', 'handler', 'stylesheet', 'iframe']);
const CSS_ATTRIBUTES = new Set(['font', 'clip-path', 'fill', 'filter', 'marker', 'marker-start', 'marker-mid', 'marker-end', 'mask', 'stroke', 'cursor']);
const IMAGE_TYPES = new Set(['gif', 'jpeg', 'jpg', 'png', 'apng', 'webp', 'avif'].map((name) => `image/${name}`));
const ACTIVE_SCHEMES = ['http:', 'https:', 'data:', 'script:'];
const INKSCAPE_NS = 'http://www.inkscape.org/namespaces/inkscape';

function checkTree(doc, isKnown, report) {
  const root = doc.documentElement;
  if (root.localName !== 'svg' || (root.namespaceURI ?? SVG_NS) !== SVG_NS) {
    report('filetype-mime-mismatch', `The file starts with <${shorten(root.tagName)}>, not with <svg xmlns="${SVG_NS}">.`);
  }
  const walker = doc.createTreeWalker(doc, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_PROCESSING_INSTRUCTION);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const problem = elementProblem(node, isKnown);
      if (problem) report(...problem);
    } else if (lower(node.target) === 'xml-stylesheet') {
      report('upload-scripted-pi-callback', 'The file asks for an external stylesheet with <?xml-stylesheet?>. Put the CSS in a <style> element.');
    }
  }
}

// The first problem of an element, as [code, message], or null.
function elementProblem(element, isKnown) {
  const name = lower(element.localName);
  const shown = `<${shorten(element.tagName)}>`;
  if (!isKnown(element.namespaceURI)) {
    return ['uploadscriptednamespace', `${shown} is in the namespace "${shorten(element.namespaceURI)}", which is not one we know Commons accepts.`];
  }
  if (SCRIPT_ELEMENTS.has(name)) return ['uploaded-script-svg', `Commons does not accept ${shown} elements.`];
  if (name === 'style') {
    const problem = cssProblem(ownText(element), 'sheet');
    if (problem) return ['uploaded-hostile-svg', `Commons would refuse the CSS in ${shown}: ${problem}.`];
  }
  for (const attribute of element.attributes) {
    if (attribute.namespaceURI === XMLNS_NS) continue;
    const problem = attributeProblem(element, name, attribute);
    if (problem) return [problem[0], `${shorten(attribute.name)} on ${shown}: ${problem[1]}.`];
  }
  return null;
}

function ownText(element) {
  let text = '';
  for (let node = element.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) text += node.data;
  }
  return text;
}

function attributeProblem(element, elementName, attribute) {
  const name = lower(attribute.localName);
  const { value } = attribute;
  if (name.startsWith('on')) {
    // Inkscape's own elements have harmless settings such as only_selected.
    const isSetting = !attribute.prefix && lower(element.namespaceURI ?? '') === INKSCAPE_NS;
    return isSetting ? null : ['uploaded-event-handler-on-svg', 'Commons takes any attribute whose name starts with "on" for an event handler'];
  }
  if (name === 'href') return linkProblem(elementName, value);
  if (name === 'attributename') return animationProblem(elementName, lower(value.trim()));
  if (name === 'handler' || (name === 'to' && elementName === 'set')) {
    const scheme = ACTIVE_SCHEMES.find((s) => lower(value).includes(s));
    return scheme ? [name === 'to' ? 'uploaded-wrong-setting-svg' : 'uploaded-setting-handler-svg', `the value must not contain "${scheme}"`] : null;
  }
  if (name !== 'style' && !CSS_ATTRIBUTES.has(name)) return null;
  const problem = cssProblem(value, name === 'style' ? 'declarations' : 'value');
  if (problem) return ['uploaded-remote-url-svg', problem];
  if (name === 'filter' && elementName === 'image' && hasForeignUrl(value)) return ['uploaded-image-filter-svg', 'the filter of an image must be in the file itself, as in url(#name)'];
  return null;
}

function linkProblem(elementName, value) {
  if (value === '' || value.startsWith('#')) return null;
  const start = lower(value.slice(0, 200));
  if (start.startsWith('data:')) {
    const type = /^data:([^;,]*)[;,]/.exec(start)?.[1].trim();
    return IMAGE_TYPES.has(type) ? null : ['uploaded-href-unsafe-target-svg', 'embedded data must be a GIF, JPEG, PNG, WebP or AVIF image'];
  }
  if (elementName === 'a' && /^https?:\/\//.test(start)) return null;
  return ['uploaded-href-attribute-svg', `"${shorten(value)}" is not in the file. Only <a> can link out, to a full http or https address`];
}

function animationProblem(elementName, target) {
  const isHref = target.slice(target.lastIndexOf(':') + 1) === 'href';
  if (isHref && ['animate', 'animatetransform'].includes(elementName)) return ['uploaded-animate-svg', 'a link cannot be animated'];
  if (target.startsWith('on') && ['animate', 'set'].includes(elementName)) return ['uploaded-setting-event-handler-svg', 'an animation cannot set an event handler'];
  if (target.includes('href') && elementName === 'set') return ['uploaded-setting-href-svg', 'an animation cannot set a link'];
  return null;
}

// Reads the plain text, so that url() inside a string, which CSS ignores, counts as well.
function hasForeignUrl(value) {
  return lower(value).split('url(').slice(1).some((rest) => !/^\s*["']?\s*#/.test(rest));
}

// --- Is this CSS safe? ---

const MAX_NESTING = 100;
const FETCHING_FUNCTIONS = new Set(['src', 'image', 'image-set']);
const CLOSERS = { '(': ')', '[': ']', '{': '}', function: ')' };
const OUTSIDE = { closer: '', name: '', inFontFace: false, inAttr: false };
// Commons lets a sloppy style attribute through, unless its text has one of these: something that
// could hide a url(), or that has let CSS run code or follow links in some browser.
const RISKY_TEXT = ['\\', '/*', '\ufffd', 'expression', 'accelerator:', '-o-link:', '-o-link-source:', '-o-replace:', 'url(', 'src(', 'image(', 'image-set('];

// Says why Commons would refuse some CSS, or null. `place` is where it stands: 'sheet' (a style
// element), 'declarations' (a style attribute) or 'value' (an attribute such as fill).
function cssProblem(css, place) {
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(css)) return 'it contains a control character';
  const isSheet = place === 'sheet';
  const nextState = isSheet ? sheetState : declarationState;
  const scanner = new CssScanner(css);
  const open = [];
  let state = 'start';
  let atRule = '';
  let fault = null; // the first syntax error
  let unclosed = false;
  let asksForUrl = false;

  for (let token = scanner.next(); token; token = scanner.next()) {
    const { type } = token;
    const inside = open.at(-1) ?? OUTSIDE;
    const danger = tokenDanger(token, inside, isSheet);
    if (danger) return danger;
    fault ??= token.error;
    unclosed ||= Boolean(token.unclosed);
    asksForUrl ||= inside.inAttr && type === 'name' && token.value === 'url';
    if (!open.length) state = nextState(state, type);

    if (type === 'at') atRule = token.value;
    if (type in CLOSERS) {
      open.push({
        closer: CLOSERS[type],
        name: token.value,
        inFontFace: inside.inFontFace || (isSheet && type === '{' && atRule === 'font-face'),
        inAttr: inside.inAttr || token.value === 'attr',
      });
      if (open.length > MAX_NESTING) fault ??= `brackets are nested more than ${MAX_NESTING} deep`;
    } else if (type === inside.closer) {
      open.pop();
      if (isSheet && type === '}' && !open.length) state = 'start';
    } else if (type === ')' || type === ']' || type === '}') {
      fault ??= `there is a "${type}" too many`;
    } else if (type === 'html-comment' && open.length) {
      fault ??= '"<!--" or "-->" stands inside a rule';
    }
    if (type === '{' || type === '}' || type === ';') atRule = '';
    if (isSheet && fault) return fault;
  }

  if (open.length) {
    unclosed = true;
    fault ??= `a "${open.at(-1).closer}" is missing`;
  }
  if (isSheet && state !== 'start') fault ??= 'the last rule is cut short';
  if (!isSheet && (state === 'name' || state === 'broken')) fault ??= 'it is not a list of "name: value" pairs';
  if (isSheet) return fault;
  if (place === 'value') return unclosed ? 'a string, comment or bracket is not closed' : null;
  return fault && (asksForUrl || looksRisky(css)) ? `Commons cannot be sure that it is safe, because ${fault}` : null;
}

function looksRisky(css) {
  const text = lower(css);
  return RISKY_TEXT.some((part) => text.includes(part)) || /&#?\w+;/.test(text);
}

function tokenDanger({ type, value }, inside, isSheet) {
  if (type === 'url' || (type === 'string' && inside.name === 'url')) {
    if (value === null) return 'it contains a url() that is not valid';
    if (value.startsWith('#')) return null;
    if (inside.inFontFace && /^data:(font\/|;base64,)/i.test(value)) return null;
    return `url(${shorten(value)}) is not in the file. Only url(#name) is accepted, and embedded fonts in @font-face`;
  }
  if (type === 'function' && FETCHING_FUNCTIONS.has(value)) return `${value}() can load other files`;
  if (type === 'at' && isSheet) {
    if (value === 'import' || value === 'charset') return `@${value} is not accepted`;
    if (!/^[a-z-]+$/.test(value)) return `@${shorten(value)} is not a rule Commons knows`;
  }
  return null;
}

// Where we are, outside all brackets, after one more token. A rule of a stylesheet ends with its
// {} block, which cssProblem() sees; an at-rule can also end with a semicolon.
function sheetState(state, type) {
  if (type === 'space' || type === 'comment' || type === 'html-comment') return state;
  if (state === 'at' && type === ';') return 'start';
  if (state !== 'start') return state;
  return type === 'at' ? 'at' : 'rule';
}

// The same for a list of declarations: start, name, value, and back to start.
function declarationState(state, type) {
  if (type === 'space' || type === 'comment' || state === 'broken') return state;
  if (type === ';' && state !== 'name') return 'start';
  if (state === 'value') return 'value';
  if (state === 'start' && type === 'name') return 'name';
  return state === 'name' && type === ':' ? 'value' : 'broken';
}

// --- CSS tokens, after CSS Syntax Level 3 ---

const isNewline = (c) => c === 10 || c === 12 || c === 13;
const isSpace = (c) => c === 32 || c === 9 || isNewline(c);
const isDigit = (c) => c >= 48 && c <= 57;
const isHex = (c) => isDigit(c) || ((c | 32) >= 97 && (c | 32) <= 102);
const isNameStart = (c) => c >= 128 || c === 95 || ((c | 32) >= 97 && (c | 32) <= 122);
const isNamePart = (c) => isNameStart(c) || isDigit(c) || c === 45;
const [MINUS, BACKSLASH, OPEN, CLOSE] = [45, 92, 40, 41];

// next() returns { type, value, error, unclosed }, or null at the end. Types: space, comment,
// html-comment, string, url, function, name, at, hash, number, and any other character as itself.
// Names are in lower case with their escapes resolved, so \75RL( and url( look the same. `error`
// says what is wrong with the token; `unclosed`, that its end is missing.
class CssScanner {
  constructor(text) {
    this.text = text;
    this.at = 0;
  }

  code(offset = 0) { return this.text.charCodeAt(this.at + offset); } // NaN past the end

  next() {
    const { text } = this;
    if (this.at >= text.length) return null;
    const c = this.code();
    const char = text[this.at];
    if (isSpace(c)) { this.skipSpace(); return { type: 'space' }; }
    if (char === '/' && text[this.at + 1] === '*') return this.comment();
    if (char === '"' || char === "'") return this.string(c);
    if (this.startsNumber()) return this.number();
    const mark = char === '<' ? '<!--' : '-->';
    if ((char === '<' || char === '-') && text.startsWith(mark, this.at)) { this.at += mark.length; return { type: 'html-comment' }; }
    if (this.startsName()) return this.nameOrFunction();
    this.at++;
    if (char === '#' && (isNamePart(this.code()) || this.startsEscape())) { this.name(); return { type: 'hash' }; }
    if (char === '@' && this.startsName()) return { type: 'at', value: this.name() };
    return { type: char, error: char === '\\' ? 'a backslash escapes nothing' : null };
  }

  skipSpace() { while (isSpace(this.code())) this.at++; }

  comment() {
    const end = this.text.indexOf('*/', this.at + 2);
    this.at = end < 0 ? this.text.length : end + 2;
    return end < 0 ? { type: 'comment', error: 'a comment is not closed', unclosed: true } : { type: 'comment' };
  }

  // A backslash at the very end counts as a mistake here, although CSS lets it pass.
  startsEscape(offset = 0) {
    return this.code(offset) === BACKSLASH && this.at + offset + 1 < this.text.length && !isNewline(this.code(offset + 1));
  }

  startsName() {
    if (this.code() !== MINUS) return isNameStart(this.code()) || this.startsEscape();
    return this.code(1) === MINUS || isNameStart(this.code(1)) || this.startsEscape(1);
  }

  startsNumber() {
    const sign = this.text[this.at] === '+' || this.code() === MINUS ? 1 : 0;
    return isDigit(this.code(sign)) || (this.text[this.at + sign] === '.' && isDigit(this.code(sign + 1)));
  }

  escape() {
    this.at++;
    const start = this.at;
    while (this.at < start + 6 && isHex(this.code())) this.at++;
    if (this.at === start) {
      const char = String.fromCodePoint(this.text.codePointAt(start));
      this.at += char.length;
      return char;
    }
    const value = parseInt(this.text.slice(start, this.at), 16);
    if (isSpace(this.code())) this.skipOneSpace();
    const isCharacter = value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff);
    return isCharacter ? String.fromCodePoint(value) : '\ufffd';
  }

  // A carriage return and the line feed after it are one line break.
  skipOneSpace() { this.at += this.code() === 13 && this.code(1) === 10 ? 2 : 1; }

  // Everything from here on that `isPart` accepts, with escapes resolved.
  run(isPart) {
    let value = '';
    for (;;) {
      const start = this.at;
      while (isPart(this.code())) this.at++;
      value += this.text.slice(start, this.at);
      if (!this.startsEscape()) return value;
      value += this.escape();
    }
  }

  name() { return lower(this.run(isNamePart)); }

  // The unit belongs to the number: 1url(x) is not a url().
  number() {
    const digits = () => { while (isDigit(this.code())) this.at++; };
    if (!isDigit(this.code())) this.at++;
    digits();
    if (this.text[this.at] === '.' && isDigit(this.code(1))) { this.at++; digits(); }
    const sign = this.text[this.at + 1] === '+' || this.code(1) === MINUS ? 2 : 1;
    if ((this.code() | 32) === 101 && isDigit(this.code(sign))) { this.at += sign; digits(); }
    if (this.startsName()) this.name();
    else if (this.text[this.at] === '%') this.at++;
    return { type: 'number' };
  }

  string(quote) {
    this.at++;
    const isPart = (c) => c >= 0 && c !== quote && c !== BACKSLASH && !isNewline(c);
    let value = '';
    for (;;) {
      value += this.run(isPart);
      if (this.code() === quote) { this.at++; return { type: 'string', value }; }
      if (this.code() !== BACKSLASH || this.at + 1 >= this.text.length) break;
      this.at++; // an escaped line break continues the string
      this.skipOneSpace();
    }
    const atEnd = !isNewline(this.code());
    if (atEnd) this.at = this.text.length;
    return { type: 'string', value, error: atEnd ? 'a string is not closed' : 'a string contains a line break', unclosed: true };
  }

  nameOrFunction() {
    const value = this.name();
    if (this.code() !== OPEN) return { type: 'name', value };
    this.at++;
    if (value !== 'url') return { type: 'function', value };
    const start = this.at;
    this.skipSpace();
    const next = this.text[this.at];
    if (next !== '"' && next !== "'") return this.bareUrl();
    this.at = start;
    return { type: 'function', value };
  }

  bareUrl() {
    const isPart = (c) => c > 32 && c !== 34 && c !== 39 && c !== OPEN && c !== CLOSE && c !== BACKSLASH;
    const value = this.run(isPart);
    this.skipSpace();
    if (this.at >= this.text.length) return { type: 'url', value, error: 'a url( is not closed', unclosed: true };
    if (this.code() === CLOSE) { this.at++; return { type: 'url', value }; }
    // Not a valid address: skip to where it ends, over any escaped bracket.
    while (this.at < this.text.length && this.code() !== CLOSE) this.at += this.startsEscape() ? 2 : 1;
    this.at++;
    return { type: 'url', value: null };
  }
}
