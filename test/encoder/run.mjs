// Runs the encoder and Commons-filter tests in headless Chrome, with a fresh profile.
//
//   node test/encoder/run.mjs            the rule tests
//   node test/encoder/run.mjs --real     also the scripted files of Category:Interactive SVG
//
// --real downloads the files (one per second) into test/encoder/cache/, which git ignores.

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CACHE = join(ROOT, 'test/encoder/cache');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const [HTTP_PORT, CDP_PORT] = [8811, 8812];
const TYPES = { '.js': 'text/javascript', '.html': 'text/html', '.svg': 'text/plain', '.json': 'application/json' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function realFiles() {
  if (!process.argv.includes('--real')) return [];
  mkdirSync(CACHE, { recursive: true });
  const files = JSON.parse(readFileSync(join(ROOT, 'catalog.json'), 'utf8')).files.filter((f) => f.k === 'script');
  for (const { f, h } of files) {
    if (existsSync(join(CACHE, f))) continue;
    const res = await fetch(`https://upload.wikimedia.org/wikipedia/commons/${h}/${encodeURIComponent(f)}`, { headers: { 'User-Agent': 'interactive-svg-dev/1.0' } });
    if (!res.ok) throw new Error(`${f}: HTTP ${res.status}`);
    writeFileSync(join(CACHE, f), Buffer.from(await res.arrayBuffer()));
    await sleep(1000);
  }
  return files.map((f) => f.f);
}

function serve() {
  const server = createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    try {
      const body = readFileSync(join(ROOT, path));
      res.writeHead(200, { 'Content-Type': `${TYPES[extname(path)] ?? 'application/octet-stream'}; charset=utf-8` });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((r) => { server.listen(HTTP_PORT, '127.0.0.1', () => r(server)); });
}

async function connect() {
  for (let i = 0; i < 600; i++) {
    try {
      const page = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()).find((t) => t.type === 'page');
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
        let id = 0;
        const waiting = new Map();
        ws.onmessage = (m) => {
          const msg = JSON.parse(m.data);
          waiting.get(msg.id)?.(msg);
          waiting.delete(msg.id);
        };
        return (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
      }
    } catch { /* not up yet */ }
    await sleep(100);
  }
  throw new Error('Chrome did not start');
}

const real = await realFiles();
const server = await serve();
const profile = mkdtempSync(join(tmpdir(), 'isvg-encoder-'));
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let failed = 1;
try {
  const send = await connect();
  await send('Page.enable');
  await send('Page.navigate', { url: `http://127.0.0.1:${HTTP_PORT}/test/encoder/page.html` });
  await sleep(500);
  const reply = await send('Runtime.evaluate', {
    awaitPromise: true, returnByValue: true,
    expression: `import('/test/encoder/cases.js').then((m) => m.run(${JSON.stringify(real)}))`,
  });
  const results = reply.result?.result?.value;
  if (!Array.isArray(results)) throw new Error(JSON.stringify(reply).slice(0, 2000));
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? `\n       ${r.detail.replaceAll('\n', '\n       ')}` : ''}`);
  failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
} catch (error) {
  console.error(error);
} finally {
  const gone = new Promise((r) => { chrome.once('exit', r); });
  chrome.kill('SIGKILL');
  await gone;
  await sleep(300);
  server.close();
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
process.exit(failed ? 1 : 0);
