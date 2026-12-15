// Runs a Commons SVG live, isolated from the page.
//
// The bytes are fetched (Commons sends Access-Control-Allow-Origin: *) and wrapped in a
// Blob of type image/svg+xml. Loaded in <iframe sandbox="allow-scripts"> the SVG becomes its
// own document: its <script>, SMIL and CSS run, Commons' CSP header (which would forbid
// scripts and framing) does not travel with the bytes, and without allow-same-origin the
// frame gets an opaque origin, so uploaded code cannot reach this page or its storage.

import { demoTour } from './demo.js';

const textCache = new Map();

export function fetchSvg(url) {
  if (!textCache.has(url)) {
    const p = fetch(url).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.text();
    });
    p.catch(() => textCache.delete(url));
    textCache.set(url, p);
  }
  return textCache.get(url);
}

// What makes the file move: used for the badges and the filter.
export function classify(text) {
  if (/<script[\s>]/i.test(text) || /\son(click|load|mouse\w+|key\w+|pointer\w+)\s*=/i.test(text)) return 'script';
  if (/<(animate|animateTransform|animateMotion|set)[\s>]/i.test(text)) return 'smil';
  if (/:hover|:target|:focus|@keyframes/i.test(text)) return 'css';
  return 'static';
}

const DEMO_STEP_MS = 1800;
const DEMO_MAX_TARGETS = 12;
const SVG_NS = 'http://www.w3.org/2000/svg';

// Prepares the copy that runs. "fit" makes the drawing scale to its frame (many files declare
// a fixed pixel size; scripts reading the root's width still get a number via the viewBox).
// "demo" appends the tour from demo.js, which runs inside the drawing's own document.
function prepare(text, { fit, demo }) {
  if (!fit && !demo) return text;
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = doc.documentElement;
  if (doc.querySelector('parsererror') || svg.localName !== 'svg') return text;
  if (fit) {
    const w = parseFloat(svg.getAttribute('width'));
    const h = parseFloat(svg.getAttribute('height'));
    if (!svg.hasAttribute('viewBox') && w > 0 && h > 0) svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    if (svg.hasAttribute('viewBox')) {
      svg.setAttribute('width', '100%');
      svg.setAttribute('height', '100%');
    }
  }
  if (demo) {
    const script = doc.createElementNS(SVG_NS, 'script');
    // Starts after the file's own load handlers, so it sees the drawing as its scripts left it.
    script.textContent = `addEventListener('load', () => setTimeout(() => (${demoTour})(${DEMO_STEP_MS}, ${DEMO_MAX_TARGETS}), 600));`;
    svg.append(script);
  }
  return new XMLSerializer().serializeToString(doc);
}

// Returns { frame, kind, dispose }. The caller inserts the frame and calls dispose() to stop it.
// The frame posts { isvgDemo: 'playing' | 'stopped' | 'none', targets } as the tour changes state.
export async function liveFrame(url, { fit = true, demo = true, interactive = true, title = '' } = {}) {
  const text = await fetchSvg(url);
  const blobUrl = URL.createObjectURL(new Blob([prepare(text, { fit, demo })], { type: 'image/svg+xml' }));
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.title = title;
  frame.className = 'live-frame';
  if (!interactive) frame.tabIndex = -1;
  frame.src = blobUrl;
  return {
    frame,
    kind: classify(text),
    dispose() {
      frame.remove();
      URL.revokeObjectURL(blobUrl);
    },
  };
}
