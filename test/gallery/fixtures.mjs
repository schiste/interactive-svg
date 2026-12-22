// A synthetic catalogue: fourteen small drawings, all served by the test's own server.

export const CATEGORIES = ['Interactive SVG', 'Interactive 3D SVG', 'SVG games'];

// name, author, declared size in bytes, collections (indices into CATEGORIES), kind
export const FILES = [
  ['Amber gears', 'Zed Young', 3000, [0, 1], 'smil'],
  ['Binary clock', 'Ada Lovelace', 900 * 1024, [0], 'script'], // too big to start by itself
  ['Click lamp', 'bob stone', 1000, [0], 'smil'],
  ['Cube net', 'Cmglee', 5000, [0, 1], 'css'],
  ['Delta river', '', 7000, [0], 'static'], // no author
  ['Echo chamber', 'Ada Byron', 2000, [0, 2], 'script'],
  ['Hover swatch', 'Cmglee', 1500, [0], 'css'],
  ['Maze runner', 'Eve Adams', 8000, [0, 2], 'script'],
  ['Orbit model', 'Cmglee', 4000, [0, 1], 'css'],
  ['Pendulum wave', 'Ada Lovelace', 6000, [0], 'smil'],
  ['Quartz lattice', 'Zed Young', 650 * 1024, [0, 1], 'css'], // too big to start by itself
  ['Tic tac toe', 'Nina Park', 9000, [0, 2], 'script'],
  ['Zebra crossing', 'Omar Diaz', 2500, [0], 'static'],
  ['Zebra herd map', 'Nina Park', 3500, [0], 'static'],
];

export const DESCRIPTIONS = {
  'Delta river': 'Braided outwash channels with glacier moraine deposits.',
  'Pendulum wave': 'Fifteen bobs drifting in and out of phase.',
};

const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="120" viewBox="0 0 200 120">${body}</svg>`;

// The two drawings the demo tour must play. Their scripts only watch and report to the page:
// they add nothing the tour could take for a target.
const WATCHED = {
  'Click lamp': svg(`<rect id="lamp" x="20" y="20" width="160" height="80" fill="blue"><set id="on" attributeName="fill" to="red" begin="lamp.click"/></rect>
    <script>document.getElementById('on').addEventListener('beginEvent', () => parent.postMessage({ probe: 'smil' }, '*'));</script>`),
  'Hover swatch': svg(`<style>.swatch { fill: blue } .swatch:hover { fill: red }</style><rect class="swatch" x="20" y="20" width="160" height="80"/>
    <script>let lit = false; setInterval(() => {
      const now = getComputedStyle(document.querySelector('.swatch')).fill === 'rgb(255, 0, 0)';
      if (now !== lit) { lit = now; if (now) parent.postMessage({ probe: 'css' }, '*'); }
    }, 50);</script>`),
};

export const drawing = (name) => WATCHED[name] || svg(`<rect x="20" y="20" width="160" height="80" fill="teal"/><text x="24" y="60">${name}</text>`);

export const fileName = (name) => `${name.replaceAll(' ', '_')}.svg`;

export const catalog = (origin) => ({
  version: 2,
  built: 'test',
  categories: CATEGORIES,
  files: FILES.map(([n, a, s, c, k]) => ({
    n, f: fileName(n), h: 'x', w: 200, ht: 120, s, a, l: 'CC BY-SA 4.0', lu: 'https://creativecommons.org/licenses/by-sa/4.0', c, k,
    u: `${origin}/svg/${fileName(n)}`, t: `${origin}/thumb/${fileName(n)}`,
  })),
});

// ---- The Commons API, for when catalog.json is missing -------------------------------------------
// The root category answers in two pages; "Shared map" is also in the subcategory.
export function commonsApi(origin, params) {
  const page = (name, extra = {}) => ({
    title: `File:${name}.svg`,
    imageinfo: [{
      mime: 'image/svg+xml', url: `${origin}/svg/${fileName(name)}?utm=1`, thumburl: `${origin}/thumb/${fileName(name)}`,
      width: 200, height: 120, size: 1234, descriptionurl: `https://commons.wikimedia.org/wiki/File:${fileName(name)}`,
      extmetadata: {
        Artist: { value: '<a href="/wiki/User:G">Grace</a> <b>Hopper</b>' },
        ImageDescription: { value: `<p>First line about ${name}.</p><p>Second line.</p>` },
        LicenseShortName: { value: 'CC0' },
        LicenseUrl: { value: 'javascript:alert(1)' },
      },
      ...extra,
    }],
  });
  if (params.get('list') === 'categorymembers') return { query: { categorymembers: [{ title: 'Category:SVG games' }] } };
  if (params.get('gcmtitle') === 'Category:SVG games') return { query: { pages: [page('Shared map'), page('Sub only game')] } };
  if (params.get('gcmtitle') !== 'Category:Interactive SVG') return { error: { info: 'unknown category' } };
  if (params.get('gcmcontinue') === 'page2') return { query: { pages: [page('Second page file'), page('A photo', { mime: 'image/jpeg' })] } };
  return { continue: { gcmcontinue: 'page2', continue: 'gcmcontinue||' }, query: { pages: [page('First page file'), page('Shared map')] } };
}
