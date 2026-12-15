// Cold-load benchmark: fresh Chrome profile per run, reduced motion off, numbers from the
// page's own performance marks (isvg:*) plus DevTools network accounting.
//
//   node bench/bench.mjs [url] [runs] [settleSeconds]
//   node bench/bench.mjs http://127.0.0.1:8791/ 3 12

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://127.0.0.1:8791/';
const RUNS = Number(process.argv[3] || 3);
const SETTLE_S = Number(process.argv[4] || 12);
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function devtoolsUrl(port) {
  for (let i = 0; i < 50; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* not up yet */ }
    await sleep(200);
  }
  throw new Error('Chrome did not expose a page target');
}

function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const waiting = new Map();
  const handlers = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
    else if (msg.method) handlers.forEach((h) => h(msg));
  };
  const opened = new Promise((r) => { ws.onopen = r; });
  return {
    opened,
    on: (h) => handlers.push(h),
    send: (method, params = {}) => new Promise((r) => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); }),
    close: () => ws.close(),
  };
}

// Groups requests so the report says where the bytes and time go.
function kindOf(url) {
  if (url.includes('api.php')) return 'api';
  if (url.includes('/thumb/')) return 'thumb';
  if (url.includes('upload.wikimedia.org')) return 'svg';
  if (url.startsWith(URL_.replace(/[^/]*$/, '')) || url.includes('toolforge.org')) return 'site';
  return 'other';
}

async function run(port) {
  const profile = mkdtempSync(join(tmpdir(), 'isvg-bench-'));
  const chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--force-prefers-no-reduced-motion', '--window-size=1400,900', '--no-first-run', 'about:blank',
  ], { stdio: 'ignore' });
  try {
    const c = cdp(await devtoolsUrl(port));
    await c.opened;
    const reqs = new Map();
    c.on(({ method, params }) => {
      if (method === 'Network.requestWillBeSent') reqs.set(params.requestId, { url: params.request.url, t0: params.timestamp });
      if (method === 'Network.loadingFinished' && reqs.has(params.requestId)) Object.assign(reqs.get(params.requestId), { t1: params.timestamp, bytes: params.encodedDataLength });
    });
    await c.send('Network.enable');
    await c.send('Page.enable');
    await c.send('Network.setCacheDisabled', { cacheDisabled: false });
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `
      window.__longTasks = 0; window.__longCount = 0;
      new PerformanceObserver((l) => { for (const e of l.getEntries()) { window.__longTasks += e.duration - 50; window.__longCount++; } })
        .observe({ type: 'longtask', buffered: true });` });
    const navStart = Date.now() / 1000;
    await c.send('Page.navigate', { url: URL_ });
    await sleep(SETTLE_S * 1000);
    const evalRes = await c.send('Runtime.evaluate', { returnByValue: true, expression: `(() => {
      const m = (n) => performance.getEntriesByName(n).map((e) => Math.round(e.startTime));
      const nav = performance.getEntriesByType('navigation')[0];
      return { dcl: Math.round(nav.domContentLoadedEventEnd), catalog: m('isvg:catalog')[0], thumbs: m('isvg:thumb'), live: m('isvg:live'),
               blockingMs: Math.round(window.__longTasks), longTasks: window.__longCount };
    })()` });
    c.close();
    if (!evalRes.result?.result?.value) throw new Error(`page evaluation failed: ${JSON.stringify(evalRes).slice(0, 600)}`);
    const result = evalRes.result.result;
    const v = result.value;
    const byKind = {};
    for (const r of reqs.values()) {
      const k = kindOf(r.url);
      byKind[k] ??= { n: 0, kb: 0 };
      byKind[k].n++;
      byKind[k].kb += (r.bytes || 0) / 1024;
    }
    for (const k in byKind) byKind[k].kb = Math.round(byKind[k].kb);
    const nth = (a, i) => (a.length > i ? a.sort((x, y) => x - y)[i] : null);
    return {
      catalogMs: v.catalog ?? null,
      firstThumbMs: nth(v.thumbs, 0),
      eighthThumbMs: nth(v.thumbs, 7),
      firstLiveMs: nth(v.live, 0),
      lastLiveMs: v.live.length ? Math.max(...v.live) : null,
      liveCount: v.live.length,
      blockingMs: v.blockingMs,
      longTasks: v.longTasks,
      net: byKind,
      navStart,
    };
  } finally {
    chrome.kill('SIGKILL');
    await sleep(300);
    rmSync(profile, { recursive: true, force: true });
  }
}

const results = [];
for (let i = 0; i < RUNS; i++) {
  const r = await run(9400 + i);
  delete r.navStart;
  results.push(r);
  console.log(JSON.stringify(r));
}
const med = (k) => {
  const xs = results.map((r) => r[k]).filter((x) => x != null).sort((a, b) => a - b);
  return xs.length ? xs[xs.length >> 1] : null;
};
console.log('MEDIAN', JSON.stringify(Object.fromEntries(
  ['catalogMs', 'firstThumbMs', 'eighthThumbMs', 'firstLiveMs', 'lastLiveMs', 'liveCount', 'blockingMs'].map((k) => [k, med(k)]))));
