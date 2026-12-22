// Reads the stored behaviour block (docs/PUBLISHING.md) and rebuilds the drawing as a running
// HTML document. Loaded only when a file actually has a block, so ordinary files never pay.

import { fitRoot } from './live.js';

export const VERSION = '1';
export const MAX_CODE_BYTES = 256 * 1024;

const SVG_NS = 'http://www.w3.org/2000/svg';
const HTML_NS = 'http://www.w3.org/1999/xhtml';
const MATH_NS = 'http://www.w3.org/1998/Math/MathML';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';

const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
  + "img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'";

const isBlock = (el) => el.namespaceURI === SVG_NS && el.localName === 'metadata' && el.hasAttribute('data-isvg-version');

// Everything about the block that can be checked synchronously: all but the hash.
function parse(svgText) {
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  const root = doc.documentElement;
  if (doc.querySelector('parsererror')) throw new Error('the file is not well-formed XML');
  if (root.localName !== 'svg' || root.namespaceURI !== SVG_NS) throw new Error('the file is not an SVG');
  const blocks = Array.from(doc.getElementsByTagNameNS(SVG_NS, 'metadata')).filter(isBlock);
  if (!blocks.length) return { root, block: null };
  if (blocks.length > 1) throw new Error('the file has more than one behaviour block');
  const el = blocks[0];
  const version = el.getAttribute('data-isvg-version');
  if (version !== VERSION) throw new Error(`unsupported behaviour version "${version}"`);
  const autoplay = el.getAttribute('data-isvg-autoplay') ?? 'tour';
  if (autoplay !== 'self' && autoplay !== 'tour') throw new Error(`unknown autoplay value "${autoplay}"`);
  if (el.childElementCount) throw new Error('the behaviour block must contain only text');
  const code = el.textContent;
  if (new TextEncoder().encode(code).length > MAX_CODE_BYTES) throw new Error('the code is larger than 256 KiB');
  const sha256 = el.getAttribute('data-isvg-sha256') ?? '';
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error('the data-isvg-sha256 attribute is missing or malformed');
  return { root, block: { code, autoplay, sha256 } };
}

export async function readBehaviour(svgText) {
  const { block } = parse(svgText);
  if (!block) return null;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(block.code));
  const actual = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  if (actual !== block.sha256) throw new Error('the code does not match its sha256');
  return block;
}

// ---- XML tree -> HTML markup ---------------------------------------------------------------
// XMLSerializer output is not safe to feed to an HTML parser: `<!-->` closes a comment at once,
// a CDATA section inside foreignObject is a bogus comment ending at the first `>`, and prefixed
// names (<svg:rect>) become unknown elements. So the markup is written here, node by node.

// Elements that run or load something, or that the HTML parser would read as raw text.
const DROP = new Set(['script', 'iframe', 'object', 'embed', 'applet', 'frame', 'frameset', 'base', 'meta', 'link', 'head',
  'template', 'noscript', 'noembed', 'noframes', 'xmp', 'plaintext']);
// HTML names that would end the <svg> early if they appeared directly inside it. They draw
// nothing in an SVG, so leaving them out changes nothing.
const BREAKOUT = new Set(('b big blockquote body br center code dd div dl dt em embed h1 h2 h3 h4 h5 h6 head hr i img li '
  + 'listing menu meta nobr ol p pre ruby s small span strong strike sub sup table tt u ul var').split(' '));
const VOID = new Set('area br col hr img input param source track wbr'.split(' '));
const RESTORE = 'data-isvg-attrs';

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\r': '&#13;' };
const escape = (s) => s.replace(/[&<>"\r]/g, (c) => ESCAPES[c]);

// Does the HTML parser keep this attribute name on an SVG element? It lowercases all but the
// names it knows (viewBox, gradientUnits...). Asked of the parser itself rather than a table.
const kept = new Map();
function keepsCase(name) {
  if (name === name.toLowerCase()) return true;
  if (!kept.has(name)) {
    const probe = new DOMParser().parseFromString(`<svg ${name}="">`, 'text/html').querySelector('svg');
    kept.set(name, probe.hasAttribute(name));
  }
  return kept.get(name);
}

function attributes(el) {
  let out = '';
  const restore = []; // set again at run time: HTML markup cannot express them
  for (const { namespaceURI: ns, localName, name, value } of el.attributes) {
    if (ns === XMLNS_NS) continue;
    const lower = localName.toLowerCase();
    if (lower.startsWith('on') || name.toLowerCase().startsWith('on')) continue; // code outside the block
    if (lower === 'srcdoc' || lower === RESTORE) continue;
    if (/(^|;)javascript:/i.test(value.replace(/[\0- ]+/g, ''))) continue;
    // <font color> is the one SVG name whose attributes decide whether it ends the <svg>.
    if (el.localName.toLowerCase() === 'font' && /^(color|face|size)$/.test(lower) && el.namespaceURI !== HTML_NS) continue;
    const known = ns === XLINK_NS ? `xlink:${localName}` : ns === XML_NS ? `xml:${localName}` : name;
    if (el.namespaceURI !== HTML_NS && ((ns && ns !== XLINK_NS && ns !== XML_NS) || !keepsCase(known))) restore.push([ns, name, value]);
    else out += ` ${known}="${escape(value)}"`;
  }
  return restore.length ? `${out} ${RESTORE}="${escape(JSON.stringify(restore))}"` : out;
}

// `inHtml`: the parser is inside a foreignObject, where XHTML content is allowed.
function markup(node, inHtml) {
  if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) return escape(node.data);
  if (node.nodeType !== Node.ELEMENT_NODE) return ''; // comments, processing instructions
  const ns = node.namespaceURI;
  if (isBlock(node)) return '';
  const isHtml = ns === HTML_NS;
  const lower = node.localName.toLowerCase();
  if (DROP.has(lower)) return '';
  if (isHtml ? !inHtml : BREAKOUT.has(lower)) return '';
  let name = isHtml || ns === SVG_NS || ns === MATH_NS ? node.localName : node.nodeName;
  if (isHtml && (lower === 'html' || lower === 'body')) name = 'div';
  const open = `<${name}${attributes(node)}>`;
  if (isHtml && VOID.has(lower)) return open;
  let inner;
  if (isHtml && lower === 'style') inner = node.textContent.replace(/<\//g, '<\\/'); // raw text in HTML
  else if (!isHtml && (lower === 'title' || lower === 'desc')) inner = escape(node.textContent); // parsed as HTML content
  else {
    const inside = lower === 'foreignobject' || (inHtml && !(lower === 'svg' && ns === SVG_NS));
    inner = Array.from(node.childNodes, (c) => markup(c, inside)).join('');
    if (isHtml && (lower === 'pre' || lower === 'textarea')) inner = `\n${inner}`; // the parser eats one
  }
  return `${open}${inner}</${name}>`;
}

// ---- The running document ------------------------------------------------------------------

// Runs first: defines `isvg`, and puts back the attributes HTML markup could not carry.
// `isvg.bound` lets the demo tour find what `isvg.on` made interactive.
function runtime() {
  // CSP does not govern WebRTC (Chrome 159 ignores `webrtc 'block'`). Removing it stops direct
  // use only: code that builds a nested srcdoc frame gets a fresh copy.
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCIceGatherer', 'WebTransport']) delete window[name];
  const root = document.querySelector('body > svg');
  for (const el of [root, ...root.querySelectorAll('[data-isvg-attrs]')]) {
    for (const [ns, name, value] of JSON.parse(el.getAttribute('data-isvg-attrs') || '[]')) el.setAttributeNS(ns, name, value);
    el.removeAttribute('data-isvg-attrs');
  }
  const bound = [];
  window.isvg = {
    root,
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
    on(target, type, fn) {
      for (const el of typeof target === 'string' ? root.querySelectorAll(target) : [target]) {
        el.addEventListener(type, fn);
        bound.push([el, type]);
      }
    },
  };
  Object.defineProperty(window.isvg, 'bound', { value: bound });
  // Leaving this document is network access, so links out are inert. In a srcdoc frame #fragment
  // links resolve against the page's URL and would leave too, so they are followed by hand.
  addEventListener('click', (e) => {
    const a = e.target.closest?.('a');
    const href = a && (a.getAttribute('href') ?? a.getAttribute('xlink:href'));
    if (!href || e.defaultPrevented) return;
    e.preventDefault();
    if (href.trim().startsWith('#')) location.hash = href.trim();
  });
}

// Code travels as a JSON string and runs from a script element made at run time: `</script` and
// `<!--` never reach the HTML parser, and the code itself is not rewritten by a single character.
const scriptFor = (code) => `<script>{const s=document.createElement('script');`
  + `s.textContent=${JSON.stringify(code).replace(/</g, '\\u003c')};document.body.append(s)}</script>`;

// Check the block with readBehaviour() first: this one is synchronous and cannot verify sha256.
// `demoSource` is the source of a classic script that runs last, unless the block says the code
// animates by itself.
export function buildDocument(svgText, { fit = true, demoSource = '' } = {}) {
  const { root, block } = parse(svgText);
  if (!block) throw new Error('the file has no behaviour block');
  if (fit) fitRoot(root);
  // A standalone SVG without a size fills its frame; an inline one would not.
  for (const side of ['width', 'height']) if (!root.hasAttribute(side)) root.setAttribute(side, '100%');
  return `<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="${CSP}"><meta charset="utf-8">`
    + '</head><body>'
    // After the drawing, so that styleSheets[0] is still the drawing's own.
    + `${markup(root, false)}<style>html,body{margin:0;height:100%}body>svg{display:block}</style><script>(${runtime})()</script>${scriptFor(block.code)}`
    + `${demoSource && block.autoplay !== 'self' ? scriptFor(demoSource) : ''}</body></html>`;
}

// A frame's own CSP cannot stop it from navigating itself (`location = 'https://…?data'`). The
// page around it can: call this on any page before it frames a built document (with `srcdoc`, never
// a blob: URL, which would carry the page's origin into a new tab). It also blocks
// other navigations of frames on that page, and cannot be undone until the page reloads.
export function confineFrames() {
  if (document.querySelector('meta[data-isvg-confine]')) return;
  const meta = document.createElement('meta');
  meta.httpEquiv = 'Content-Security-Policy';
  meta.content = 'frame-src blob:'; // blob: for ordinary files, which run from one inside their sandbox; srcdoc needs none
  meta.dataset.isvgConfine = '';
  document.head.append(meta);
}

// Loads a built document into `frame` once the page has laid the frame out. A srcdoc document can
// otherwise run its code before it has any layout, and every getBBox() then answers 0.
export function loadWhenLaidOut(frame, html) {
  let started = false;
  // The empty document that comes first is not the drawing: hide its load event from the caller.
  frame.addEventListener('load', (e) => { if (!started) e.stopImmediatePropagation(); });
  new ResizeObserver((entries, observer) => {
    if (!entries[0].contentRect.width) return;
    observer.disconnect();
    started = true;
    frame.srcdoc = html;
  }).observe(frame);
}
