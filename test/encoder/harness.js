// Runs a drawing twice: as the author wrote it (a standalone SVG document) and after encoding
// (an HTML document built as docs/PUBLISHING.md describes). Both are sandboxed and get the same
// events, so their traces can be compared.

const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'";

// Drawings report with log(...). `steps` runs in the drawing's own document after load.
const PRELUDE = `window.__log = []; window.log = (...a) => __log.push(a.map(String).join(' '));
window.addEventListener('error', (e) => __log.push('error: ' + e.message));
window.fire = (id, type, init) => {
  const target = id === 'root' ? document.querySelector('svg') : document.getElementById(id);
  const Kind = /^key/.test(type) ? KeyboardEvent : /^(click|mouse)/.test(type) ? MouseEvent : Event;
  const e = new Kind(type, { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(e);
  log('->', type, e.defaultPrevented ? 'prevented' : 'allowed');
};`;
const finish = (steps) => `window.addEventListener('load', () => setTimeout(() => { try { ${steps} } catch (e) { log('step error: ' + e.message); }
  setTimeout(() => window.parent.postMessage({ trace: __log }, '*'), 60); }, 60));`;

function trace(blob) {
  return new Promise((resolve) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.width = 400;
    frame.height = 300;
    const url = URL.createObjectURL(blob);
    const end = (value) => { clearTimeout(timer); removeEventListener('message', onMessage); frame.remove(); URL.revokeObjectURL(url); resolve(value); };
    const onMessage = (e) => { if (e.source === frame.contentWindow && e.data?.trace) end(e.data.trace); };
    const timer = setTimeout(() => end(['timeout']), 4000);
    addEventListener('message', onMessage);
    frame.src = url;
    document.body.append(frame);
  });
}

export function runOriginal(svgText, steps = '') {
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  const script = (code) => {
    const el = doc.createElementNS('http://www.w3.org/2000/svg', 'script');
    el.textContent = code;
    return el;
  };
  doc.documentElement.prepend(script(PRELUDE));
  doc.documentElement.append(script(finish(steps)));
  return trace(new Blob([new XMLSerializer().serializeToString(doc)], { type: 'image/svg+xml' }));
}

export function runEncoded(svgText, steps = '') {
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  const block = doc.querySelector('metadata[data-isvg-version]');
  const code = block.textContent;
  block.remove();
  const inline = (js) => `<script>${js.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--')}</script>`;
  const runtime = `window.isvg = { root: document.querySelector('svg'), reducedMotion: false,
    on(target, type, fn) { for (const el of typeof target === 'string' ? this.root.querySelectorAll(target) : [target]) el.addEventListener(type, fn); } };`;
  return trace(new Blob([`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}"><body>`,
    new XMLSerializer().serializeToString(doc.documentElement), inline(PRELUDE), inline(runtime), inline(code), inline(finish(steps))], { type: 'text/html' }));
}
