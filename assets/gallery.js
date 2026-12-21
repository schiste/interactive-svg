import { loadCatalog, loadDetails, viewUrl } from './commons.js';
import { liveFrame } from './live.js';

const grid = document.getElementById('grid');
const search = document.getElementById('search');
const chips = document.getElementById('chips');
const count = document.getElementById('count');
const KIND_LABEL = { script: 'Scripted', smil: 'Animated', css: 'Hover', static: 'Static' };

// ---- Live budget ---------------------------------------------------------------------
// Running every SVG at once would load 7 MB and dozens of scripts. Cards go live while
// they are on screen, and only up to a budget; the rest keep their Commons thumbnail.
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const MAX_LIVE = 8;
const MAX_AUTO_BYTES = 600 * 1024; // bigger files go live only on hover
const PREF_KEY = 'isvg:autoplay';
const live = new Map(); // card -> handle
const onScreen = new Set(); // cards currently in view, live or not

// Autoplay follows the reduced-motion setting until the visitor flips the toggle.
let autoplay = (() => {
  const saved = localStorage.getItem(PREF_KEY);
  return saved === null ? !reducedMotion : saved === 'on';
})();

// Decides whether a card that just became visible should start running.
function shouldGoLive(file, { hovered }) {
  if (file.still) return false; // stored code that may not run here: keep the thumbnail
  if (live.size >= MAX_LIVE) return false;
  if (hovered) return true;
  if (!autoplay) return false;
  return file.size <= MAX_AUTO_BYTES;
}

function wakeVisible() {
  for (const card of onScreen) {
    if (!card.hidden && shouldGoLive(card.file, { hovered: false })) goLive(card, card.file);
  }
}

const toggle = document.getElementById('autoplay');
function syncToggle() { toggle.setAttribute('aria-pressed', String(autoplay)); }
syncToggle();
toggle.addEventListener('click', () => {
  autoplay = !autoplay;
  localStorage.setItem(PREF_KEY, autoplay ? 'on' : 'off');
  syncToggle();
  if (autoplay) wakeVisible();
  else for (const card of [...live.keys()]) goStill(card);
});

async function goLive(card, file) {
  if (live.has(card)) return;
  live.set(card, null); // reserve the slot while fetching
  try {
    const handle = await liveFrame(file.url, { interactive: false, title: file.name });
    if (!live.has(card)) return handle.dispose(); // left the screen while loading
    if (handle.stored && !handle.stored.running) {
      file.still = true;
      live.delete(card);
      setKind(card, handle.kind);
      return wakeVisible(); // give the slot to another card
    }
    live.set(card, handle);
    card.querySelector('.stage').append(handle.frame);
    handle.frame.addEventListener('load', () => {
      card.classList.add('is-live');
      performance.mark('isvg:live'); // timing marks: read by bench/ and devtools
    }, { once: true });
    setKind(card, handle.kind);
  } catch {
    live.delete(card);
    card.classList.add('is-error');
  }
}

function goStill(card) {
  const handle = live.get(card);
  live.delete(card);
  card.classList.remove('is-live');
  handle?.dispose();
}

function setKind(card, kind) {
  card.dataset.kind = kind;
  const badge = card.querySelector('.badge');
  badge.textContent = KIND_LABEL[kind];
  badge.hidden = false;
}

const visible = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const card = e.target;
    if (e.isIntersecting) {
      onScreen.add(card);
      if (shouldGoLive(card.file, { hovered: false })) goLive(card, card.file);
    } else {
      onScreen.delete(card);
      goStill(card);
      wakeVisible(); // a slot freed up: give it to another visible card
    }
  }
}, { rootMargin: '100px', threshold: 0.35 });

// ---- Cards -----------------------------------------------------------------------------
// Commons pre-renders standard widths only (330, 500...); other widths are refused.
function thumbSrcset(thumb) {
  if (!/\/500px-[^/]+$/.test(thumb)) return '';
  return `${thumb.replace('/500px-', '/330px-')} 330w, ${thumb} 500w`;
}

function card(file, index) {
  const a = document.createElement('a');
  a.className = 'card';
  a.href = viewUrl(file);
  a.file = file;
  a.style.setProperty('--ratio', `${file.width} / ${file.height}`);
  a.innerHTML = `
    <div class="stage"><img alt="" loading="lazy" decoding="async"></div>
    <div class="meta">
      <h3></h3>
      <p class="sub"></p>
    </div>
    <span class="badge" hidden></span>
    <span class="pulse" aria-hidden="true"></span>`;
  const img = a.querySelector('img');
  img.addEventListener('load', () => performance.mark('isvg:thumb'), { once: true });
  if (index < 8) { // above the fold: don't wait for lazy-load layout, fetch first
    img.loading = 'eager';
    img.fetchPriority = 'high';
  }
  const srcset = thumbSrcset(file.thumb);
  if (srcset) {
    img.srcset = srcset;
    img.sizes = '(max-width: 600px) 100vw, 330px';
  }
  img.src = file.thumb;
  a.querySelector('h3').textContent = file.name;
  a.querySelector('.sub').textContent = [file.artist, file.license].filter(Boolean).join(' · ');
  if (file.kind) setKind(a, file.kind);
  a.addEventListener('pointerenter', () => {
    if (shouldGoLive(file, { hovered: true })) goLive(a, file);
  });
  visible.observe(a);
  return a;
}

// ---- Filtering -------------------------------------------------------------------------
let catalog;
let collection = 'All';

function render() {
  const q = search.value.trim().toLowerCase();
  let shown = 0;
  for (const c of grid.children) {
    const f = c.file;
    const ok = (collection === 'All' || f.collections.includes(collection))
      && (!q || `${f.name} ${f.description} ${f.artist}`.toLowerCase().includes(q));
    c.hidden = !ok;
    if (ok) shown++;
    else goStill(c);
  }
  count.textContent = `${shown} of ${catalog.files.length}`;
  wakeVisible();
}

function chip(label, n) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'chip';
  b.textContent = label === catalog.categories[0] ? 'All' : label;
  b.dataset.count = n;
  b.setAttribute('aria-pressed', String(b.textContent === collection));
  b.addEventListener('click', () => {
    collection = b.textContent;
    for (const o of chips.children) o.setAttribute('aria-pressed', String(o === b));
    render();
  });
  return b;
}

try {
  catalog = await loadCatalog();
  performance.mark('isvg:catalog');
  grid.replaceChildren(...catalog.files.map((f, i) => card(f, i)));
  chips.replaceChildren(...catalog.categories.map((c, i) =>
    chip(c, i === 0 ? catalog.files.length : catalog.files.filter((f) => f.collections.includes(c)).length)));
  search.addEventListener('input', render);
  render();
  document.body.classList.remove('loading');
  // Descriptions only feed search: fetch them once the first screen is painted.
  const idle = window.requestIdleCallback || ((cb) => setTimeout(cb, 300));
  idle(() => loadDetails(catalog.files).then(() => { if (search.value.trim()) render(); }).catch((e) => console.warn(e)));
} catch (err) {
  grid.innerHTML = '<p class="error">Could not reach Wikimedia Commons. Try again in a moment.</p>';
  console.error(err);
}
