import { loadCatalog, loadDetails, viewUrl } from './commons.js';
import { liveFrame } from './live.js';

const $ = (id) => document.getElementById(id);
const KIND_TEXT = {
  script: 'Scripted: click, hover or type inside the drawing.',
  smil: 'SMIL animation: some parts play by themselves, others start when clicked or hovered.',
  css: 'Hover its parts to reveal what they highlight.',
  static: 'No interactive markup detected.',
};

// The demo tour inside the frame reports its state (see assets/demo.js).
function tourState(kind, { isvgDemo, targets, spin }) {
  if (spin && isvgDemo === 'playing') return `Playing through its ${targets} views. Move the pointer left and right over it to take over.`;
  if (spin && isvgDemo === 'stopped') return 'Your turn: move the pointer left and right over it to step through its views.';
  if (isvgDemo === 'playing') return `Playing a demo of its ${targets} interactive parts. Move the pointer over the drawing to take over.`;
  if (isvgDemo === 'stopped') return `Your turn: ${KIND_TEXT[kind].charAt(0).toLowerCase()}${KIND_TEXT[kind].slice(1)}`;
  return KIND_TEXT[kind];
}

const name = new URLSearchParams(location.search).get('file') || '';
let handle = null;
let fit = true;
let runCode = false; // set only by the reader's click on "Run code"

async function mount(file) {
  handle?.dispose();
  $('stage').classList.remove('is-live');
  handle = await liveFrame(file.url, { fit, title: file.name, runCode });
  $('stage').append(handle.frame);
  handle.frame.addEventListener('load', () => {
    $('stage').classList.add('is-live');
    performance.mark('isvg:live');
  }, { once: true });
  $('kind').textContent = KIND_TEXT[handle.kind];
  const stored = handle.stored;
  $('run').hidden = !stored || stored.running || Boolean(stored.error);
  if (!$('run').hidden) $('kind').textContent = 'The code in this drawing has not been reviewed; if you run it, it stays isolated from this page, but it could contact another server and reveal your IP address and what you do in the drawing.';
  if (stored?.error) $('kind').textContent = `The code in this drawing cannot run: ${stored.error}.`;
  const kind = handle.kind;
  const frame = handle.frame;
  onmessage = (e) => {
    // The drawing may post anything: only known states and a real number reach the page.
    if (e.source !== frame.contentWindow || !['playing', 'stopped', 'none'].includes(e.data?.isvgDemo)) return;
    if (Number.isSafeInteger(e.data.targets)) $('kind').textContent = tourState(kind, e.data);
  };
}

function describe(file, files) {
  document.title = `${file.name} · Interactive SVG`;
  $('title').textContent = file.name;
  $('description').textContent = file.description || '…';
  $('artist').textContent = file.artist || 'Unknown';
  const lic = $('license');
  lic.textContent = file.license || 'See Commons';
  lic.href = file.licenseUrl || file.page;
  $('commons').href = file.page;
  $('raw').href = file.url;
  $('dims').textContent = `${file.width} × ${file.height} · ${(file.size / 1024).toFixed(0)} KB`;
  $('stage').style.setProperty('--ratio', `${file.width} / ${file.height}`);
  $('stage').style.backgroundImage = `url("${file.thumb}")`;

  const i = files.indexOf(file);
  const prev = files[(i - 1 + files.length) % files.length];
  const next = files[(i + 1) % files.length];
  $('prev').href = viewUrl(prev);
  $('prev').querySelector('span').textContent = prev.name;
  $('next').href = viewUrl(next);
  $('next').querySelector('span').textContent = next.name;
  addEventListener('keydown', (e) => {
    if (e.target !== document.body) return;
    if (e.key === 'ArrowLeft') location.href = viewUrl(prev);
    if (e.key === 'ArrowRight') location.href = viewUrl(next);
  });
}

function controls(file) {
  $('restart').addEventListener('click', () => mount(file));
  $('run').addEventListener('click', () => { runCode = true; mount(file); });
  $('fit').addEventListener('click', (e) => {
    fit = !fit;
    e.currentTarget.textContent = fit ? 'Actual size' : 'Fit to stage';
    $('stage').classList.toggle('actual', !fit);
    mount(file);
  });
  $('fullscreen').addEventListener('click', () => $('stage').requestFullscreen?.());
}

try {
  const { files } = await loadCatalog();
  const file = files.find((f) => f.name === name);
  if (!file) throw new Error('not in category');
  describe(file, files);
  controls(file);
  // The description arrives in parallel with the drawing, never ahead of it.
  loadDetails([file])
    .catch(() => {})
    .then(() => { $('description').textContent = file.description || 'No description on Commons.'; });
  await mount(file);
  document.body.classList.remove('loading');
} catch (err) {
  $('title').textContent = 'Not found';
  $('description').textContent = `“${name}” is not in Category:Interactive SVG, or Commons could not be reached.`;
  document.body.classList.remove('loading');
  console.error(err);
}
