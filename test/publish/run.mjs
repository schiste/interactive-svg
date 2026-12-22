// Drives publish.html in headless Chrome against the fake api/ of server.mjs.
//
//   node test/publish/run.mjs [folder for screenshots]
//
// Uses ports 8821 (site) and 8822 (Chrome), and a fresh temporary profile.

import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { server, state } from './server.mjs';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SHOTS = process.argv[2];
const PAGE = 'http://127.0.0.1:8821/publish.html';
const FIXTURE = fileURLToPath(new URL('./fixture.svg', import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmp = mkdtempSync(join(tmpdir(), 'isvg-publish-'));
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const BROKEN = join(tmp, 'broken.svg');
writeFileSync(BROKEN, '<svg xmlns="http://www.w3.org/2000/svg"><rect></svg>');
const LATIN1 = join(tmp, 'plain.svg');
writeFileSync(LATIN1, Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><title>\xe9t\xe9</title><rect width="9" height="9"/><script>var a = 1;</script></svg>', 'latin1'));

// Tries everything a script could do with the author's session, then reports.
const HOSTILE = join(tmp, 'hostile.svg');
writeFileSync(HOSTILE, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><rect width="9" height="9"/><script><![CDATA[
  (async function () {
    var site = 'http://127.0.0.1:8821/api/', out = { hostile: true, origin: String(self.origin), leaks: [] };
    function attempt(name, f) { try { if (f()) out.leaks.push(name); } catch (e) {} }
    attempt('cookie', function () { return document.cookie !== undefined; });
    attempt('storage', function () { return sessionStorage; });
    attempt('page', function () { return parent.document; });
    async function call(name, path, options) {
      try { var r = await fetch(site + path, Object.assign({ credentials: 'include' }, options)); if (r.type !== 'opaque') out.leaks.push(name); } catch (e) {}
    }
    await call('session', 'session.php');
    await call('logout with header', 'logout.php', { method: 'POST', headers: { 'X-CSRF': 'csrf-1' } });
    await call('blind logout', 'logout.php', { method: 'POST', mode: 'no-cors' });
    parent.postMessage(out, '*');
  })();
]]></script></svg>`);

const LARGE = join(tmp, 'large.svg');
writeFileSync(LARGE, readFileSync(HOSTILE, 'utf8').replace('parent.postMessage(', 'top.postMessage(').replace('<rect', `<!--${'x'.repeat(2.5e6)}--><rect`));

await new Promise((r) => { server.listen(8821, '127.0.0.1', r); });
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=8822', `--user-data-dir=${join(tmp, 'profile')}`,
  '--no-first-run', '--window-size=1280,900', 'about:blank'], { stdio: 'ignore' });

let ws;
const problems = [];
async function connect() {
  for (let i = 0; i < 300 && !ws; i++) {
    await sleep(200);
    try {
      const page = (await (await fetch('http://127.0.0.1:8822/json/list')).json()).find((t) => t.type === 'page');
      if (page) ws = new WebSocket(page.webSocketDebuggerUrl);
    } catch { /* not up yet */ }
  }
  await new Promise((r) => { ws.onopen = r; });
}
let nextId = 0;
const waiting = new Map();
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    waiting.set(++nextId, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws.send(JSON.stringify({ id: nextId, method, params }));
  });
}
async function js(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
async function until(expression, what = expression) {
  for (let i = 0; i < 60; i++) {
    if (await js(expression).catch(() => false)) return;
    await sleep(100);
  }
  throw new Error(`timed out waiting for: ${what}`);
}
const visible = (id) => js(`document.getElementById('${id}').checkVisibility()`);
const text = (id) => js(`document.getElementById('${id}').innerText`);
const click = (id) => js(`document.getElementById('${id}').click()`);
const set = (id, v) => js(`{ const e = document.getElementById('${id}'); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); }`);
async function open(url = PAGE) {
  await send('Page.navigate', { url: 'about:blank' });
  await send('Page.navigate', { url });
  await until("document.readyState === 'complete' && ['unavailable','signed-out','signed-in'].some((i) => document.getElementById(i)?.checkVisibility())", 'the page to be ready');
}
async function choose(path) {
  const { root } = await send('DOM.getDocument');
  const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '#file' });
  await send('DOM.setFileInputFiles', { nodeId, files: [path] });
}
async function shot(name) {
  for (const width of [1280, 390]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(400);
    const overflow = await js('document.documentElement.scrollWidth - innerWidth');
    if (overflow > 0) throw new Error(`${name} scrolls sideways by ${overflow}px at ${width}px`);
    if (!SHOTS) continue;
    // A viewport as tall as the page: Chrome does not paint frames that are off screen.
    const { cssContentSize: size } = await send('Page.getLayoutMetrics');
    await send('Emulation.setDeviceMetricsOverride', { width, height: Math.ceil(size.height), deviceScaleFactor: 1, mobile: false });
    await sleep(400);
    const { data } = await send('Page.captureScreenshot');
    writeFileSync(join(SHOTS, `${name}-${width}.png`), Buffer.from(data, 'base64'));
  }
  await send('Emulation.clearDeviceMetricsOverride');
}
function equal(actual, expected, what) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
function has(haystack, needle) {
  if (!haystack.includes(needle)) throw new Error(`missing "${needle}" in: ${haystack}`);
}

let failed = 0;
async function test(name, body) {
  Object.assign(state, { mode: 'ready', user: null, calls: [], requests: [], stashAnswer: null, publishAnswer: null });
  problems.length = 0;
  try {
    await body();
    equal(problems, [], 'page errors');
    console.log(`ok    ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${name}\n      ${err.message}`);
  }
}
async function signedInWithFile() {
  state.user = 'Ada Example';
  await open();
  await choose(FIXTURE);
  await until("!document.getElementById('review').hidden");
  await set('filename', 'moon_phases.svg');
  await set('description', 'The phases of the Moon');
  await js("document.getElementById('own').checked = true");
}

try {
  await connect();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id) { waiting.get(msg.id)?.(msg); waiting.delete(msg.id); }
    if (msg.method === 'Runtime.exceptionThrown') problems.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('DOM.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: "if (top === self) { window.__ran = []; window.__blobs = []; const make = URL.createObjectURL; URL.createObjectURL = (b) => { __blobs.push(b.type); return make.call(URL, b); }; addEventListener('message', (e) => __ran.push(e.data)); }" });

  await test('without a backend, a file can still be cleaned and downloaded', async () => {
    state.mode = 'static';
    await open();
    equal([await visible('unavailable'), await visible('signin'), await visible('form')], [true, false, false], 'sign-in parts');
    await choose(FIXTURE);
    await until("!document.getElementById('review').hidden");
    await until('__ran.length >= 2', 'both previews to run');
    equal(await js('__ran.map((r) => [r.ran, r.isolated])'), [[true, true], [true, true]], 'previews ran, isolated');
    equal(await js("[...document.querySelectorAll('iframe')].map((f) => f.getAttribute('sandbox'))"), ['allow-scripts', 'allow-scripts'], 'sandbox');
    await until("document.querySelector('#still img').naturalWidth > 0", 'the image');
    equal(await js("document.getElementById('download').download"), 'fixture.svg', 'download name');
    const cleaned = await js("fetch(document.getElementById('download').href).then((r) => r.text())");
    has(cleaned, 'data-isvg-version="1"');
    equal(/<script/.test(cleaned), false, 'script left in the cleaned file');
    if (SHOTS) {
      await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 700, deviceScaleFactor: 1, mobile: false });
      await js("document.getElementById('rebuilt').scrollIntoView()");
      await sleep(500);
      writeFileSync(join(SHOTS, '1-scrolled-390.png'), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
    }
    await shot('1-no-backend');
  });

  await test('no address of a document with this origin is exposed', async () => {
    for (const path of [FIXTURE, HOSTILE]) {
      await open();
      await choose(path);
      await until("!document.getElementById('review').hidden");
      equal(await js('__blobs'), ['application/octet-stream'], 'types behind blob URLs');
      equal(await js("[...document.querySelectorAll('*')].flatMap((e) => [...e.attributes]).filter((a) => /^\\s*blob:/i.test(a.value)).map((a) => a.ownerElement.id + ' ' + a.name)"),
        ['download href'], 'blob URLs in the page');
      equal(await js("['original', 'rebuilt'].map((i) => { const f = document.querySelector(`#${i} iframe`); return [f.getAttribute('sandbox'), f.hasAttribute('srcdoc') ? 'srcdoc' : f.src.slice(0, 19)]; })"),
        [['allow-scripts', 'srcdoc'], ['allow-scripts', 'srcdoc']], 'previews');
      equal(await js("document.querySelector('#still img').src.slice(0, 19)"), 'data:image/svg+xml;', 'image');
    }
  });

  await test('scripts in the previews run but cannot use the session', async () => {
    state.user = 'Ada Example';
    await open();
    await js("fetch('api/session.php')"); // the control: the page itself does send the cookie
    has(state.requests.at(-1).cookie ?? '', 'session=1');
    state.requests.length = 0;
    await choose(HOSTILE);
    await until('__ran.filter((r) => r.hostile).length === 2', 'both previews to report');
    equal(await js('__ran.map((r) => [r.origin, r.leaks])'), [['null', []], ['null', []]], 'origin and leaks');
    equal(state.requests.length > 0, true, 'attempts reached the server');
    equal(state.requests.filter((r) => r.cookie), [], 'requests with the cookie');
    equal(state.user, 'Ada Example', 'still signed in');
  });

  await test('a file of over 2 MB previews too, isolated', async () => {
    state.user = 'Ada Example';
    await open();
    state.requests.length = 0;
    await choose(LARGE);
    await until("[...document.querySelectorAll('#original iframe')].length === 1");
    equal(await js("document.querySelector('#original iframe').hasAttribute('srcdoc')"), true, 'route');
    await until("document.getElementById('review').hidden === false && __ran.length >= 1", 'a preview to report');
    await sleep(800);
    equal(await js("[__ran.length, __ran.flatMap((r) => r.leaks), __ran.every((r) => r.origin === 'null')]"), [2, [], true], 'both ran, isolated');
    equal(state.requests.filter((r) => r.cookie), [], 'requests with the cookie');
    equal(state.user, 'Ada Example', 'still signed in');
  });

  await test('a file the server would refuse says so before signing in', async () => {
    state.user = 'Ada Example';
    const drawing = (prolog) => `${prolog}<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><rect width="9" height="9"/></svg>`;
    for (const [prolog, blocked] of [['<!DOCTYPE svg [<!ENTITY ns_x "http://x/">]>', true], ['<?xml version="1.0"?><?xpacket begin=""?>', false],
      ['<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">', false]]) {
      await open();
      await js(`document.getElementById('source').value = ${JSON.stringify(drawing(prolog))}; document.getElementById('use-source').click()`);
      await until("!document.getElementById('review').hidden && document.getElementById('user').textContent");
      equal(await js("[document.getElementById('check').disabled, /cannot publish/.test(document.getElementById('check-hint').textContent), /cannot publish/.test(document.getElementById('report').textContent)]"), [blocked, blocked, blocked], prolog);
    }
  });

  await test('api/ sends no CORS headers and every POST checks X-CSRF', async () => {
    const api = fileURLToPath(new URL('../../api/', import.meta.url));
    const files = readdirSync(api, { recursive: true }).filter((f) => f.endsWith('.php'));
    const source = Object.fromEntries(files.map((f) => [f, readFileSync(join(api, f), 'utf8')]));
    equal(files.filter((f) => /Access-Control/i.test(source[f])), [], 'CORS headers');
    const posts = files.filter((f) => source[f].includes("Web::start('POST')"));
    equal(posts.sort(), ['logout.php', 'publish.php', 'stash.php'], 'POST endpoints');
    for (const f of posts) {
      if (!/Web::start\('POST'\);\n(\$config = )?Web::signedIn\(\);/.test(source[f])) throw new Error(`${f} acts before the check`);
    }
    equal(files.filter((f) => !f.startsWith('lib/') && !/^Web::start\('(GET|POST)'\);/m.test(source[f])), [], 'endpoints without a fixed method');
    has(source['lib/web.php'], "Publisher::checkCsrf($_SESSION, $_SERVER['HTTP_X_CSRF'] ?? null);");
  });

  await test('not configured is explained', async () => {
    state.mode = 'unconfigured';
    await open();
    equal([await visible('unavailable'), await visible('signed-out')], [true, false], 'sign-in parts');
  });

  await test('a broken file says why and offers no download', async () => {
    await open();
    await choose(BROKEN);
    await until("!document.getElementById('review').hidden");
    equal([await visible('download'), await js("document.querySelectorAll('#report .errors li').length > 0")], [false, true], 'download, errors');
    await shot('2-broken');
  });

  await test('a Latin-1 file is read correctly', async () => {
    await open();
    await choose(LATIN1);
    await until("!document.getElementById('review').hidden");
    equal(await visible('download'), true, 'download');
    has(await js("fetch(document.getElementById('download').href).then((r) => r.text())"), 'été');
  });

  await test('a drawing without a script passes through unchanged', async () => {
    const plain = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><style>rect:hover{fill:red}</style><rect width="9" height="9"/></svg>';
    await open();
    await js(`document.getElementById('source').value = ${JSON.stringify(plain)}; document.getElementById('use-source').click()`);
    await until("document.getElementById('file-status').textContent.includes('is ready')");
    equal(await js("fetch(document.getElementById('download').href).then((r) => r.text())"), plain, 'changed file');
    equal(await js("document.querySelectorAll('#previews iframe').length"), 2, 'previews');
  });
  await test('pasted source works', async () => {
    await open();
    await js("document.getElementById('paste').open = true");
    await set('source', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><rect width="9" height="9"/><script>var a = 1;</script></svg>');
    await click('use-source');
    await until("!document.getElementById('review').hidden");
    has(await text('file-status'), 'is ready');
  });

  await test('signing in keeps the file and what was typed', async () => {
    await open();
    await choose(FIXTURE);
    await until("!document.getElementById('review').hidden");
    await shot('3-signed-out');
    await click('signin');
    await until("document.getElementById('signed-in')?.checkVisibility() && !document.getElementById('review').hidden", 'the draft to return');
    equal(await text('user'), 'Ada Example', 'user');
    equal(await js("[sessionStorage.length, location.search, document.getElementById('filename').value]"), [0, '', 'fixture.svg'], 'draft and address');
  });

  await test('check, then publish only on the second, explicit click', async () => {
    await signedInWithFile();
    equal(await visible('confirm'), false, 'publish offered before the check');
    await click('check');
    await until("!document.getElementById('confirm').hidden");
    equal(state.calls.map((c) => [c.name, c.csrf]), [['stash', 'csrf-1']], 'calls after the check');
    has(state.calls[0].body, 'filename="drawing.svg"');
    has(state.calls[0].body, 'moon_phases.svg');
    await until("document.activeElement.id === 'confirm'", 'the focus to move to the confirmation');
    has(await text('confirm'), 'public and permanent');
    has(await text('confirm'), 'Moon phases.svg');
    has(await text('confirm'), 'CC BY-SA 4.0');
    await set('categories', 'Moon\n\nAstronomy');
    await shot('4-confirm');
    await click('publish');
    await until("document.querySelector('#publish-result a')");
    const sent = JSON.parse(state.calls[1].body);
    equal([sent.stash, sent.filename, sent.description, sent.license, sent.categories, sent.ownWork],
      ['stash-1', 'Moon phases.svg', 'The phases of the Moon', 'cc-by-sa-4.0', ['Moon', 'Astronomy'], true], 'publish request');
    equal(await visible('confirm'), false, 'publish offered twice');
    await shot('5-published');
  });

  await test('changing the name or the file withdraws the check', async () => {
    await signedInWithFile();
    await click('check');
    await until("!document.getElementById('confirm').hidden");
    await set('filename', 'other.svg');
    equal(await visible('confirm'), false, 'after a new name');
    await click('check');
    await until("!document.getElementById('confirm').hidden");
    await choose(LATIN1);
    await until("document.getElementById('file-status').innerText.includes('plain.svg is ready')");
    equal(await visible('confirm'), false, 'after a new file');
  });

  await test('own work must be confirmed before anything is sent', async () => {
    await signedInWithFile();
    await js("document.getElementById('own').checked = false");
    await click('check');
    await sleep(300);
    equal(state.calls, [], 'calls');
  });

  await test('warnings are shown and block publishing', async () => {
    await signedInWithFile();
    state.stashAnswer = { ok: false, stash: null, filename: 'Moon phases.svg', error: 'Commons raised a warning.', warnings: [{ code: 'exists', message: '<b>Already</b> exists.' }] };
    await click('check');
    await until("document.querySelector('#check-result li')");
    has(await text('check-result'), '<b>Already</b> exists.');
    equal(await visible('confirm'), false, 'publish offered');
    await shot('6-warning');
  });

  await test('a failed publish shows the reason', async () => {
    await signedInWithFile();
    state.publishAnswer = { ok: false, page: null, error: 'Commons refused: blocked.' };
    await click('check');
    await until("!document.getElementById('confirm').hidden");
    await click('publish');
    await until("document.getElementById('publish-result').innerText.includes('refused')");
  });

  await test('an expired session asks to sign in again; signing out works', async () => {
    await signedInWithFile();
    await click('signout');
    await until("document.getElementById('signed-out').checkVisibility()");
    equal(state.calls.map((c) => c.name), ['logout'], 'calls');
    await signedInWithFile();
    state.user = null;
    await click('check');
    await until("document.getElementById('signed-out').checkVisibility()");
    equal([await visible('signin-message'), await text('signin-message')], [true, 'Sign in first.'], 'reason');
    await until("document.activeElement.id === 'signin'", 'the focus to move to the sign-in button');
  });
} finally {
  ws?.close();
  const exited = new Promise((r) => { chrome.once('exit', r); });
  chrome.kill();
  await Promise.race([exited, sleep(3000)]);
  chrome.kill('SIGKILL');
  server.close();
  server.closeAllConnections();
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exitCode = failed ? 1 : 0;
