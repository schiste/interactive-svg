// Proves the stored-code path in a real browser: a local server, a fresh headless Chrome profile
// and the DevTools protocol. No dependencies.
//
//   node test/behaviour/run.mjs [port, default 8801]
//
// Network isolation is judged by the server: a request that arrives at /beacon/* is a leak,
// whatever the page believes. The same requests sent from an unconfined page must arrive.

import { spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtures, sha } from './fixtures.mjs';

const PORT = Number(process.argv[2] || 8801);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- Server ----------------------------------------------------------------------------------
const stun = createSocket('udp4');
let stunHits = 0;
stun.on('message', () => { stunHits++; });
await new Promise((r) => stun.bind(0, '127.0.0.1', r));

const drawings = fixtures(ORIGIN, stun.address().port);
const NOT_APPROVED = new Set(['Unapproved']);
const approved = {};
for (const [name, svg] of drawings) if (!NOT_APPROVED.has(name)) approved[name.replaceAll('_', ' ')] = [sha('sha1', svg)];
approved.Moved = approved.Biggest; // approved bytes, but under another name

// Named on purpose so that the unapproved drawing is on screen in the gallery.
const inCatalog = ['Unapproved', 'Self', 'Tampered', 'Spin'];
const catalog = { version: 2, built: 'test', categories: ['Interactive SVG'], files: inCatalog.map((n) => ({
  n, f: `${n}.svg`, h: 'x', w: 200, ht: 100, s: 1000, a: 'Test', l: 'CC0', lu: '', c: [0], k: 'script', u: `${ORIGIN}/svg/${n}.svg`, t: `${ORIGIN}/svg/thumb.png` })) };

const log = []; // every request path
let approvedBody = JSON.stringify({ version: 1, files: approved });
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, ORIGIN).pathname);
  log.push(path);
  const send = (type, body, code = 200) => { res.writeHead(code, { 'content-type': type, 'access-control-allow-origin': '*' }); res.end(body); };
  if (path === '/approved.json') return approvedBody ? send(TYPES['.json'], approvedBody) : send('text/plain', 'down', 500);
  if (path === '/catalog.json') return send(TYPES['.json'], JSON.stringify(catalog));
  if (path === '/details.json') return send(TYPES['.json'], '{"version":2,"descriptions":{}}');
  if (path.startsWith('/beacon/')) return send('text/plain', 'hit');
  if (path === '/harness') return send('text/html', '<!DOCTYPE html><title>harness</title><div id="box" style="position:relative;width:400px;height:300px"></div>');
  if (path.startsWith('/svg/')) {
    const svg = drawings.get(path.slice(5, -4));
    return svg ? send(TYPES['.svg'], svg) : send('text/plain', 'none', 404);
  }
  try {
    const file = join(ROOT, normalize(path === '/' ? '/index.html' : path));
    return send(TYPES[extname(file)] || 'application/octet-stream', readFileSync(file));
  } catch { return send('text/plain', 'none', 404); }
});
server.on('upgrade', (req, socket) => { log.push(new URL(req.url, ORIGIN).pathname); socket.destroy(); });
await new Promise((resolve, reject) => { server.on('error', reject); server.listen(PORT, '127.0.0.1', resolve); });
const beacons = () => log.filter((p) => p.startsWith('/beacon/'));

// ---- Chrome ------------------------------------------------------------------------------------
const profile = mkdtempSync(join(tmpdir(), 'isvg-behaviour-'));
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--force-prefers-no-reduced-motion',
  '--window-size=1400,900', '--no-first-run', '--disable-background-networking', 'about:blank'], { stdio: 'ignore' });

async function connect() {
  let port;
  for (let i = 0; i < 600 && !port; i++) {
    try { port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { await sleep(100); }
  }
  const page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  const waiting = new Map();
  let id = 0;
  ws.onmessage = (m) => { const msg = JSON.parse(m.data); waiting.get(msg.id)?.(msg); waiting.delete(msg.id); };
  await new Promise((r) => { ws.onopen = r; });
  return (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
}

const results = [];
function check(name, ok, detail) {
  results.push(ok);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(detail)}`}`);
}

try {
  const send = await connect();
  await send('Page.enable');
  await send('Runtime.enable');
  const evaluate = async (expression, extra = {}) => {
    const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, ...extra });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const open = async (path) => { await send('Page.navigate', { url: ORIGIN + path }); await sleep(700); };

  // For what must happen but may take longer on a busy machine.
  const eventually = async (expression) => {
    for (let i = 0; i < 80; i++) { if (await evaluate(expression)) return true; await sleep(100); }
    return false;
  };

  // Runs one drawing through liveFrame in a fresh page and collects what its frame posts.
  const live = async (name, options = {}, { wait = 700, path = `/svg/${encodeURIComponent(name)}.svg` } = {}) => {
    await open('/harness');
    log.length = 0;
    return evaluate(`(async () => {
      const got = { messages: [], blobs: 0 };
      const create = URL.createObjectURL;
      URL.createObjectURL = (b) => { got.blobs++; return create.call(URL, b); };
      addEventListener('message', (e) => got.messages.push(e.data));
      const { liveFrame } = await import('/assets/live.js');
      const h = await liveFrame(${JSON.stringify(path)}, ${JSON.stringify(options)});
      Object.assign(got, { stored: h.stored, kind: h.kind, tag: h.frame.localName, sandbox: h.frame.getAttribute('sandbox') });
      const loaded = new Promise((r) => { h.frame.onload = () => r('loaded'); h.frame.onerror = () => r('error'); });
      document.getElementById('box').append(h.frame);
      got.load = await loaded;
      Object.assign(got, { src: h.frame.getAttribute('src'), srcdoc: h.frame.hasAttribute('srcdoc') });
      await new Promise((r) => setTimeout(r, ${wait}));
      got.tests = got.messages.filter((m) => 'test' in m).map((m) => m.test);
      got.strays = got.messages.filter((m) => m.stray).map((m) => m.stray);
      got.demo = got.messages.filter((m) => m.isvgDemo);
      return got;
    })()`);
  };

  // Positive control: without the CSP these requests do reach the server.
  await open('/harness');
  log.length = 0;
  await evaluate(`(async () => {
    await fetch('/beacon/fetch'); new Image().src = '/beacon/img'; navigator.sendBeacon('/beacon/send', 'x');
    new WebSocket('ws://127.0.0.1:${PORT}/beacon/ws'); const f = document.createElement('iframe'); f.src = '/beacon/frame'; document.body.append(f);
    await new Promise((r) => setTimeout(r, 500));
  })()`);
  check('control: the server sees requests from an unconfined page', new Set(beacons()).size === 5, beacons());

  // Isolation, with code that is approved and running.
  let r = await live('Probe', { demo: false }, { wait: 4000 });
  const p = r.tests[0] || {};
  check('approved code runs without being asked', r.stored?.approved && r.stored.running && r.stored.error === null && r.kind === 'script', r);
  check('frame is an iframe with allow-scripts only', r.tag === 'iframe' && r.sandbox === 'allow-scripts', r);
  check('isvg.root is the drawing, after it is parsed and before load', p.root === 'svg' && p.sameRoot && p.strayRect && p.state === 'loading' && p.loadSeen, p);
  check('isvg.on works with selector and element, isvg.reducedMotion is boolean', p.clickThis === 'r' && p.clickElement && p.reduced === 'boolean', p);
  check('the CSP comes first in head and the block is gone', p.csp === 'Content-Security-Policy' && p.metadata === false, p);
  check('parent and top are unreachable', p.parent === 'refused' && p.top === 'refused' && p.origin === 'null', p);
  check('storage and cookies are unreachable', p.localStorage === 'refused' && p.sessionStorage === 'refused' && p.cookie === 'refused', p);
  check('fetch, image, WebSocket and remote script fail; eval is refused', [p.fetch, p.img, p.ws, p.script, p.eval].every((v) => v === 'refused'), p);
  check('it is the CSP that refuses them', ['connect-src', 'img-src', 'script-src-elem', 'style-src-elem', 'frame-src'].every((d) => p.violations?.includes(d)), p.violations);
  check('no request reached the server', beacons().length === 0 && r.tests.length === 1, beacons());

  r = await live('Navigate', { demo: false }, { wait: 1000 });
  check('code cannot leave by navigating its own frame', r.stored.running && beacons().length === 0, { r, b: beacons() });
  r = await live('Self navigation', { demo: false }, { wait: 1000 });
  check('nor by navigating to a data: document of its own', r.stored.running && beacons().length === 0, { r, b: beacons() });
  for (const [name, options] of [['Same origin', {}], ['Unapproved', { runCode: true }], ['Unapproved', {}], ['Tampered', { runCode: true }]]) {
    r = await live(name, options);
    check(`no same-origin URL holds stored code: ${name}${options.runCode ? ', runCode' : ''}`, r.blobs === 0
      && (r.tag === 'img' || (r.src === null && r.srcdoc)) && (name !== 'Same origin' || r.tests[0]?.join() === 'about:srcdoc,null'), r);
  }
  check('control: the blob counter works', await evaluate("(() => { let n = 0; const c = URL.createObjectURL; URL.createObjectURL = (b) => { n++; return c.call(URL, b); }; URL.createObjectURL(new Blob()); URL.createObjectURL = c; return n; })()") === 1);
  r = await live('Ordinary origin', {}, { wait: 1000 });
  check('no same-origin URL holds an ordinary file either', r.blobs === 0 && r.src === null && r.srcdoc && r.tests[0]?.join() === 'blob:null,null,refused', r);

  // Fitting a drawing to its frame.
  const fits = await evaluate(`(async () => {
    const { fitRoot } = await import('/assets/live.js');
    return ['width="200" height="100"', 'width="210mm" height="297mm"', 'width="1in" height="72pt"', 'width="100%" height="100%"', 'width="10em" height="5em"', 'width="10" height="10" viewBox="1 2 3 4"', ''].map((size) => {
      const svg = new DOMParser().parseFromString('<svg xmlns="http://www.w3.org/2000/svg" ' + size + '/>', 'image/svg+xml').documentElement;
      fitRoot(svg);
      return [(svg.getAttribute('viewBox') || '-').split(' ').map((n) => n === '-' ? n : Math.round(n)).join(' '), svg.getAttribute('width')].join('/');
    });
  })()`);
  check('fitting reads units, and leaves relative sizes alone', fits.join(', ') === '0 0 200 100/100%, 0 0 794 1123/100%, 0 0 96 96/100%, -/100%, -/10em, 1 2 3 4/100%, -/', fits);
  r = await live('Fragment', { demo: false }, { wait: 1000 });
  check('a #fragment link works', r.tests[0]?.join() === 'about:srcdoc#r,rgb(0, 0, 255)', r);
  r = await live('Link', { demo: false }, { wait: 1000 });
  check('a link out is inert and the drawing survives', r.tests[0] === 'still here' && beacons().length === 0, { r, b: beacons() });
  stunHits = 0;
  r = await live('WebRTC', { demo: false }, { wait: 1500 });
  check('code cannot use WebRTC directly', r.stored.running && stunHits === 0, { r, stunHits });
  r = await live('WebRTC nested', { demo: false }, { wait: 1500 });
  console.log(`KNOWN GAP: WebRTC from a nested srcdoc frame sent ${stunHits} packets (no CSP directive stops it)`);

  // Trust.
  r = await live('Unapproved');
  check('unapproved code does not run, inside or outside the block', r.stored && !r.stored.approved && !r.stored.running && !r.stored.error
    && r.messages.length === 0 && r.tag === 'img' && r.load === 'loaded', r);
  r = await live('Unapproved', { runCode: true });
  check('unapproved code runs with runCode, still marked unapproved', r.stored.running && !r.stored.approved && r.tests[0] === 'ran' && !r.strays.length, r);
  r = await live('Biggest');
  check('code of exactly 256 KiB runs', r.stored.running && r.tests[0] === 'ran', r);
  drawings.set('Moved elsewhere', drawings.get('Biggest'));
  r = await live('Moved elsewhere');
  check('approval belongs to a file name, not to bytes alone', !r.stored.running && !r.messages.length, r);
  const biggest = drawings.get('Biggest');
  drawings.set('Biggest', biggest.replace('fill="red"', 'fill="blue"'));
  r = await live('Biggest');
  check('one changed byte outside the block loses the approval', !r.stored.approved && !r.stored.running && !r.messages.length, r);
  drawings.set('Biggest', biggest);
  const goodApproved = approvedBody;
  for (const [what, body] of [['missing', ''], ['malformed', '{"version":1}']]) {
    approvedBody = body;
    r = await live('Biggest');
    check(`${what} approved.json means not approved`, !r.stored.running && !r.stored.error && !r.messages.length, r);
  }
  approvedBody = goodApproved;

  for (const [name, reason] of [['Tampered', /does not match its sha256/], ['Two blocks', /more than one/], ['Version 2', /version "2"/],
    ['Bad autoplay', /autoplay/], ['Too big', /256 KiB/], ['Not XML', /well-formed/]]) {
    r = await live(name, { runCode: true });
    check(`invalid block refused even with runCode: ${name}`, reason.test(r.stored?.error) && !r.stored.running && !r.messages.length && r.tag === 'img', r);
  }

  // Meaning of code and drawing.
  r = await live('Prefixed');
  check('a block written as svg:metadata without an id runs', r.stored?.running && r.tests[0] === 'ran', r);
  r = await live('Breaker', { demo: false });
  const code = drawings.get('Breaker').match(/<!\[CDATA\[([^]*)\]\]><\/metadata/)[1].replaceAll(']]]]><![CDATA[>', ']]>');
  check('</script>, <!-- and ]]> in code survive', JSON.stringify(r.tests[0]?.slice(0, 2)) === JSON.stringify(['</script><!--', '</script ]]> <!-- <script>']), r);
  check('the code runs unchanged but for XML newline rules', r.tests[0]?.[3] === code.replaceAll('\r\n', '\n').length, r);
  r = await live('Stray', { demo: false }, { wait: 1500 });
  check('no script or handler outside the block runs', r.stored.running && r.strays.length === 0, r);
  check('hostile markup neither breaks the drawing nor its style', r.tests[0]?.fill === 'rgb(0, 128, 0)' && r.tests[0]?.inside, r);
  r = await live('Xml_rules', { demo: false });
  const x = r.tests[0] || {};
  check('XML survives as HTML: CDATA style, prefixes, entities, self-closing tags, attribute case', x.fill === 'rgb(1, 2, 3)' && x.preNs?.endsWith('/svg')
    && x.text === 'Ada & <b>' && x.gradient === 'userSpaceOnUse' && x.emptyKids === 0 && x.camel === 'Kept' && x.nsAttr === 'L' && x.use === 9
    && x.html && x.after === 'after' && x.last && x.viewBox === '0 0 200 100' && !x.marker, x);

  r = await live('References', { demo: false });
  const shot = (await send('Page.captureScreenshot', { format: 'png' })).result.data;
  // The drawing fills the default 300 x 150 iframe, scaled by 1.5.
  const pixels = await evaluate(`(async () => {
    const img = new Image(); img.src = 'data:image/png;base64,${shot}'; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const box = document.getElementById('box').getBoundingClientRect(), scale = img.width / innerWidth;
    return [[75, 75], [190, 75], [260, 75]].map(([x, y]) => [...g.getImageData((box.x + x) * scale, (box.y + y) * scale, 1, 1).data].slice(0, 3).join());
  })()`);
  check('<use>, url(#gradient), gradient href and clip-path draw as in the SVG', pixels.join(' ') === '0,0,255 0,255,0 255,255,255', pixels);

  const measured = [];
  for (let i = 0; i < 12; i++) measured.push((await live('Measure', { demo: false }, { wait: 100 })).tests[0]?.join());
  check('code can measure the drawing from its first line, 12 times out of 12', measured.every((m) => m === 'true,true,9,loading'), measured);

  // The demo tour.
  r = await live('Tour', {}, { wait: 1200 });
  check('the tour finds what isvg.on made interactive', r.demo[0]?.isvgDemo === 'playing' && r.demo[0].targets === 1, r);
  r = await live('Not hover', {}, { wait: 3500 });
  const [during, after] = [r.tests.find((t) => t[0] === 'during'), r.tests.find((t) => t[0] === 'after')];
  check('the tour plays :not(:hover) rules and leaves them as they were', during?.slice(1).join() === '1,0.5' && after?.slice(1).join() === '0,0', r.tests);
  r = await live('Self', {}, { wait: 1200 });
  check('autoplay="self" gets no tour', r.stored.running && r.demo.length === 0, r);

  const first = await evaluate(`(async () => {
    const { buildDocument } = await import('/assets/behaviour.js');
    const html = buildDocument('<svg xmlns="http://www.w3.org/2000/svg"><style id="mine">a{}</style><metadata data-isvg-version="1" data-isvg-sha256="${'0'.repeat(64)}">x</metadata></svg>');
    return new DOMParser().parseFromString(html, 'text/html').querySelector('style').id; })()`).catch((e) => e.message);
  check('the first style sheet is the drawing\'s own', first === 'mine', first);

  // Files without a block.
  const extra = () => log.filter((q) => q === '/approved.json' || q.endsWith('behaviour.js'));
  r = await live('Ordinary script', {}, { wait: 1200 });
  check('ordinary file: runs as before, tour included, and loads nothing extra', r.stored === null && r.tests[0] === 'ran' && r.demo[0]?.isvgDemo === 'playing' && !extra().length, { r, x: extra() });
  r = await live('Spin', {}, { wait: 1200 });
  check('ordinary flipbook still spins', r.stored === null && r.kind === 'css' && r.demo[0]?.spin && r.demo[0].targets === 14 && !extra().length, r);
  r = await live('Commented script');
  check('a commented-out script does not make a file scripted', r.kind === 'css', r);
  r = await live('Mentions a block');
  check('a commented-out block, or its attribute elsewhere, is not a block', r.stored === null && r.tests[0] === 'ran' && !log.includes('/approved.json'), r);

  // Pages.
  for (const page of ['index.html', 'view.html']) {
    const bytes = readFileSync(join(ROOT, page)).length;
    check(`${page} stays under 4000 bytes (see README, Performance)`, bytes < 4000, bytes);
  }
  const view = `(() => { const b = document.getElementById('run'); return { button: getComputedStyle(b).display !== 'none', text: document.getElementById('kind').textContent,
    frame: document.querySelector('#stage .live-frame')?.localName, frames: document.querySelectorAll('#stage .live-frame').length, live: document.getElementById('stage').classList.contains('is-live') }; })()`;
  await send('Page.addScriptToEvaluateOnNewDocument', { source: "window.__msgs = []; if (window === top) addEventListener('message', (e) => __msgs.push(e.data));" });
  await open('/view.html?file=Unapproved');
  let v = await evaluate(view);
  check('detail page: Run code offered, with the reason, still image shown', v.button && /not been reviewed/.test(v.text) && v.frame === 'img' && v.live && !(await evaluate('__msgs')).length, v);
  await evaluate("document.getElementById('run').click()");
  await sleep(700);
  v = await evaluate(view);
  check('detail page: clicking it runs the code and removes the button', !v.button && v.frame === 'iframe' && v.frames === 1 && (await evaluate('__msgs')).some((m) => m.test === 'ran'), v);
  await open('/view.html?file=Tampered');
  v = await evaluate(view);
  check('detail page: an invalid block says why and offers no button', !v.button && /does not match its sha256/.test(v.text) && v.frame === 'img', v);
  await open('/view.html?file=Self');
  v = await evaluate(view);
  check('detail page: approved code runs with no button', !v.button && v.frame === 'iframe' && v.live, v);
  await open('/view.html?file=Spin');
  check('detail page: an ordinary drawing reports its tour through the sandbox', await eventually("/Playing through its 14 views/.test(document.getElementById('kind').textContent)"));
  const forged = await evaluate(`(async () => {
    const w = document.querySelector('#stage iframe').contentWindow, kind = document.getElementById('kind');
    const say = async (data) => { dispatchEvent(new MessageEvent('message', { data, source: w })); return kind.textContent; };
    const texts = [await say({ isvgDemo: 'playing', targets: '0 parts. SIGN IN AGAIN' }), await say({ isvgDemo: 'constructor', targets: 1 }), await say({ isvgDemo: 'playing', targets: 7 })];
    return [texts[0].includes('SIGN IN'), texts[1] === texts[0], texts[2].includes('7')];
  })()`);
  check('a drawing cannot write its own words into the page', forged.join() === 'false,true,true', forged);
  const planted = await evaluate(`(async () => {
    const key = Object.keys(localStorage).find((k) => k.startsWith('isvg:catalog'));
    const saved = localStorage.getItem(key);
    const { loadCatalog } = await import('/assets/commons.js');
    const read = async (at) => {
      const hit = JSON.parse(saved);
      hit.at = at; hit.catalog.files[0].page = 'javascript:alert(1)'; hit.catalog.files[0].name = 'PLANTED';
      localStorage.setItem(key, JSON.stringify(hit));
      const f = (await loadCatalog()).files[0];
      return f.name + ' ' + /^javascript:/.test(f.page);
    };
    const out = [await read(Date.now() - 1000), await read(Date.now() + 1e12)];
    localStorage.setItem(key, saved);
    return out;
  })()`);
  check('a planted catalogue cache cannot add a script link or live forever', planted[0] === 'PLANTED false' && !planted[1].startsWith('PLANTED'), planted);
  await open('/');
  await sleep(1500);
  const cards = await evaluate(`Object.fromEntries([...document.querySelectorAll('.card')].map((c) => [c.file.name, [...c.querySelectorAll('.live-frame')].map((f) => f.localName).join()]))`);
  check('gallery: only runnable drawings go live; the others keep their thumbnail', cards.Unapproved === '' && cards.Tampered === '' && cards.Self === 'iframe' && cards.Spin === 'iframe'
    && !(await evaluate('__msgs')).some((m) => 'test' in m || m.stray), cards);
  log.length = 0;
  await evaluate("for (const c of document.querySelectorAll('.card')) c.dispatchEvent(new PointerEvent('pointerenter'))");
  await sleep(500);
  check('gallery: hovering does not run it either', await evaluate("!document.querySelector('.card[href*=Unapproved] .live-frame')"), log);
  check('gallery: the title band shrinks to its search row', await evaluate(`(async () => {
    document.querySelector('main').style.minHeight = '3000px'; scrollTo(0, 1200); await new Promise((r) => setTimeout(r, 300));
    const bar = document.getElementById('toolbar').getBoundingClientRect(), band = document.getElementById('band').getBoundingClientRect();
    return Math.abs(bar.top) < 1 && Math.abs(band.bottom - bar.bottom) < 1; })()`));

  // Emulated reduced motion: a card the reader starts must not play the tour by itself.
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await open('/');
  await evaluate("document.querySelector('.card[href*=Spin]').dispatchEvent(new PointerEvent('pointerenter'))");
  await sleep(1500);
  const calm = await evaluate("({ frame: !!document.querySelector('.card[href*=Spin] iframe'), tours: __msgs.filter((m) => m.isvgDemo === 'playing').length })");
  check('gallery: reduced motion gets no tour', calm.frame && calm.tours === 0, calm);
  await send('Emulation.setEmulatedMedia', { features: [] });

  await send('Page.addScriptToEvaluateOnNewDocument', { source: "if (window === top) for (const s of ['localStorage', 'sessionStorage']) Object.defineProperty(window, s, { get() { throw new DOMException('blocked', 'SecurityError'); } });" });
  await open('/');
  check('gallery: loads with browser storage blocked', await eventually("document.querySelectorAll('.card').length > 0"));
  await open('/view.html?file=Self');
  check('detail page: loads with browser storage blocked', await eventually("document.getElementById('stage').classList.contains('is-live')"));
} catch (err) {
  check('the run completed', false, err.stack);
} finally {
  chrome.kill('SIGKILL');
  server.closeAllConnections();
  server.close();
  stun.close();
  await sleep(300);
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
