// The card markup shared by the gallery and the "related drawings" row of the detail page.
// Nothing sits on top of the drawing: kind, live state and credit are captions below it.
import { viewUrl } from './commons.js';

export const KIND_LABEL = { script: 'Scripted', smil: 'Animated', css: 'Hover', static: 'Static' };

// Commons pre-renders standard widths only (330, 500...); other widths are refused.
export function thumbSrcset(thumb) {
  if (!/\/500px-[^/]+$/.test(thumb)) return '';
  return `${thumb.replace('/500px-', '/330px-')} 330w, ${thumb} 500w`;
}

export function setThumb(img, file, sizes) {
  const srcset = thumbSrcset(file.thumb);
  if (srcset) {
    img.sizes = sizes;
    img.srcset = srcset;
  }
  img.src = file.thumb;
}

// Licences require the credit: it is always shown whole, never cut with an ellipsis.
export function setCredit(el, file) {
  const licence = document.createElement('span');
  licence.className = 'licence';
  licence.textContent = file.license || 'licence on Commons';
  el.replaceChildren(`${file.artist || 'Author named on Commons'}, `, licence);
}

export function setKind(card, kind) {
  card.dataset.kind = kind;
  const badge = card.querySelector('.badge');
  badge.textContent = KIND_LABEL[kind] || '';
  badge.hidden = !badge.textContent;
}

const template = document.createElement('template'); // cloned: parsing it once per card is slower
template.innerHTML = `
  <a class="card">
    <div class="stage"><img alt="" loading="lazy" decoding="async"></div>
    <div class="meta">
      <h3></h3>
      <p class="sub"></p>
      <p class="facts"><span class="state"></span><span class="badge" hidden></span></p>
    </div>
  </a>`;

let uid = 0;

export function cardElement(file, { eager = false } = {}) {
  const a = document.importNode(template.content, true).firstElementChild;
  const id = `card${uid++}`;
  a.href = viewUrl(file);
  a.file = file;
  a.setAttribute('aria-labelledby', `${id}t`);
  a.setAttribute('aria-describedby', `${id}c`);
  const img = a.querySelector('img');
  if (eager) { // above the fold: don't wait for lazy-load layout, fetch first
    img.loading = 'eager';
    img.fetchPriority = 'high';
  }
  setThumb(img, file, '(max-width: 600px) 100vw, 330px');
  const title = a.querySelector('h3');
  title.id = `${id}t`;
  title.textContent = file.name;
  title.title = file.name; // the longest titles are cut after four lines
  const credit = a.querySelector('.sub');
  credit.id = `${id}c`;
  setCredit(credit, file);
  if (file.kind) setKind(a, file.kind);
  return a;
}
