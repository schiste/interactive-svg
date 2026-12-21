// Serves the site with a fake api/ (no wiki is ever contacted). Real assets are used when they
// exist, the stubs in ./stubs otherwise. ASSETS_FROM=dir[:dir] looks in other checkouts first.
//
//   node test/publish/server.mjs [port]     then open http://127.0.0.1:8821/publish.html

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = join(HERE, '../..');
const EXTRA = (process.env.ASSETS_FROM || '').split(':').filter(Boolean);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };

// mode: 'ready' | 'unconfigured' | 'static' (api/ files served as text, as on a static server)
export const state = { mode: 'ready', user: null, calls: [], requests: [], stashAnswer: null, publishAnswer: null };

function api(name, req, body) {
  state.requests.push({ name, method: req.method, origin: req.headers.origin, cookie: req.headers.cookie });
  // The attributes of the real cookie, but Secure, which needs https.
  const cookie = state.user ? { 'Set-Cookie': 'session=1; Path=/; HttpOnly; SameSite=Lax' } : {};
  const json = (data, status = 200) => ({ status, headers: { 'Content-Type': 'application/json', ...cookie }, body: JSON.stringify(data) });
  if (state.mode === 'static') return { status: 200, headers: {}, body: '<?php ...' };
  const configured = state.mode === 'ready';
  if (name === 'session') return json({ configured, user: state.user, csrf: state.user ? 'csrf-1' : null });
  if (name === 'login') {
    state.user = 'Ada Example';
    return { status: 303, headers: { Location: '/publish.html?signin=ok' }, body: '' };
  }
  state.calls.push({ name, csrf: req.headers['x-csrf'], body });
  if (!state.user) return json({ ok: false, error: 'Sign in first.' }, 401);
  if (req.method !== 'POST' || req.headers['x-csrf'] !== 'csrf-1') return json({ ok: false, error: 'CSRF' }, 403);
  if (name === 'logout') { state.user = null; return json({ ok: true }); }
  if (name === 'stash') return json(state.stashAnswer ?? { ok: true, stash: 'stash-1', filename: 'Moon phases.svg', warnings: [], error: null });
  if (name === 'publish') return json(state.publishAnswer ?? { ok: true, page: 'https://commons.wikimedia.org/wiki/File:Example.svg', error: null });
  return json({ ok: false, error: 'unknown' }, 404);
}

async function asset(path) {
  const candidates = [...EXTRA.map((d) => join(d, path)), join(ROOT, path)];
  if (path.startsWith('/assets/')) candidates.push(join(HERE, 'stubs', path.slice('/assets/'.length)));
  for (const c of candidates) {
    try { return await readFile(c); } catch { /* next */ }
  }
  return null;
}

export const server = createServer(async (req, res) => {
  const path = normalize(new URL(req.url, 'http://x').pathname);
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const endpoint = path.match(/^\/api\/(\w+)\.php$/)?.[1];
  if (endpoint) {
    const answer = api(endpoint, req, Buffer.concat(chunks).toString());
    res.writeHead(answer.status, answer.headers).end(answer.body);
    return;
  }
  const body = await asset(path === '/' ? '/index.html' : path);
  res.writeHead(body ? 200 : 404, { 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' }).end(body ?? 'not found');
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(Number(process.argv[2] || 8821), '127.0.0.1');
}
