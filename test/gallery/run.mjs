// The gallery, the detail page, the Commons API fallback and the demo tour in a real browser: a
// local server with a synthetic catalogue, a fresh headless Chrome profile and the DevTools
// protocol. No dependencies, and no request leaves the machine.
//
//   node test/gallery/run.mjs [port, default 8841]

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { DESCRIPTIONS, FILES, catalog, commonsApi, drawing } from './fixtures.mjs';

const PORT = Number(process.argv[2] || 8841);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const API = 'https://commons.wikimedia.org/w/api.php';
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ALL = FILES.map(([name]) => name);

// ---- Server ----------------------------------------------------------------------------------
let catalogMode = 'ok'; // or 'down', 'malformed', 'stale', 'recent'
// A list built some hours ago. Its first file is also one that the Commons API returns.
function aged(hours) {
  const c = catalog(ORIGIN);
  c.files[0] = { ...c.files[0], n: 'Shared map', k: 'css' };
  return JSON.stringify({ ...c, built: new Date(Date.now() - hours * 3600e3).toISOString() });
}
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, ORIGIN).pathname);
  const send = (type, body, code = 200) => { res.writeHead(code, { 'content-type': type, 'access-control-allow-origin': '*' }); res.end(body); };
  if (path === '/catalog.json') {
    if (catalogMode === 'down') return send('text/plain', 'down', 500);
    if (catalogMode === 'stale' || catalogMode === 'recent') return send(TYPES['.json'], aged(catalogMode === 'stale' ? 7 : 5));
    return send(TYPES['.json'], catalogMode === 'malformed' ? '{"version":2,"files":[]}' : JSON.stringify(catalog(ORIGIN)));
  }
  if (path === '/details.json') return send(TYPES['.json'], JSON.stringify({ version: 2, descriptions: DESCRIPTIONS }));
  if (path === '/approved.json') return send(TYPES['.json'], '{"version":1,"files":{}}');
  const svg = /^\/(svg|thumb)\/(.+)\.svg$/.exec(path);
  if (svg) return send(TYPES['.svg'], drawing(svg[2].replaceAll('_', ' ')));
  try {
    const file = join(ROOT, normalize(path === '/' ? '/index.html' : path));
    return send(TYPES[extname(file)] || 'application/octet-stream', readFileSync(file));
  } catch { return send('text/plain', 'none', 404); }
});
await new Promise((resolve, reject) => { server.on('error', reject); server.listen(PORT, '127.0.0.1', resolve); });

// ---- Chrome ------------------------------------------------------------------------------------
const profile = mkdtempSync(join(tmpdir(), 'isvg-gallery-'));
// The resolver rule backs up the request interception below: no other host can be reached.
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--force-prefers-no-reduced-motion',
  // A CI machine has no mouse, and the pages word their hints accordingly: declare one.
  '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4',
  '--window-size=1200,900', '--no-first-run', '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  'about:blank'], { stdio: 'ignore' });

const leaks = []; // requests for anything but this server and the stubbed API
const apiCalls = [];
let apiDown = false;
const exceptions = [];

async function connect() {
  let port;
  for (let i = 0; i < 100 && !port; i++) {
    try { port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { await sleep(100); }
  }
  const page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  const waiting = new Map();
  let id = 0;
  const send = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.method === 'Fetch.requestPaused') return void intercept(send, msg.params);
    if (msg.method === 'Runtime.exceptionThrown') exceptions.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
    waiting.get(msg.id)?.(msg);
    waiting.delete(msg.id);
  };
  await new Promise((r) => { ws.onopen = r; });
  return send;
}

function intercept(send, { requestId, request }) {
  if (request.url.startsWith(`${ORIGIN}/`)) return send('Fetch.continueRequest', { requestId });
  if (request.url.startsWith(`${API}?`)) {
    const params = new URL(request.url).searchParams;
    if (request.method !== 'OPTIONS') apiCalls.push(params);
    const headers = [['access-control-allow-origin', '*'], ['access-control-allow-headers', 'api-user-agent'], ['content-type', 'application/json']];
    return send('Fetch.fulfillRequest', { requestId, responseCode: apiDown ? 503 : 200, responseHeaders: headers.map(([name, value]) => ({ name, value })),
      body: Buffer.from(JSON.stringify(commonsApi(ORIGIN, params))).toString('base64') });
  }
  leaks.push(request.url);
  return send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
}

// ---- Page helpers ------------------------------------------------------------------------------
const results = [];
function check(name, ok, detail) {
  results.push(ok);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(detail)}`}`);
}

let send;
async function evaluate(expression) {
  const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}

// Polls until the expression equals `want` (by default: is true). Returns the last value seen.
async function until(expression, want = true, timeout = 4000) {
  const end = Date.now() + timeout;
  for (;;) {
    let got;
    try { got = await evaluate(expression); } catch (err) { got = `threw: ${err.message.split('\n')[0]}`; }
    if (isDeepStrictEqual(got, want) || Date.now() > end) return got;
    await sleep(40);
  }
}

async function expect(name, expression, want = true, timeout) {
  const got = await until(expression, want, timeout);
  check(name, isDeepStrictEqual(got, want), got);
}

// A new document, past its loading state. `fresh` forgets the cache and the visitor's choices.
async function open(path, { fresh = true } = {}) {
  await evaluate(`window.__old = true; try { if (${fresh}) { localStorage.clear(); sessionStorage.clear(); } } catch {}`);
  await send('Page.navigate', { url: ORIGIN + path });
  await loaded();
}
async function loaded() {
  const ready = "!window.__old && document.readyState === 'complete' && !document.body.classList.contains('loading')";
  if (await until(ready, true, 8000) !== true) throw new Error(`the page did not load: ${await evaluate('location.href')}`);
}
// The gallery, with every card built.
async function gallery(query = '', options) {
  await open(`/${query}`, options);
  await until("document.querySelectorAll('#grid > .card').length", ALL.length);
}

const viewport = (height) => send('Emulation.setDeviceMetricsOverride', { width: 1200, height, deviceScaleFactor: 1, mobile: false });

async function mouseOver(selector) {
  const { x, y } = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
}

async function press(key, code, keyCode, text) {
  await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: keyCode, text });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode });
}

// Real typing into the search box, replacing what is there.
async function type(text) {
  await evaluate("document.getElementById('search').focus(); document.getElementById('search').select()");
  if (text) await send('Input.insertText', { text });
  else await press('Backspace', 'Backspace', 8);
}

const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
const chip = (row, value) => click(`#${row} button[value="${value}"]`);
const choose = (value) => evaluate(`(() => { const s = document.getElementById('sort'); s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`);

const SHOWN = "[...document.querySelectorAll('#grid > .card')].filter((c) => c.getClientRects().length).map((c) => c.querySelector('h3').textContent)";
const COUNT = "document.getElementById('count').textContent";
const chipCounts = (row) => `[...document.querySelectorAll('#${row} button')].map((b) => [b.textContent, Number(b.dataset.count)])`;
const PRESSED = "[...document.querySelectorAll('.chip[aria-pressed=true]')].map((b) => b.textContent)";
const STATE = "({ q: document.getElementById('search').value, sort: document.getElementById('sort').value, on: " + PRESSED + ', url: decodeURIComponent(location.search.replaceAll("+", " ")) })';
const FRAMES = "document.querySelectorAll('.card .live-frame').length";
const card = (name) => `.card[href="view.html?file=${encodeURIComponent(name)}"]`;
const liveCards = "[...document.querySelectorAll('.card[data-state=live]')].map((c) => c.querySelector('h3').textContent)";
const stateOf = (name) => `document.querySelector('${card(name)} .state').textContent`;
// No card is still loading, and this many are running.
const settled = (n) => `document.querySelectorAll('.card[data-state=starting]').length === 0 && document.querySelectorAll('.card[data-state=live] iframe').length === ${n}`;

async function section(title, run) {
  console.log(`\n# ${title}`);
  catalogMode = 'ok';
  try {
    await viewport(900);
    await run();
  } catch (err) {
    check(`${title}: the section completed`, false, err.stack);
  }
}

// ---- Tests ---------------------------------------------------------------------------------
try {
  send = await connect();
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: 'http://*' }, { urlPattern: 'https://*' }] });
  // Records what drawings post to the page, and the most card frames ever on it at once.
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (window === top) {
    window.__msgs = []; window.__peak = 0;
    addEventListener('message', (e) => __msgs.push(e.data));
    new MutationObserver(() => { __peak = Math.max(__peak, document.querySelectorAll('.card .live-frame').length); })
      .observe(document, { childList: true, subtree: true });
  }` });

  await section('search', async () => {
    await gallery();
    await expect('gallery: every drawing is listed, in catalogue order', SHOWN, ALL);
    await expect('gallery: the count names them all', COUNT, '14 drawings');
    for (const [what, q, found] of [
      ['title, several words in any order and case', 'MAP zebra', ['Zebra herd map']],
      ['author, several words', 'lovelace ada', ['Binary clock', 'Pendulum wave']],
      ['description, several words', 'moraine glacier', ['Delta river']],
      ['words spread over title, author and description', 'pendulum ada bobs', ['Pendulum wave']],
    ]) {
      await type(q);
      await expect(`search by ${what}`, SHOWN, found);
      await expect(`search by ${what}: the count follows`, COUNT, `${found.length} of 14 drawings`);
    }
    await type('zebra lovelace');
    await expect('search: every word has to match', SHOWN, []);
    await type('');
    await expect('search: emptied, everything is back', SHOWN, ALL);
    await open('/?q=moraine');
    await expect('search: a shared description search finds its drawing once details.json arrives', SHOWN, ['Delta river']);
  });

  await section('filters and sort', async () => {
    await gallery();
    await expect('collections: chips and counts', chipCounts('chips'), [['All', 14], ['Interactive 3D SVG', 4], ['SVG games', 3]]);
    await expect('kinds: chips and counts', chipCounts('kinds'), [['Scripted', 4], ['Animated', 3], ['Hover', 4]]);
    await chip('chips', 'Interactive 3D SVG');
    await expect('collection filter', SHOWN, ['Amber gears', 'Cube net', 'Orbit model', 'Quartz lattice']);
    await expect('collection filter: kind counts follow it', chipCounts('kinds'), [['Scripted', 0], ['Animated', 1], ['Hover', 3]]);
    await expect('collection filter: it is the pressed chip', PRESSED, ['Interactive 3D SVG']);
    await chip('kinds', 'css');
    await expect('kind and collection filters combine', SHOWN, ['Cube net', 'Orbit model', 'Quartz lattice']);
    await expect('kind filter: collection counts follow it', chipCounts('chips'), [['All', 4], ['Interactive 3D SVG', 3], ['SVG games', 0]]);
    await expect('filters: the count follows', COUNT, '3 of 14 drawings');
    await chip('kinds', 'css');
    await expect('kind filter: pressing it again lifts it', SHOWN, ['Amber gears', 'Cube net', 'Orbit model', 'Quartz lattice']);
    await chip('chips', 'All');
    await type('cmglee');
    await expect('chips count within the search', `[${chipCounts('chips')}, ${chipCounts('kinds')}]`,
      [[['All', 3], ['Interactive 3D SVG', 2], ['SVG games', 0]], [['Scripted', 0], ['Animated', 0], ['Hover', 3]]]);
    await type('');
    for (const [value, names] of [
      // by author, ignoring case; same author by title; no author last
      ['author', ['Echo chamber', 'Binary clock', 'Pendulum wave', 'Click lamp', 'Cube net', 'Hover swatch', 'Orbit model', 'Maze runner',
        'Tic tac toe', 'Zebra herd map', 'Zebra crossing', 'Amber gears', 'Quartz lattice', 'Delta river']],
      ['smallest', ['Click lamp', 'Hover swatch', 'Echo chamber', 'Zebra crossing', 'Amber gears', 'Zebra herd map', 'Orbit model', 'Cube net',
        'Pendulum wave', 'Delta river', 'Maze runner', 'Tic tac toe', 'Quartz lattice', 'Binary clock']],
      ['largest', ['Binary clock', 'Quartz lattice', 'Tic tac toe', 'Maze runner', 'Delta river', 'Pendulum wave', 'Cube net', 'Orbit model',
        'Zebra herd map', 'Amber gears', 'Zebra crossing', 'Echo chamber', 'Hover swatch', 'Click lamp']],
      ['title', ALL],
    ]) {
      await choose(value);
      await expect(`sort by ${value}`, SHOWN, names);
    }
  });

  await section('empty state', async () => {
    await gallery();
    const EMPTY = `(() => { const v = (id) => { const el = document.getElementById(id); return el.getClientRects().length ? el.textContent : null; };
      return { grid: document.getElementById('grid').getClientRects().length > 0, title: v('empty-title'), hint: v('empty-hint'),
        widen: v('empty-widen'), clear: v('empty-clear'), commons: v('empty-commons') && new URL(document.getElementById('empty-commons').href).searchParams.get('search') }; })()`;
    await type('xylophone');
    await expect('empty: a search that matches nothing', EMPTY, { grid: false, title: 'No drawing here matches “xylophone”',
      hint: 'Try fewer or shorter words. Titles are often in English.', widen: null, clear: 'Clear search', commons: 'xylophone filemime:svg' });
    await click('#empty-clear');
    await expect('empty: "Clear search" empties the box and shows everything', `[${SHOWN}, ${STATE}, document.activeElement.id]`,
      [ALL, { q: '', sort: 'title', on: ['All'], url: '' }, 'search']);
    await chip('chips', 'SVG games');
    await type('zebra');
    await expect('empty: matches hidden by a filter are offered', EMPTY, { grid: false, title: 'No drawing here matches “zebra”',
      hint: 'Your filters hide the drawings that do match.', widen: 'Show 2 without filters', clear: 'Clear search', commons: 'zebra filemime:svg' });
    await click('#empty-widen');
    await expect('empty: widening keeps the words and drops the filters', `[${SHOWN}, ${STATE}]`,
      [['Zebra crossing', 'Zebra herd map'], { q: 'zebra', sort: 'title', on: ['All'], url: '?q=zebra' }]);
    await gallery('?collection=SVG+games&kind=css');
    await expect('empty: filters alone', EMPTY, { grid: false, title: 'No drawing has this combination of filters',
      hint: 'Clear the filters to see everything again.', widen: 'Clear filters', clear: null, commons: null });
    await click('#empty-widen');
    await expect('empty: "Clear filters" shows everything', `[${SHOWN}, location.search]`, [ALL, '']);
  });

  await section('live budget', async () => {
    await viewport(5000); // every card on screen at once
    await gallery();
    await expect('live: eight cards run when more are on screen', settled(8));
    await expect('live: never more than eight frames so far', '__peak', 8);
    await expect('live: a file over 600 KB waits for the pointer, and says so', stateOf('Binary clock'), 'Hover to play, 0.9 MB');
    const before = await evaluate(liveCards);
    await mouseOver(card('Binary clock'));
    await expect('live: pointing at a ninth card runs it', `document.querySelector('${card('Binary clock')}').dataset.state`, 'live');
    await expect('live: by stopping another, not by adding a ninth', `[${settled(8)}, __peak]`, [true, 8]);
    const after = await evaluate(liveCards);
    check('live: the card that had run longest is the one stopped', before.length === 8 && isDeepStrictEqual(after.filter((n) => n !== 'Binary clock'), before.slice(1)), { before, after });
    // The last cards in the list never fitted; filtering to them must hand them the freed slots.
    await chip('chips', 'SVG games');
    await expect('live: hidden cards give up their slots and the rest take them', liveCards, ['Echo chamber', 'Maze runner', 'Tic tac toe']);
    await expect('live: hidden cards keep no frame', FRAMES, 3);
    await chip('chips', 'All');
    await expect('live: showing everything fills the eight slots again', settled(8));
    await expect('live: and never more', '__peak', 8);

    await viewport(700);
    await gallery();
    await evaluate("document.querySelector('.card').scrollIntoView({ behavior: 'instant' })");
    await expect('live: a card on screen runs', `document.querySelector('${card('Amber gears')}').dataset.state`, 'live');
    await evaluate(`document.querySelector('${card('Zebra herd map')}').scrollIntoView({ block: 'end', behavior: 'instant' })`);
    await expect('live: a card scrolled to takes a slot', `document.querySelector('${card('Zebra herd map')}').dataset.state`, 'live');
    await expect('live: a card scrolled away gives its frame back', `document.querySelectorAll('${card('Amber gears')} .live-frame').length`, 0);
  });

  await section('live previews toggle', async () => {
    await viewport(5000);
    await gallery();
    await until(settled(8));
    const toggle = "document.getElementById('autoplay').getAttribute('aria-pressed')";
    await expect('toggle: on by default', toggle, 'true');
    await click('#autoplay');
    await expect('toggle: off stops every card', `[${toggle}, ${FRAMES}, ${stateOf('Amber gears')}]`, ['false', 0, 'Hover to play']);
    await mouseOver(card('Cube net'));
    await expect('toggle: off, pointing at a card still runs it', liveCards, ['Cube net']);
    await gallery('', { fresh: false });
    await expect('toggle: off is remembered over a reload', `[${toggle}, ${settled(0)}]`, ['false', true]);
    await click('#autoplay');
    await expect('toggle: on again runs the cards', `[${toggle}, ${settled(8)}]`, ['true', true]);
  });

  await section('URL state and keys', async () => {
    await gallery();
    await chip('chips', 'Interactive 3D SVG');
    await chip('kinds', 'css');
    await choose('largest');
    await type('cmg');
    await until('location.search.includes("q=cmg")');
    await type('cmglee'); // the same search, typed on: no second history entry
    const full = { q: 'cmglee', sort: 'largest', on: ['Interactive 3D SVG', 'Hover'], url: '?q=cmglee&collection=Interactive 3D SVG&kind=css&sort=largest' };
    await expect('URL: search, collection, kind and sort are all in it', STATE, full);
    const back = () => evaluate('history.back()');
    await back();
    await expect('Back: undoes the whole search in one step', STATE, { q: '', sort: 'largest', on: ['Interactive 3D SVG', 'Hover'], url: '?collection=Interactive 3D SVG&kind=css&sort=largest' });
    await expect('Back: the cards follow', SHOWN, ['Quartz lattice', 'Cube net', 'Orbit model']);
    await back();
    await expect('Back: then the sort', `[${STATE}, ${SHOWN}]`,
      [{ q: '', sort: 'title', on: ['Interactive 3D SVG', 'Hover'], url: '?collection=Interactive 3D SVG&kind=css' }, ['Cube net', 'Orbit model', 'Quartz lattice']]);
    await back();
    await expect('Back: then the kind', STATE, { q: '', sort: 'title', on: ['Interactive 3D SVG'], url: '?collection=Interactive 3D SVG' });
    await back();
    await expect('Back: then the collection', `[${STATE}, ${SHOWN}]`, [{ q: '', sort: 'title', on: ['All'], url: '' }, ALL]);
    await gallery('?q=cmglee&collection=Interactive+3D+SVG&kind=css&sort=largest');
    await expect('URL: restored on load', `[${STATE}, ${SHOWN}]`, [full, ['Cube net', 'Orbit model']]);
    await gallery('?collection=Nowhere&kind=bogus&sort=sideways');
    await expect('URL: unknown values are ignored', `[${SHOWN}, document.getElementById('sort').value, ${PRESSED}]`, [ALL, 'title', ['All']]);

    await gallery();
    await evaluate('document.activeElement.blur()');
    await press('/', 'Slash', 191, '/');
    await expect('"/" moves to the search box without typing', "[document.activeElement.id, document.getElementById('search').value]", ['search', '']);
    await press('/', 'Slash', 191, '/');
    await expect('"/" typed in the search box is just a character', "document.getElementById('search').value", '/');
  });

  await section('detail page', async () => {
    const view = (name) => open(`/view.html?file=${encodeURIComponent(name)}`);
    const PAGER = "['prev', 'next'].map((id) => [document.getElementById(id).title, decodeURIComponent(document.getElementById(id).getAttribute('href'))])";
    const link = (name) => [name, `view.html?file=${name}`];
    await view('Cube net');
    await expect('detail: previous and next links', PAGER, [link('Click lamp'), link('Delta river')]);
    await press('ArrowRight', 'ArrowRight', 39);
    await expect('detail: right arrow goes to the next drawing', "document.title", 'Delta river · Interactive SVG');
    await loaded();
    await expect('detail: description from details.json', "document.getElementById('description').textContent", DESCRIPTIONS['Delta river']);
    await press('ArrowLeft', 'ArrowLeft', 37);
    await expect('detail: left arrow goes to the previous drawing', "document.title", 'Cube net · Interactive SVG');
    await view('Amber gears');
    await expect('detail: previous of the first is the last', PAGER, [link('Zebra herd map'), link('Binary clock')]);
    await view('Zebra herd map');
    await expect('detail: next of the last is the first', PAGER, [link('Zebra crossing'), link('Amber gears')]);

    await view('Cube net');
    const text = (id) => `document.getElementById('${id}').textContent`;
    await expect('detail: title, author, licence and size', `[${['title', 'artist', 'license', 'dims'].map(text)}]`,
      ['Cube net', 'Cmglee', 'CC BY-SA 4.0', '200 × 120, 5 KB']);
    await expect('detail: links to the licence, Commons and the raw file', "['license', 'commons', 'raw'].map((id) => document.getElementById(id).href)",
      ['https://creativecommons.org/licenses/by-sa/4.0', 'https://commons.wikimedia.org/wiki/File:Cube_net.svg', `${ORIGIN}/svg/Cube_net.svg`]);
    await expect('detail: both collections, each a link', "[...document.querySelectorAll('#collections a')].map((a) => [a.textContent, a.getAttribute('href')])",
      [['Interactive SVG', './'], ['Interactive 3D SVG', './?collection=Interactive+3D+SVG']]);
    await expect('detail: no description says so', text('description'), 'No description on Commons.');
    const RELATED = `({ title: ${text('related-title')}, all: ${text('related-all')}, href: document.getElementById('related-all').getAttribute('href'),
      cards: [...document.querySelectorAll('#related-grid h3')].map((h) => h.textContent) })`;
    await expect('related: the same collection, same kind and author first', RELATED,
      { title: 'More in Interactive 3D SVG', all: 'See all 4', href: './?collection=Interactive+3D+SVG', cards: ['Orbit model', 'Quartz lattice', 'Amber gears'] });
    await view('Zebra crossing');
    await expect('related: outside a collection, shared title words come first', RELATED,
      { title: 'Related drawings', all: 'See all 14 drawings', href: './', cards: ['Zebra herd map', 'Delta river', 'Amber gears', 'Binary clock'] });
    await view('Delta river');
    await expect('related: each card opens that drawing', "[...document.querySelectorAll('#related-grid a')].every((a) => a.getAttribute('href') === 'view.html?file=' + encodeURIComponent(a.querySelector('h3').textContent)) && document.querySelectorAll('#related-grid a').length > 0");

    const MISSING = `[${text('title')}, ${text('description')}, document.getElementById('restart').getClientRects().length]`;
    await view('No such thing');
    await expect('detail: an unknown file is not found', MISSING,
      ['Drawing not found', '“No such thing” is not in Category:Interactive SVG. It may have been renamed or removed on Commons.', 0]);
    await open('/view.html');
    await expect('detail: no file named', MISSING, ['Drawing not found', 'This link does not name a drawing. Go back to all drawings to pick one.', 0]);

    await gallery();
    await chip('chips', 'Interactive 3D SVG');
    await type('cmglee');
    await until('location.search.includes("q=cmglee")');
    await click(card('Orbit model'));
    await until('document.title', 'Orbit model · Interactive SVG');
    await loaded();
    await click('#back');
    await until('location.pathname', '/');
    await loaded();
    await expect('"All drawings" returns to the last search', `[${STATE}, ${SHOWN}]`,
      [{ q: 'cmglee', sort: 'title', on: ['Interactive 3D SVG'], url: '?q=cmglee&collection=Interactive 3D SVG' }, ['Cube net', 'Orbit model']]);
    // Arriving by Back must count as the last search too.
    await chip('chips', 'All');
    await evaluate('history.back()');
    await until("sessionStorage.getItem('isvg:gallery')", '?q=cmglee&collection=Interactive+3D+SVG');
    await open('/view.html?file=Cube%20net', { fresh: false });
    await expect('"All drawings" follows the search gone Back to', "document.getElementById('back').getAttribute('href')", './?q=cmglee&collection=Interactive+3D+SVG');
  });

  await section('Commons API fallback', async () => {
    const names = ['First page file', 'Second page file', 'Shared map', 'Sub only game'];
    for (const mode of ['down', 'malformed']) {
      catalogMode = mode;
      apiCalls.length = 0;
      await open('/');
      await expect(`catalog.json ${mode}: the list comes from the Commons API, both pages and the subcategory`, SHOWN, names);
    }
    catalogMode = 'recent';
    await open('/');
    await expect('a list of five hours ago is still used', `${SHOWN}.length`, ALL.length);
    catalogMode = 'stale';
    await open('/');
    await expect('a list of seven hours ago is not: Commons is asked', SHOWN, names);
    await expect('and the kinds it knew are kept', chipCounts('kinds'), [['Hover', 1]]);
    apiDown = true;
    await open('/');
    await expect('without an answer from Commons, the old list still shows', `${SHOWN}.length`, ALL.length);
    apiDown = false;
    catalogMode = 'down';
    await open('/');
    await expect('API: the list is back', SHOWN, names);
    check('API: anonymous CORS requests, following "continue"', apiCalls.every((p) => p.get('origin') === '*')
      && apiCalls.some((p) => p.get('gcmcontinue') === 'page2'), apiCalls.map(String));
    await expect('API: a file in two categories counts in both', chipCounts('chips'), [['All', 4], ['SVG games', 2]]);
    await expect('API: no kind chips, none being known', chipCounts('kinds'), []);
    await chip('chips', 'SVG games');
    await expect('API: the subcategory filter', SHOWN, ['Shared map', 'Sub only game']);
    await chip('chips', 'All');
    await type('hopper second');
    await expect('API: author and description are plain text and searchable', SHOWN, names);
    await open('/view.html?file=Shared%20map');
    await expect('API: the shared file keeps both collections', "[...document.querySelectorAll('#collections a')].map((a) => a.textContent)", ['Interactive SVG', 'SVG games']);
    await expect('API: HTML metadata is shown as text', "['artist', 'description'].map((id) => document.getElementById(id).textContent)",
      ['Grace Hopper', 'First line about Shared map. Second line.']);
    await expect('API: a script licence URL never reaches a link', "document.getElementById('license').href", 'https://commons.wikimedia.org/wiki/File:Shared_map.svg');
    await expect('API: the drawing runs', "document.getElementById('stage').classList.contains('is-live')");
  });

  await section('demo tour', async () => {
    for (const [name, probe] of [['Click lamp', 'smil'], ['Hover swatch', 'css']]) {
      const seen = `__msgs.filter((m) => m.probe === '${probe}').length`;
      const tour = "document.getElementById('status').dataset.state";
      // A pointer left over the frame by earlier tests would stop the tour, or light the hover rule itself.
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
      await open(`/view.html?file=${encodeURIComponent(name)}`);
      await expect(`tour, ${probe}: announced as playing`, tour, 'playing');
      await expect(`tour, ${probe}: it works the drawing`, `${seen} > 0`, true, 6000);
      // Onto the frame's corner, clear of the drawn shape, so that the pointer hovers nothing itself.
      const corner = await evaluate("(() => { const r = document.querySelector('#stage iframe').getBoundingClientRect(); return { x: r.x + 4, y: r.y + 4 }; })()");
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...corner });
      await expect(`tour, ${probe}: a real pointer move stops it`, `[${tour}, document.getElementById('kind').textContent.startsWith('Your turn:')]`, ['stopped', true]);
      // The one wait that cannot be a condition: nothing more may happen, for longer than a step.
      const before = await evaluate(seen);
      await sleep(2200);
      const after = await evaluate(seen);
      check(`tour, ${probe}: nothing more is triggered`, after === before, { before, after });
    }
  });

  console.log('');
  check('no request left the machine', leaks.length === 0, leaks);
  check('no page threw', exceptions.length === 0, exceptions);
} catch (err) {
  check('the run completed', false, err.stack);
} finally {
  chrome.kill('SIGKILL');
  server.closeAllConnections();
  server.close();
  await sleep(300);
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
