import { loadCatalog, loadDetails, viewUrl } from './commons.js';
import { liveFrame } from './live.js';
import { cardElement, setCredit, setKind, setThumb } from './card.js';

const $ = (id) => document.getElementById(id);
const grid = $('grid');
const search = $('search');
const chips = $('chips');
const kinds = $('kinds');
const count = $('count');
const sort = $('sort');
const empty = $('empty');
// Built here, not in index.html, to keep that page under 4 KB (see README).
for (const [value, text] of [['author', 'Author'], ['smallest', 'Smallest file'], ['largest', 'Largest file']]) sort.add(new Option(text, value));
empty.innerHTML = `<h2 id="empty-title"></h2>
    <p id="empty-hint"></p>
    <p class="links">
    <button id="empty-widen" type="button" class="button primary"></button>
    <button id="empty-clear" type="button" class="button">Clear search</button>
    <a id="empty-commons" class="button">Search all SVGs on Commons</a>
    </p>`;

// ---- Live budget ---------------------------------------------------------------------
// Running every SVG at once would load 7 MB and dozens of scripts. Cards go live while
// they are on screen, and only up to a budget; the rest keep their Commons thumbnail.
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const canHover = matchMedia('(hover: hover)').matches;
const MAX_LIVE = 8;
const MAX_AUTO_BYTES = 600 * 1024; // bigger files go live only on hover
const SCROLL_SETTLE_MS = 140; // cards that only fly past while scrolling are not fetched
const PREF_KEY = 'isvg:autoplay';
const live = new Map(); // card -> handle
const onScreen = new Set(); // cards currently in view, live or not

// Storage throws when the browser blocks it. The gallery works without it.
function recall(storage, key) { try { return window[storage].getItem(key); } catch { return null; } }
function remember(storage, key, value) { try { window[storage].setItem(key, value); } catch { /* blocked or full */ } }

// Autoplay follows the reduced-motion setting until the visitor flips the toggle.
let autoplay = (() => {
  const saved = recall('localStorage', PREF_KEY);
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

let settling = 0;
addEventListener('scroll', () => {
  clearTimeout(settling);
  settling = setTimeout(() => { settling = 0; wakeVisible(); }, SCROLL_SETTLE_MS);
}, { passive: true });

const toggle = $('autoplay');
function syncToggle() { toggle.setAttribute('aria-pressed', String(autoplay)); }
syncToggle();
toggle.addEventListener('click', () => {
  autoplay = !autoplay;
  remember('localStorage', PREF_KEY, autoplay ? 'on' : 'off');
  syncToggle();
  for (const card of grid.children) if (card.file && !live.has(card)) setState(card, 'still');
  if (autoplay) wakeVisible();
  else for (const card of [...live.keys()]) goStill(card);
  syncFeature();
});

// What the card says about itself: running, starting, or how to start it.
function setState(card, state) {
  const { size } = card.file;
  const text = {
    live: 'Live',
    starting: 'Starting',
    error: 'Could not run',
    still: card.file.still ? 'Open to run its code' : !canHover ? 'Tap to open' : (autoplay && size > MAX_AUTO_BYTES)
      ? `Hover to play, ${(size / 1048576).toFixed(1)} MB` : 'Hover to play',
  }[state];
  card.dataset.state = state;
  card.querySelector('.state').textContent = text;
}

async function goLive(card, file) {
  if (live.has(card)) return;
  const slot = { dispose() {} }; // reserve the slot while fetching
  live.set(card, slot);
  setState(card, 'starting');
  try {
    const handle = await liveFrame(file.url, { interactive: false, demo: !reducedMotion, title: file.name });
    if (live.get(card) !== slot) return handle.dispose(); // left the screen while loading
    if (handle.stored && !handle.stored.running) {
      file.still = true;
      live.delete(card);
      setKind(card, handle.kind);
      setState(card, 'still');
      return wakeVisible(); // give the slot to another card
    }
    live.set(card, handle);
    handle.frame.addEventListener('load', () => {
      if (live.get(card) !== handle) return;
      card.classList.add('is-live');
      setState(card, 'live');
      performance.mark('isvg:live'); // timing marks: read by bench/ and devtools
    }, { once: true });
    card.querySelector('.stage').append(handle.frame);
    setKind(card, handle.kind);
  } catch {
    if (live.get(card) !== slot) return;
    live.delete(card);
    setState(card, 'error');
  }
}

function goStill(card) {
  if (!live.has(card)) return;
  const handle = live.get(card);
  live.delete(card);
  card.classList.remove('is-live');
  setState(card, 'still');
  handle.dispose();
}

// The reader picked this one: if every slot is taken, stop the card that has run longest.
function playNow(card) {
  if (live.has(card)) return;
  if (live.size >= MAX_LIVE) goStill(live.keys().next().value);
  if (shouldGoLive(card.file, { hovered: true })) goLive(card, card.file);
}

const visible = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const card = e.target;
    if (e.isIntersecting) {
      onScreen.add(card);
    } else {
      onScreen.delete(card);
      goStill(card); // frees a slot for another visible card
    }
  }
  if (!settling) wakeVisible();
}, { rootMargin: '100px', threshold: 0.25 });

// ---- Cards -----------------------------------------------------------------------------
function card(file, index) {
  const a = cardElement(file, { eager: index < 8 });
  a.querySelector('img').addEventListener('load', () => performance.mark('isvg:thumb'), { once: true });
  setState(a, 'still');
  a.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') playNow(a); });
  a.addEventListener('focus', () => { if (a.matches(':focus-visible')) playNow(a); });
  visible.observe(a);
  return a;
}

// ---- Featured drawing ------------------------------------------------------------------
// One running drawing the reader can handle right away, a different one each visit. All of
// these are 3D models that turn as the pointer moves across them.
const FEATURED = [
  'Csaszar polyhedron 3D model', 'Everest 3D', 'Diamond structure animation',
  'Rotating brain colored', 'Cassini-Huygens animation', 'Tensegrity simple 4',
];
const FEATURE_KEY = 'isvg:featured';
const FEATURE_WAIT_MS = 1500;
const feature = { files: [], index: 0, handle: null, wanted: false, seen: true, ready: false };
// `seen` starts true; the observer corrects it, so nothing here forces a layout.

function featureNote(text) { $('feature-note').textContent = text; }

function restFeature() {
  feature.wanted = false;
  feature.handle?.dispose();
  feature.handle = null;
  $('feature-stage').classList.remove('is-live');
}

async function playFeature() {
  if (feature.wanted) return;
  feature.wanted = true;
  const file = feature.files[feature.index];
  const current = () => feature.wanted && feature.files[feature.index] === file;
  $('feature-play').hidden = true;
  try {
    const handle = await liveFrame(file.url, { demo: !reducedMotion, title: `${file.name}, running` });
    if (!current() || feature.handle) return handle.dispose();
    feature.handle = handle;
    handle.frame.addEventListener('load', () => {
      if (feature.handle !== handle) return;
      $('feature-stage').classList.add('is-live');
      performance.mark('isvg:feature');
      performance.mark('isvg:live');
    }, { once: true });
    $('feature-stage').append(handle.frame);
    featureNote(canHover ? 'Move the pointer left and right over it to turn it.' : 'Tap across it, from left to right, to turn it.');
  } catch {
    if (!current()) return;
    feature.wanted = false;
    $('feature-play').hidden = false;
    featureNote('This drawing could not load. Try again or pick another.');
  }
}

// Runs only while it is on screen and live previews are on; otherwise offers to play.
function syncFeature() {
  if (!feature.ready) return;
  if (autoplay && feature.seen) return void playFeature();
  restFeature();
  $('feature-play').hidden = autoplay;
  if (!autoplay) featureNote('Live previews are off. This is a still picture.');
}

function showFeature(index) {
  restFeature();
  feature.index = index;
  const file = feature.files[index];
  const img = $('feature-stage').querySelector('img');
  setThumb(img, file, '500px');
  $('feature-title').textContent = file.name;
  $('feature-title').href = viewUrl(file);
  setCredit($('feature-credit'), file);
  remember('localStorage', FEATURE_KEY, String(index));
  remember('sessionStorage', FEATURE_KEY, String(index)); // Back and reload keep this visit's drawing
}

function startFeature(files) {
  feature.files = FEATURED.map((n) => files.find((f) => f.name === n)).filter(Boolean);
  if (!feature.files.length) return void ($('feature').hidden = true);
  const kept = recall('sessionStorage', FEATURE_KEY);
  const last = recall('localStorage', FEATURE_KEY);
  const pick = kept ?? (last === null ? Math.floor(Math.random() * feature.files.length) : Number(last) + 1);
  showFeature(Number(pick) % feature.files.length || 0);
  $('feature-next').addEventListener('click', () => {
    showFeature((feature.index + 1) % feature.files.length);
    // The next sheet swings in from the fan behind.
    if (!reducedMotion) $('feature-stage').animate([{ transform: 'rotate(2.2deg)', transformOrigin: '100% 100%' }, { transform: 'none', transformOrigin: '100% 100%' }], { duration: 260, easing: 'ease-out' });
    syncFeature();
  });
  $('feature-play').addEventListener('click', () => { $('feature-next').focus(); playFeature(); }); // Play is about to hide
  new IntersectionObserver(([e]) => {
    feature.seen = e.isIntersecting;
    if (autoplay || !feature.seen) syncFeature();
  }, { threshold: 0.1 }).observe($('feature-stage'));
  // The biggest featured files weigh a megabyte: let the first cards have the network first.
  const begin = () => { if (!feature.ready) { feature.ready = true; syncFeature(); } };
  if (feature.files[feature.index].size < 300 * 1024 || !autoplay) return void begin();
  new PerformanceObserver((list, observer) => {
    if (list.getEntriesByName('isvg:live').length) { observer.disconnect(); begin(); }
  }).observe({ type: 'mark', buffered: true });
  setTimeout(begin, FEATURE_WAIT_MS);
}

// ---- Filtering -------------------------------------------------------------------------
let catalog;
let collection = 'All';
let kind = '';
let order = ''; // the sort the grid currently shows

const byName = (a, b) => a.name.localeCompare(b.name);
const SORTS = {
  title: null, // the catalogue's own order
  author: (a, b) => (a.artist || '\uffff').localeCompare(b.artist || '\uffff', undefined, { sensitivity: 'base' }) || byName(a, b),
  smallest: (a, b) => a.size - b.size,
  largest: (a, b) => b.size - a.size,
};

const query = () => search.value.trim();
const inCollection = (f, c = collection) => c === 'All' || f.collections.includes(c);
const inKind = (f, k = kind) => !k || f.kind === k;

function matcher(q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return (f) => {
    if (!words.length) return true;
    const text = `${f.name} ${f.description} ${f.artist}`.toLowerCase();
    return words.every((w) => text.includes(w));
  };
}

// The first rows are built at once; the rest follow in small steps after the first paint, so no
// single task blocks the page. Anything that needs every card builds the remainder right away.
const FIRST_CARDS = 12;
const CARDS_PER_STEP = 30;
let waiting = [];
function build(n) {
  if (waiting.length) grid.append(...waiting.splice(0, n).map(({ f, i }) => Object.assign(card(f, i), { index: i })));
}
function buildRest() {
  build(CARDS_PER_STEP);
  if (waiting.length) setTimeout(buildRest);
}

// Moving a card in the document reloads its frame, so every card stops first.
function applySort() {
  if (order === sort.value) return;
  order = sort.value;
  const cards = [...grid.children];
  for (const c of cards) goStill(c);
  const compare = SORTS[order];
  cards.sort((a, b) => (compare ? compare(a.file, b.file) : a.index - b.index));
  grid.append(...cards);
}

function render() {
  const matches = matcher(query());
  if (query() || collection !== 'All' || kind || sort.value !== order) build(Infinity);
  applySort();
  const found = catalog.files.filter(matches);
  const shown = found.filter((f) => inCollection(f) && inKind(f)).length;
  for (const c of grid.children) {
    c.hidden = !(inCollection(c.file) && inKind(c.file) && matches(c.file));
    if (c.hidden) { onScreen.delete(c); goStill(c); }
  }
  const total = catalog.files.length;
  count.textContent = shown === total ? `${total} drawings` : `${shown} of ${total} drawings`;
  // Each chip counts what choosing it would show, given the search and the other filter.
  for (const b of chips.children) syncChip(b, b.value === collection, found.filter((f) => inKind(f) && inCollection(f, b.value)).length);
  for (const b of kinds.children) syncChip(b, b.value === kind, found.filter((f) => inCollection(f) && inKind(f, b.value)).length);
  showEmpty(shown, found.length);
  if (!settling) wakeVisible();
}

// Lets the title band scroll away until only its search bar is left (see .band in app.css).
const band = $('band');
new ResizeObserver(() => {
  band.style.setProperty('--stick', `${$('toolbar').offsetHeight - band.offsetHeight}px`);
}).observe(band);

// Brings the start of the results just under the search bar, unless they already show.
function showResults(behavior = reducedMotion ? 'instant' : 'smooth') {
  const start = $('results').offsetTop - $('toolbar').offsetHeight;
  const below = $('results').getBoundingClientRect().bottom > innerHeight * 0.45;
  if (scrollY > start || below) scrollTo({ top: start, behavior });
}

function showEmpty(shown, elsewhere) {
  grid.hidden = !shown;
  empty.hidden = shown > 0;
  if (shown) return;
  const q = query();
  $('empty-title').textContent = q ? `No drawing here matches “${q}”` : 'No drawing has this combination of filters';
  $('empty-hint').textContent = elsewhere && q
    ? 'Your filters hide the drawings that do match.'
    : q ? 'Try fewer or shorter words. Titles are often in English.' : 'Clear the filters to see everything again.';
  const widen = $('empty-widen');
  widen.hidden = !elsewhere;
  widen.textContent = q ? `Show ${elsewhere} without filters` : 'Clear filters';
  $('empty-clear').hidden = !q;
  const commons = $('empty-commons');
  commons.hidden = !q;
  commons.href = `https://commons.wikimedia.org/w/index.php?${new URLSearchParams({ search: `${q} filemime:svg`, ns6: '1' })}`;
}

function syncChip(b, pressed, n) {
  b.setAttribute('aria-pressed', String(pressed));
  b.dataset.count = n;
  b.classList.toggle('none', !n);
}

function chip(label, value, pick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'chip';
  b.textContent = label;
  b.value = value;
  b.addEventListener('click', () => { pick(value); render(); saveUrl('push'); showResults(); });
  return b;
}

// ---- State in the URL ------------------------------------------------------------------
// ?q=&collection=&kind=&sort= : shareable, and Back undoes the last change.
function readUrl() {
  const p = new URLSearchParams(location.search);
  search.value = p.get('q') || '';
  collection = catalog.categories.slice(1).includes(p.get('collection')) ? p.get('collection') : 'All';
  kind = [...kinds.children].some((b) => b.value === p.get('kind')) ? p.get('kind') : '';
  sort.value = Object.hasOwn(SORTS, p.get('sort') || '') ? p.get('sort') : 'title';
  // On narrow screens the chips scroll sideways: show the one that is on.
  if (!kind && collection === 'All') return;
  const on = [...kinds.children].find((b) => b.value === kind) || [...chips.children].find((b) => b.value === collection);
  const row = on.closest('.filters');
  row.scrollLeft += on.getBoundingClientRect().right - row.getBoundingClientRect().right + 24;
}

function saveUrl(how) {
  clearTimeout(typingTimer);
  const p = new URLSearchParams();
  if (query()) p.set('q', query());
  if (collection !== 'All') p.set('collection', collection);
  if (kind) p.set('kind', kind);
  if (sort.value !== 'title') p.set('sort', sort.value);
  const url = p.size ? `?${p}` : location.pathname;
  if (url !== (location.search || location.pathname)) history[`${how}State`](null, '', url);
  rememberGallery();
}

// The detail page's "All drawings" link returns to this search.
function rememberGallery() {
  remember('sessionStorage', 'isvg:gallery', location.search);
}

// One history entry per search, not one per letter.
let typing = false;
let typingTimer = 0;
function onType() {
  render();
  showResults();
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => { saveUrl(typing ? 'replace' : 'push'); typing = true; }, 250);
}

function clearAll({ keepSearch = false } = {}) {
  collection = 'All';
  kind = '';
  if (!keepSearch) search.value = '';
  render();
  saveUrl('push');
  search.focus({ preventScroll: true });
  showResults();
}

function startFilters() {
  const pickKind = (k) => { kind = kind === k ? '' : k; };
  chips.replaceChildren(...catalog.categories.map((c, i) =>
    chip(i ? c : 'All', i ? c : 'All', (v) => { collection = v; })));
  // Only the kinds that exist: none are known when the list comes from the live API.
  kinds.replaceChildren(...[['Scripted', 'script'], ['Animated', 'smil'], ['Hover', 'css']]
    .filter(([, k]) => catalog.files.some((f) => f.kind === k)).map(([label, k]) => chip(label, k, pickKind)));
  search.addEventListener('input', onType);
  search.addEventListener('change', () => { saveUrl(typing ? 'replace' : 'push'); typing = false; });
  sort.addEventListener('change', () => { render(); saveUrl('push'); showResults(); });
  $('empty-widen').addEventListener('click', () => clearAll({ keepSearch: true }));
  $('empty-clear').addEventListener('click', () => clearAll());
  addEventListener('popstate', () => { clearTimeout(typingTimer); typing = false; readUrl(); render(); rememberGallery(); });
  addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input, select, textarea')) return;
    e.preventDefault();
    search.focus();
  });
}

try {
  const typed = search.value; // typed before the catalogue arrived
  catalog = await loadCatalog();
  performance.mark('isvg:catalog');
  startFilters();
  readUrl();
  if (typed && !query()) search.value = typed;
  const arriving = performance.getEntriesByType('navigation')[0]?.type === 'navigate';
  order = 'title';
  waiting = catalog.files.map((f, i) => ({ f, i }));
  grid.replaceChildren();
  build(arriving ? FIRST_CARDS : Infinity); // Back and reload need the full height to restore the scroll
  render();
  rememberGallery();
  // A shared search opens on its results; Back and reload keep the browser's own position.
  if (location.search && arriving) showResults('instant');
  startFeature(catalog.files);
  document.body.classList.remove('loading');
  requestAnimationFrame(() => setTimeout(buildRest));
  // Descriptions only feed search: fetch them once the first screen is painted.
  const idle = window.requestIdleCallback || ((cb) => setTimeout(cb, 300));
  idle(() => loadDetails(catalog.files).then(() => { if (query()) render(); }).catch((e) => console.warn(e)));
} catch (err) {
  grid.innerHTML = '<p class="error">Could not reach Wikimedia Commons. Check your connection, then reload the page.</p>';
  $('feature').hidden = true;
  document.body.classList.remove('loading');
  console.error(err);
}
