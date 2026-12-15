import { loadCatalog, viewUrl } from './commons.js';
import { liveFrame } from './live.js';

const $ = (id) => document.getElementById(id);
const KIND_TEXT = {
  script: 'Scripted: click, hover or type inside the drawing.',
  smil: 'SMIL animation: it plays by itself, and some react to clicks.',
  css: 'CSS interaction: hover or click its parts.',
  static: 'No interactive markup detected.',
};

const name = new URLSearchParams(location.search).get('file') || '';
let handle = null;
let fit = true;

async function mount(file) {
  handle?.dispose();
  $('stage').classList.remove('is-live');
  handle = await liveFrame(file.url, { fit, title: file.name });
  $('stage').append(handle.frame);
  handle.frame.addEventListener('load', () => $('stage').classList.add('is-live'), { once: true });
  $('kind').textContent = KIND_TEXT[handle.kind];
}

function describe(file, files) {
  document.title = `${file.name} · Interactive SVG`;
  $('title').textContent = file.name;
  $('description').textContent = file.description || 'No description on Commons.';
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
  await mount(file);
  document.body.classList.remove('loading');
} catch (err) {
  $('title').textContent = 'Not found';
  $('description').textContent = `“${name}” is not in Category:Interactive SVG, or Commons could not be reached.`;
  document.body.classList.remove('loading');
  console.error(err);
}
