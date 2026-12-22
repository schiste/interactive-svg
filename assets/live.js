// Runs a Commons SVG live, isolated from the page.
//
// The bytes are fetched (Commons sends Access-Control-Allow-Origin: *) and wrapped in a
// Blob of type image/svg+xml inside an <iframe sandbox="allow-scripts">. There the SVG becomes
// its own document: its <script>, SMIL and CSS run, Commons' CSP header (which would forbid
// scripts and framing) does not travel with the bytes, and without allow-same-origin the
// frame gets an opaque origin, so uploaded code cannot reach this page or its storage.
//
// A file may instead store its code in an inert block (docs/PUBLISHING.md). That code runs by
// itself only if approved.json lists the SHA-1 of the fetched bytes.

import { demoTour } from './demo.js';

// Every behaviour block has this attribute; behaviour.js, loaded on demand, does the real parsing.
const BLOCK_HINT = 'data-isvg-version';

const fileCache = new Map();

// { text, bytes }: the bytes are kept only when the text may hold a behaviour block.
function fetchFile(url) {
  if (!fileCache.has(url)) {
    const p = fetch(url).then(async (r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const bytes = await r.arrayBuffer();
      const text = new TextDecoder().decode(bytes); // as r.text() does
      return { text, bytes: text.includes(BLOCK_HINT) ? bytes : null };
    });
    p.catch(() => fileCache.delete(url));
    fileCache.set(url, p);
  }
  return fileCache.get(url);
}

export const fetchSvg = (url) => fetchFile(url).then((f) => f.text);

// ---- Stored code ---------------------------------------------------------------------------

// Loaded once, and only when some file has a block. Revalidated, so that a withdrawn approval
// does not linger in the browser cache.
let approvedPromise = null;
function loadApproved() {
  approvedPromise ??= fetch(new URL('../approved.json', import.meta.url), { cache: 'no-cache' }).then(async (r) => {
    if (!r.ok) throw new Error(`approved.json ${r.status}`);
    const a = await r.json();
    if (a.version !== 1 || typeof a.files !== 'object') throw new Error('approved.json malformed');
    return a.files;
  });
  approvedPromise.catch(() => { approvedPromise = null; });
  return approvedPromise;
}

// The name comes from the URL the bytes came from, not from what a caller says it is showing.
async function isApproved(url, bytes) {
  const file = decodeURIComponent(new URL(url, location.href).pathname.split('/').pop());
  const name = file.replace(/_/g, ' ').replace(/\.svg$/i, '');
  const [files, digest] = await Promise.all([loadApproved(), crypto.subtle.digest('SHA-1', bytes)]);
  const sha1 = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return Object.hasOwn(files, name) && Array.isArray(files[name]) && files[name].includes(sha1);
}

// Returns null when the file has no block after all; otherwise the state for the caller, plus
// how to load the running document when its code may run.
async function readStored(url, { text, bytes }, { fit, demo, runCode }) {
  const behaviour = await import('./behaviour.js');
  try {
    if (!await behaviour.readBehaviour(text)) return null;
    // Unreadable approvals mean "not approved", never "run it".
    const approved = await isApproved(url, bytes).catch((err) => { console.warn(err); return false; });
    if (!approved && !runCode) return { state: { approved, running: false, error: null } };
    const html = behaviour.buildDocument(text, { fit, demoSource: demo ? demoSource() : '' });
    behaviour.confineFrames();
    return { state: { approved, running: true, error: null }, load: (frame) => behaviour.loadWhenLaidOut(frame, html) };
  } catch (err) {
    return { state: { approved: false, running: false, error: err.message } };
  }
}

// Drops XML comments, but not text that merely looks like one inside a CDATA section.
const withoutComments = (text) => text.replace(/<!\[CDATA\[[^]*?\]\]>|<!--[^]*?-->/g, (m) => (m.startsWith('<!--') ? '' : m));

// What makes the file move: used for the badges and the filter.
export function classify(source) {
  const text = withoutComments(source);
  if (/<script[\s>]/i.test(text) || /\son(click|load|mouse\w+|key\w+|pointer\w+)\s*=/i.test(text)) return 'script';
  if (/<(animate|animateTransform|animateMotion|set)[\s>]/i.test(text)) return 'smil';
  if (/:hover|:target|:focus|@keyframes/i.test(text)) return 'css';
  return 'static';
}

const DEMO_STEP_MS = 1800;
const DEMO_MAX_TARGETS = 12;
const SVG_NS = 'http://www.w3.org/2000/svg';

// Starts after the file's own load handlers, so it sees the drawing as its scripts left it.
const demoSource = () => `addEventListener('load', () => setTimeout(() => (${demoTour})(${DEMO_STEP_MS}, ${DEMO_MAX_TARGETS}), 600));`;

// A length in CSS pixels, or NaN for one that depends on the surroundings (%, em).
const PIXELS = { '': 1, px: 1, pt: 4 / 3, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6 };
function pixels(length) {
  const [, number, unit] = /^\s*([+-]?[\d.]+(?:e[+-]?\d+)?)([a-z]*)\s*$/i.exec(length ?? '') ?? [];
  return Number(number) * PIXELS[unit?.toLowerCase()];
}

// Makes a drawing of a fixed size scale to its frame. Without a viewBox its content is laid out
// in pixels, whatever unit the size is given in.
export function fitRoot(svg) {
  const w = pixels(svg.getAttribute('width'));
  const h = pixels(svg.getAttribute('height'));
  if (!svg.hasAttribute('viewBox') && w > 0 && h > 0) svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  if (svg.hasAttribute('viewBox')) {
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', '100%');
  }
}

// Prepares the copy that runs. "fit" makes the drawing scale to its frame (many files declare
// a fixed pixel size; scripts reading the root's width still get a number via the viewBox).
// "demo" appends the tour from demo.js, which runs inside the drawing's own document.
function prepare(text, { fit, demo }) {
  if (!fit && !demo) return text;
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = doc.documentElement;
  if (doc.querySelector('parsererror') || svg.localName !== 'svg') return text;
  if (fit) fitRoot(svg);
  if (demo) {
    const script = doc.createElementNS(SVG_NS, 'script');
    script.textContent = demoSource();
    svg.append(script);
  }
  return new XMLSerializer().serializeToString(doc);
}

// The drawing as an image: no code, inside or outside the block, runs in an <img>.
function stillImage(url, { fit, title }) {
  const img = document.createElement('img');
  img.className = 'live-frame';
  img.alt = title;
  if (!fit) img.style.cssText = 'inset: 0 auto auto 0; width: auto; height: auto';
  img.src = url;
  return img;
}

// Loads an SVG document into a sandboxed frame. Its blob: URL is made inside the sandbox, where
// the origin is opaque. One made by this page would carry the site's origin, so opening the frame
// in a new tab would run the drawing's code outside the sandbox, next to a signed-in session.
// What the drawing posts to its parent is passed on. (A data: URL would need no inner frame, but
// Chrome refuses those over 2 MB and loads them slowly.)
export function loadIsolated(frame, svgText) {
  const code = `const f = document.createElement('iframe');
    f.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0';
    f.src = URL.createObjectURL(new Blob([${JSON.stringify(svgText).replace(/</g, '\\u003c')}], { type: 'image/svg+xml' }));
    addEventListener('message', (e) => { if (e.source === f.contentWindow) parent.postMessage(e.data, '*'); });
    document.body.append(f);`;
  frame.srcdoc = `<!DOCTYPE html><body><script>${code}</script>`;
}

// Returns { frame, kind, stored, dispose }. The caller inserts the frame and calls dispose() to
// stop it. `stored` is null for a file without a behaviour block; otherwise
// { approved, running, error }, and when not running `frame` is a still image. `error` says why
// an invalid block was refused. `runCode` runs a valid block that is not approved: pass it only
// on the reader's explicit request.
// The frame posts { isvgDemo: 'playing' | 'stopped' | 'none', targets } as the tour changes state.
export async function liveFrame(url, { fit = true, demo = true, interactive = true, title = '', runCode = false } = {}) {
  const file = await fetchFile(url);
  const stored = file.bytes && await readStored(url, file, { fit, demo, runCode });
  if (stored && !stored.state.running) {
    const frame = stillImage(url, { fit, title });
    return { frame, kind: 'script', stored: stored.state, dispose: () => frame.remove() };
  }
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.title = title;
  frame.className = 'live-frame';
  if (!interactive) frame.tabIndex = -1;
  if (stored) stored.load(frame);
  else loadIsolated(frame, prepare(file.text, { fit, demo }));
  return {
    frame,
    kind: stored ? 'script' : classify(file.text),
    stored: stored ? stored.state : null,
    dispose: () => frame.remove(),
  };
}
