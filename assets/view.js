import { loadCatalog, loadDetails, viewUrl } from './commons.js';
import { liveFrame } from './live.js';
import { cardElement, KIND_LABEL } from './card.js';

const $ = (id) => document.getElementById(id);
const canHover = matchMedia('(hover: hover)').matches;
const KIND_TEXT = {
  script: 'Scripted: click, hover or type inside the drawing.',
  smil: 'SMIL animation: some parts play by themselves, others start when clicked or hovered.',
  css: canHover ? 'Hover its parts to reveal what they highlight.' : 'Touch its parts to reveal what they highlight.',
  static: 'No interactive markup detected.',
};

// The demo tour inside the frame reports its state (see assets/demo.js).
function tourState(kind, { isvgDemo, targets, spin }) {
  const slide = canHover ? 'move the pointer left and right over it' : 'tap across it, from left to right,';
  if (spin && isvgDemo === 'playing') return `Playing through its ${targets} views. To take over, ${slide.replace(/,$/, '')}.`;
  if (spin && isvgDemo === 'stopped') return `Your turn: ${slide} to step through its views.`;
  if (isvgDemo === 'playing') return `Playing a demo of its ${targets === 1 ? 'interactive part' : `${targets} interactive parts`}. To take over, ${canHover ? 'move the pointer over the drawing' : 'touch the drawing'}.`;
  if (isvgDemo === 'stopped') return `Your turn: ${KIND_TEXT[kind].charAt(0).toLowerCase()}${KIND_TEXT[kind].slice(1)}`;
  return KIND_TEXT[kind];
}

const name = new URLSearchParams(location.search).get('file') || '';
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
let handle = null;
let mounts = 0; // Restart pressed twice quickly: only the latest copy may stay
let fit = true;
let runCode = false; // set only by the reader's click on "Run code"

// state: 'starting' | 'playing' (the demo tour runs) | 'stopped' (the reader's turn) | 'error'
function setStatus(state, text) {
  $('status').dataset.state = state;
  $('kind').textContent = text;
}

async function mount(file) {
  const turn = ++mounts;
  handle?.dispose();
  handle = null;
  $('stage').classList.remove('is-live');
  setStatus('starting', 'Starting the drawing.');
  let started;
  try {
    // Under reduced motion the tour does not play by itself; the drawing waits for the reader.
    started = await liveFrame(file.url, { fit, demo: !reducedMotion, title: file.name, runCode });
  } catch (err) {
    console.error(err);
    if (turn === mounts) setStatus('error', 'The drawing could not load, so this is a still picture. Press Restart to try again.');
    return;
  }
  if (turn !== mounts) return started.dispose();
  handle = started;
  const { kind, frame, stored } = handle;
  frame.addEventListener('load', () => {
    $('stage').classList.add('is-live');
    performance.mark('isvg:live');
  }, { once: true });
  $('stage').append(frame);
  $('kind-name').textContent = KIND_LABEL[kind];
  $('run').hidden = !stored || stored.running || Boolean(stored.error);
  if (stored?.error) setStatus('error', `The code in this drawing cannot run: ${stored.error}.`);
  else if (!$('run').hidden) setStatus('stopped', 'The code in this drawing has not been reviewed. If you run it, it stays isolated from this page, but it could contact another server and reveal your IP address and what you do in the drawing.');
  else setStatus('stopped', KIND_TEXT[kind]);
  onmessage = (e) => {
    // The drawing may post anything: only known states and a real number reach the page.
    if (e.source !== frame.contentWindow || !['playing', 'stopped', 'none'].includes(e.data?.isvgDemo)) return;
    if (!Number.isSafeInteger(e.data.targets)) return;
    setStatus(e.data.isvgDemo === 'playing' ? 'playing' : 'stopped', tourState(kind, e.data));
  };
}

function describe(file, files) {
  document.title = `${file.name} · Interactive SVG`;
  $('title').textContent = file.name;
  $('title').classList.toggle('long', file.name.length > 60);
  $('description').textContent = file.description || '…';
  $('artist').textContent = file.artist || 'Named on Commons';
  const lic = $('license');
  lic.textContent = file.license || 'See Commons';
  lic.href = file.licenseUrl || file.page;
  $('commons').href = file.page;
  $('raw').href = file.url;
  $('kind-name').textContent = KIND_LABEL[file.kind] || '…';
  $('collections').replaceChildren(...file.collections.flatMap((c, i) => {
    const a = document.createElement('a');
    a.href = collectionUrl(c);
    a.textContent = c;
    return i ? [', ', a] : [a];
  }));
  $('dims').textContent = `${file.width} × ${file.height}, ${(file.size / 1024).toFixed(0)} KB`;
  document.querySelector('.detail').style.setProperty('--ratio', `${file.width} / ${file.height}`);
  $('stage').style.backgroundImage = `url("${file.thumb}")`;
  // A very wide drawing gets the whole page width, with its description below.
  document.querySelector('.detail').classList.toggle('wide', file.width / file.height > 1.85);

  const i = files.indexOf(file);
  const prev = files[(i - 1 + files.length) % files.length];
  const next = files[(i + 1) % files.length];
  for (const [id, to] of [['prev', prev], ['next', next]]) {
    $(id).href = viewUrl(to);
    $(id).title = to.name;
    $(id).querySelector('span').textContent = to.name;
  }
  addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.target.closest?.('input, select, textarea, .actual')) return;
    if (e.key === 'ArrowLeft') location.href = viewUrl(prev);
    if (e.key === 'ArrowRight') location.href = viewUrl(next);
  });
}

function controls(file) {
  $('restart').addEventListener('click', () => mount(file));
  $('run').addEventListener('click', () => { runCode = true; $('restart').focus(); mount(file); });
  $('fit').addEventListener('click', (e) => {
    fit = !fit;
    e.currentTarget.textContent = fit ? 'Actual size' : 'Fit to stage';
    $('stage').classList.toggle('actual', !fit);
    mount(file);
  });
  $('fullscreen').hidden = !document.fullscreenEnabled;
  $('fullscreen').addEventListener('click', () => $('stage').requestFullscreen?.());
  $('copy').addEventListener('click', async (e) => {
    const button = e.currentTarget;
    try {
      await navigator.clipboard.writeText(location.href);
      button.textContent = 'Link copied';
      setTimeout(() => { button.textContent = 'Copy link'; }, 2000);
    } catch {
      prompt('Copy this link:', location.href);
    }
  });
}

// ---- Related drawings ------------------------------------------------------------------
const ROOT = 'Interactive SVG';
const MAX_RELATED = 8;
const collectionUrl = (c) => (c === ROOT ? './' : `./?${new URLSearchParams({ collection: c })}`);
const words = (f) => new Set(f.name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3 && w !== 'smil'));

// Same collection first. Most files are only in the root category, where shared title words
// say what is close, rare words more than common ones; kind and author break ties.
function related(file, files) {
  const home = file.collections.find((c) => c !== ROOT);
  const mine = words(file);
  const uses = new Map();
  for (const f of files) for (const w of words(f)) uses.set(w, (uses.get(w) || 0) + 1);
  const close = (f) => [...words(f)].filter((w) => mine.has(w)).reduce((sum, w) => sum + Math.log(files.length / uses.get(w)), 0);
  const score = (f) => close(f) * 4 + (f.kind === file.kind ? 2 : 0) + (f.artist === file.artist ? 1 : 0);
  const pool = files.filter((f) => f !== file && (!home || f.collections.includes(home)));
  const list = pool.map((f) => [score(f), f]).sort((a, b) => b[0] - a[0])
    .filter(([, f], i) => i < (home || close(f) ? MAX_RELATED : 4)).map(([, f]) => f);
  return { home, list, total: pool.length + 1 };
}

function showRelated(file, files) {
  const { home, list, total } = related(file, files);
  if (!list.length) return;
  $('related-title').textContent = home ? `More in ${home}` : 'Related drawings';
  $('related-all').textContent = home ? `See all ${total}` : `See all ${files.length} drawings`;
  $('related-all').href = collectionUrl(home || ROOT);
  $('related-grid').replaceChildren(...list.map((f) => cardElement(f)));
  $('related').hidden = false;
}

function notFound(title, text) {
  document.body.classList.add('missing');
  $('title').textContent = title;
  $('description').textContent = text;
}

try { $('back').href = `./${sessionStorage.getItem('isvg:gallery') || ''}`; } catch { /* storage unavailable */ }

try {
  const { files } = await loadCatalog();
  const file = files.find((f) => f.name === name);
  if (file) {
    describe(file, files);
    controls(file);
    // The description arrives in parallel with the drawing, never ahead of it.
    loadDetails([file])
      .catch(() => {})
      .then(() => { $('description').textContent = file.description || 'No description on Commons.'; });
    document.body.classList.remove('loading');
    await mount(file);
    const idle = window.requestIdleCallback || ((cb) => setTimeout(cb, 300));
    idle(() => showRelated(file, files)); // below the fold: never ahead of the drawing
  } else {
    notFound('Drawing not found', name
      ? `“${name}” is not in Category:Interactive SVG. It may have been renamed or removed on Commons.`
      : 'This link does not name a drawing. Go back to all drawings to pick one.');
  }
} catch (err) {
  notFound('Could not reach Wikimedia Commons', 'Check your connection, then reload the page.');
  console.error(err);
}
document.body.classList.remove('loading');
