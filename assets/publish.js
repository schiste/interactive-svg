// publish.html: clean a scripted SVG, compare it with the original, download it, and publish it
// to Commons from the author's account. The contract is docs/PUBLISHING.md. Everything up to
// the download happens in the browser; only "Check with Commons" sends the file anywhere.

import { buildDocument, loadWhenLaidOut, readBehaviour } from './behaviour.js';
import { checkSvg } from './commons-filter.js';
import { encode } from './encoder.js';
import { fitRoot, loadIsolated } from './live.js';
import { scanXml } from './xml-scan.js';

const MAX_BYTES = 10 * 1024 * 1024; // as SvgCheck::MAX_BYTES in api/lib/svgcheck.php
const DRAFT_KEY = 'isvg-publish-draft';
const FIELDS = ['filename', 'description', 'date', 'license', 'categories'];
const $ = (id) => document.getElementById(id);

let session = { configured: false, user: null, csrf: null };
let file = null; // { name, text, svg }: svg is the cleaned file, or null if it cannot be made
let stash = null; // { id, filename }: what Commons has checked
let downloadUrl = null;

function el(tag, text, className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

function say(id, message, isError = false) {
  $(id).replaceChildren(...(message ? [el('p', message, isError ? 'error' : '')] : []));
}

// ---- 1. The file -----------------------------------------------------------------------------

// Old files may declare another encoding. Text is Unicode from here on, so the declaration goes.
function decodeSvg(buffer) {
  const bytes = new Uint8Array(buffer);
  const bom = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null;
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 200));
  const declared = head.match(/^(?:ï»¿)?<\?xml[^>]*?encoding\s*=\s*["']([^"']+)["']/)?.[1];
  const text = new TextDecoder(bom ?? declared ?? 'utf-8', { fatal: true }).decode(buffer);
  return text.replace(/^(<\?xml[^>]*?)\s+encoding\s*=\s*["'][^"']*["']/, '$1');
}

// What api/lib/svgcheck.php refuses although Commons may accept it, so that authors learn it here
// and not after they have signed in. Returns the reason, or null.
function notPublishable(svg) {
  for (const { type, start, end, name } of scanXml(svg)) {
    if (type === 'doctype' && /\[\s*[^\s\]]/.test(svg.slice(start, end))) return 'it declares XML entities in its DOCTYPE';
    if (type === 'pi' && start > 0 && /^xml/i.test(name)) return `it has a <?${name}?> instruction`;
  }
  return null;
}

async function chooseFile(chosen) {
  if (!chosen) return;
  if (!/\.svg$/i.test(chosen.name)) return say('file-status', 'Choose a file whose name ends in .svg.', true);
  if (chosen.size > MAX_BYTES) return say('file-status', 'The file is larger than 10 MB.', true);
  let text;
  try {
    text = decodeSvg(await chosen.arrayBuffer());
  } catch {
    return say('file-status', 'The file could not be read as text. Save it as UTF-8 and try again.', true);
  }
  await load(chosen.name, text);
}

async function load(name, text) {
  const mine = { name, text, svg: null, barrier: null };
  file = mine;
  dropStash();
  say('publish-result', '');
  $('review').hidden = true;
  say('file-status', `Preparing ${name}…`);
  let result;
  let refusals = [];
  try {
    result = await encode(text);
    // Hover effects and SMIL need no script: such a drawing goes to Commons as it is.
    if (result.svg === null && result.errors.length === 1 && result.errors[0].code === 'no-code') {
      result = { ...result, svg: text, errors: [], changes: [{ message: 'The drawing has no script, so nothing had to be moved.' }] };
    }
    if (result.svg !== null) {
      refusals = checkSvg(result.svg);
      mine.barrier = notPublishable(result.svg);
      if (mine.barrier) result.warnings.push({ message: `This site cannot publish the file for you: ${mine.barrier}. Remove that, or download the file and upload it on Commons yourself.` });
    }
  } catch (err) {
    console.error(err);
    result = { svg: null, code: null, changes: [], warnings: [], errors: [{ message: `This page could not process the file: ${err.message}` }] };
  }
  if (file !== mine) return; // another file was chosen meanwhile
  mine.svg = result.svg;
  if (!$('filename').value || $('filename').dataset.suggested === $('filename').value) {
    $('filename').value = $('filename').dataset.suggested = name;
  }
  await showReview(mine, result, refusals);
  if (file !== mine) return;
  say('file-status', result.svg === null
    ? `${name} was not converted. The reason is below.`
    : `${name} is ready.`, result.svg === null);
  updateForm();
}

// ---- 2. Comparison, report, download ---------------------------------------------------------

// Anything here may still hold a script, and a document opened in its own tab leaves its sandbox.
// So this page makes no blob: URL of a document type, because that document would have this site's
// origin and could use the author's session. data: and srcdoc documents never have it.
function dataUrl(svg) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
  });
}

// The sandbox of live.js: scripts run, but with an opaque origin.
function sandbox(title) {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.className = 'live-frame';
  frame.title = title;
  return frame;
}

function documentFrame(title, svg) {
  const frame = sandbox(title);
  loadIsolated(frame, svg);
  return frame;
}

// As in live.js: a drawing with a fixed size scales to its frame.
function fitted(svgText) {
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  const root = doc.documentElement;
  if (doc.querySelector('parsererror') || root.localName !== 'svg') return svgText;
  fitRoot(root);
  return new XMLSerializer().serializeToString(doc);
}

async function rebuilt(svg, title) {
  if (!await readBehaviour(svg)) return documentFrame(title, fitted(svg)); // no script to rebuild
  const frame = sandbox(title);
  loadWhenLaidOut(frame, buildDocument(svg, { fit: true })); // code may measure the drawing
  return frame;
}

// A file that already has a behaviour block runs from it; any other runs as the document it is.
async function original(text, title) {
  const stored = await readBehaviour(text).catch(() => null);
  return stored ? rebuilt(text, title) : documentFrame(title, fitted(text));
}

async function fill(id, make) {
  const stage = $(id);
  stage.classList.remove('is-live');
  try {
    const content = await make();
    if (content.localName === 'iframe') stage.classList.add('is-live');
    return () => stage.replaceChildren(content);
  } catch (err) {
    return () => stage.replaceChildren(el('p', `No preview: ${err.message}`));
  }
}

async function showReview(mine, { svg, changes, warnings, errors }, refusals) {
  // Without a cleaned file there is nothing to compare; the report says why.
  const placed = svg === null ? [] : await Promise.all([
    fill('original', () => original(mine.text, 'Original drawing')),
    fill('rebuilt', () => rebuilt(svg, 'Drawing rebuilt from the cleaned file')),
    fill('still', async () => {
      const img = document.createElement('img');
      img.alt = 'The cleaned drawing without its code';
      img.src = await dataUrl(svg);
      return img;
    }),
  ]);
  if (file !== mine) return;
  placed.forEach((place) => place());
  $('previews').hidden = svg === null;

  const list = (title, items, className) => {
    if (!items.length) return null;
    const box = el('div', '', className);
    const ul = document.createElement('ul');
    ul.append(...items.map((i) => el('li', i.message)));
    box.append(el('h3', title), ul);
    return box;
  };
  $('report').replaceChildren(...[
    list('Why the file was not converted', errors, 'errors'),
    list('Commons would probably refuse this file', refusals, 'refusals'),
    list('Please check', warnings, 'warnings'),
    list('What changed', changes, 'changes'),
    svg !== null && !changes.length ? el('p', 'Nothing had to change.') : null,
    svg !== null && !refusals.length ? el('p', 'Commons’ known upload rules: no problem found.') : null,
  ].filter(Boolean));

  $('download-box').hidden = svg === null;
  URL.revokeObjectURL(downloadUrl);
  downloadUrl = null;
  $('download').removeAttribute('href');
  if (svg !== null) {
    // Not an SVG type: opened in a tab instead of saved, it must not become a document either.
    downloadUrl = URL.createObjectURL(new Blob([svg], { type: 'application/octet-stream' }));
    $('download').href = downloadUrl;
    $('download').download = mine.name;
  }
  $('review').hidden = false;
}

// ---- 3. Signing in, checking, publishing -----------------------------------------------------

async function api(path, options = {}) {
  let response;
  try {
    response = await fetch(`api/${path}`, { ...options, headers: { ...options.headers, ...(session.csrf && { 'X-CSRF': session.csrf }) } });
  } catch {
    throw new Error('This site did not answer. Check your connection.');
  }
  const data = await response.json().catch(() => null);
  if (!data) throw new Error('This site gave an answer that cannot be read.');
  if (response.status === 401) {
    session = { ...session, user: null, csrf: null };
    dropStash();
    showSession(); // hides the form and the messages in it
    say('signin-message', data.error || 'Your sign-in has expired. Sign in again.', true);
  }
  return data;
}

function showSession() {
  const { configured, user } = session;
  $('unavailable').hidden = configured;
  $('signed-out').hidden = !configured || Boolean(user);
  $('signed-in').hidden = !configured || !user;
  $('user').textContent = $('confirm-user').textContent = user ?? '';
  updateForm();
}

function updateForm() {
  $('check').disabled = !file?.svg || Boolean(file.barrier);
  $('check-hint').textContent = file?.barrier ? `This site cannot publish this file: ${file.barrier}.` : file?.svg
    ? 'Sends the file to Commons for its automatic checks. This does not publish it.'
    : 'Choose a file in step 1 first.';
}

// The check holds for one file under one name.
function dropStash() {
  stash = null;
  $('confirm').hidden = true;
  say('check-result', '');
}

function showConfirm() {
  $('confirm').hidden = !stash;
  if (!stash) return;
  $('confirm-name').textContent = stash.filename;
  $('confirm-license').textContent = $('license').selectedOptions[0].textContent.split(':')[0];
}

async function busy(work) {
  $('fields').disabled = $('publish').disabled = $('signout').disabled = $('file').disabled = true;
  try {
    await work();
  } finally {
    $('fields').disabled = $('publish').disabled = $('signout').disabled = $('file').disabled = false;
    updateForm();
  }
}

async function check() {
  dropStash();
  say('publish-result', '');
  say('check-result', 'Commons is checking the file…');
  const mine = file;
  const body = new FormData();
  body.append('filename', $('filename').value);
  body.append('file', new File([mine.svg], 'drawing.svg', { type: 'image/svg+xml' }));
  try {
    const answer = await api('stash.php', { method: 'POST', body });
    if (file !== mine) return;
    if (answer.filename) $('filename').value = answer.filename;
    say('check-result', answer.ok ? '' : answer.error || 'Commons did not accept the file.', true);
    if (answer.warnings?.length) {
      const ul = document.createElement('ul');
      ul.append(...answer.warnings.map((w) => el('li', w.message ?? String(w))));
      $('check-result').append(ul);
    }
    if (answer.ok) stash = { id: answer.stash, filename: answer.filename ?? $('filename').value };
    showConfirm();
  } catch (err) {
    say('check-result', err.message, true);
  }
}

async function publish() {
  if (!stash || !$('form').reportValidity()) return;
  const request = {
    stash: stash.id,
    filename: stash.filename,
    description: $('description').value,
    date: $('date').value,
    license: $('license').value,
    categories: $('categories').value.split('\n').map((c) => c.trim()).filter(Boolean),
    ownWork: $('own').checked,
  };
  say('publish-result', 'Publishing…');
  try {
    const answer = await api('publish.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
    if (!answer.ok) return say('publish-result', answer.error || 'Commons did not publish the file.', true);
    dropStash();
    say('publish-result', 'Published. ');
    if (/^https:\/\//.test(answer.page)) {
      const link = el('a', `See ${request.filename} on Commons`);
      link.href = answer.page;
      $('publish-result').firstChild.append(link, '. This gallery lists it after its next hourly update.');
    }
  } catch (err) {
    say('publish-result', `${err.message} Look at your uploads on Commons before you try again: the file may be public.`, true);
  }
}

// Signing in leaves the page. The draft waits in this tab's sessionStorage, which the sandboxed
// previews cannot read, and is removed as soon as it is back on the page.
function saveDraft() {
  const fields = Object.fromEntries(FIELDS.map((f) => [f, $(f).value]));
  sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ name: file?.name, text: file?.text, fields }));
}

async function restoreDraft() {
  const raw = sessionStorage.getItem(DRAFT_KEY);
  sessionStorage.removeItem(DRAFT_KEY);
  if (!raw) return;
  const { name, text, fields } = JSON.parse(raw);
  for (const f of FIELDS) if (fields[f]) $(f).value = fields[f];
  if (text) await load(name, text);
}

const SIGNIN_MESSAGES = {
  cancelled: 'You cancelled the sign-in. Nothing was shared.',
  failed: 'Signing in did not work. Try again.',
};

async function start() {
  const now = new Date();
  $('date').value = new Date(now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const outcome = new URLSearchParams(location.search).get('signin');
  if (outcome) {
    history.replaceState(null, '', location.pathname);
    if (Object.hasOwn(SIGNIN_MESSAGES, outcome)) say('signin-message', SIGNIN_MESSAGES[outcome], true);
  }
  const asked = api('session.php').then((s) => ({ configured: s.configured === true, user: s.user ?? null, csrf: s.csrf ?? null }))
    .catch(() => session); // no backend here: the download path still works
  await restoreDraft().catch((err) => console.warn(err));
  session = await asked;
  showSession();
}

$('file').addEventListener('change', (e) => {
  chooseFile(e.target.files[0]);
  e.target.value = ''; // so choosing the same file again, after editing it, works
});
for (const type of ['dragenter', 'dragover']) $('drop').addEventListener(type, () => $('drop').classList.add('over'));
for (const type of ['dragleave', 'drop']) $('drop').addEventListener(type, () => $('drop').classList.remove('over'));
// Anywhere on the page: a near miss must not make the browser leave it.
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => {
  e.preventDefault();
  if (!$('file').disabled) chooseFile(e.dataTransfer.files[0]);
});
$('use-source').addEventListener('click', () => {
  const text = $('source').value.trim();
  if (!text) return say('file-status', 'Paste the SVG source first.', true);
  if (!$('file').disabled) load('drawing.svg', text);
});
$('filename').addEventListener('input', dropStash);
$('license').addEventListener('change', showConfirm);
$('form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (file?.svg && !file.barrier) busy(check).then(() => {
    // Disabling the form dropped the focus. Failures are announced by #check-result.
    if (session.user) $(stash ? 'confirm' : 'check').focus();
    else $('signin').focus();
  });
});
$('publish').addEventListener('click', () => busy(publish));
$('signin').addEventListener('click', (e) => {
  if (e.currentTarget.dataset.warned) return;
  try {
    saveDraft();
  } catch {
    e.preventDefault();
    e.currentTarget.dataset.warned = '1';
    say('signin-message', 'This file is too large to keep while you sign in. Sign in now, then choose it again.');
  }
});
$('signout').addEventListener('click', () => busy(async () => {
  try {
    const answer = await api('logout.php', { method: 'POST' });
    if (!answer.ok) throw new Error(answer.error);
    dropStash();
    session = { ...session, user: null, csrf: null };
    showSession();
  } catch (err) {
    say('check-result', `You are still signed in. ${err.message}`, true);
  }
}));

start();
