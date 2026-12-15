// Runs a Commons SVG live, isolated from the page.
//
// The bytes are fetched (Commons sends Access-Control-Allow-Origin: *) and wrapped in a
// Blob of type image/svg+xml. Loaded in <iframe sandbox="allow-scripts"> the SVG becomes its
// own document: its <script>, SMIL and CSS run, Commons' CSP header (which would forbid
// scripts and framing) does not travel with the bytes, and without allow-same-origin the
// frame gets an opaque origin, so uploaded code cannot reach this page or its storage.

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

// "fit" makes the drawing scale to its frame: many files declare a fixed pixel size.
// Scripts that read the root's width attribute still see a number for the viewBox.
function fitted(text) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = doc.documentElement;
  if (doc.querySelector('parsererror') || svg.localName !== 'svg') return text;
  const w = parseFloat(svg.getAttribute('width'));
  const h = parseFloat(svg.getAttribute('height'));
  if (!svg.hasAttribute('viewBox') && w > 0 && h > 0) svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  if (!svg.hasAttribute('viewBox')) return text;
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', '100%');
  return new XMLSerializer().serializeToString(doc);
}

// Returns { frame, kind, dispose }. The caller inserts the frame and calls dispose() to stop it.
export async function liveFrame(url, { fit = true, interactive = true, title = '' } = {}) {
  const text = await fetchSvg(url);
  const blobUrl = URL.createObjectURL(new Blob([fit ? fitted(text) : text], { type: 'image/svg+xml' }));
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
