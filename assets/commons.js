// Commons API access: list the category tree, describe each file, cache the result.
// Everything runs in the browser; the Commons API allows anonymous CORS with origin=*.

export const ROOT_CATEGORY = 'Category:Interactive SVG';
const API = 'https://commons.wikimedia.org/w/api.php';
const CACHE_KEY = 'isvg:catalog:v4'; // v4: compact catalog.json; drops older caches
const DETAILS_KEY = 'isvg:details:v1';
const CACHE_TTL_MS = 60 * 60 * 1000; // one hour
// Longer than the builder may hold a list back (SHRINK_RUNS in tools/build_catalog.py).
const STALE_MS = 6 * 60 * 60 * 1000;

async function api(params) {
  const url = new URL(API);
  const all = { format: 'json', formatversion: '2', origin: '*', ...params };
  for (const [k, v] of Object.entries(all)) url.searchParams.set(k, v);
  // Wikimedia asks browser clients to identify themselves with Api-User-Agent.
  const res = await fetch(url, { headers: { 'Api-User-Agent': 'interactive-svg (https://interactive-svg.toolforge.org/)' } });
  if (!res.ok) throw new Error(`Commons API ${res.status}`);
  const data = await res.json();
  if (data.error) throw new Error(`Commons API: ${data.error.info}`); // sent with status 200
  return data;
}

// Follows the API's `continue` protocol until every page is collected.
async function apiAll(params, collect) {
  let cont = {};
  do {
    const data = await api({ ...params, ...cont });
    collect(data);
    cont = data.continue || null;
  } while (cont);
}

async function subcategories(category) {
  const out = [];
  await apiAll(
    { action: 'query', list: 'categorymembers', cmtitle: category, cmtype: 'subcat', cmlimit: '500' },
    (d) => out.push(...d.query.categorymembers.map((m) => m.title)),
  );
  return out;
}

// Commons metadata fields are HTML; we only ever display them as plain text.
function plain(html) {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(String(html), 'text/html');
  // Tags that separate words on the page. Same list in tools/build_catalog.py.
  for (const e of doc.querySelectorAll('br, p, div, li, ul, ol, dl, dt, dd, table, tr, td, th, hr')) { e.before(' '); e.after(' '); }
  return (doc.body.textContent || '').replace(/\s+/g, ' ').trim();
}

// Metadata is wiki-editable: only http(s) URLs may reach an href, src or CSS url().
function safeUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : '';
  } catch {
    return '';
  }
}

async function filesIn(category) {
  const files = [];
  await apiAll(
    {
      action: 'query', generator: 'categorymembers', gcmtitle: category, gcmtype: 'file', gcmlimit: '50',
      prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata', iiurlwidth: '480',
      iiextmetadatafilter: 'ImageDescription|Artist|LicenseShortName|LicenseUrl|DateTimeOriginal',
    },
    (d) => {
      for (const p of d.query?.pages || []) {
        const ii = p.imageinfo?.[0];
        if (!ii || ii.mime !== 'image/svg+xml' || !safeUrl(ii.url)) continue;
        const m = ii.extmetadata || {};
        files.push({
          title: p.title,
          name: p.title.replace(/^File:/, '').replace(/\.svg$/i, ''),
          url: safeUrl(ii.url.split('?')[0]),
          thumb: safeUrl(ii.thumburl),
          width: ii.width,
          height: ii.height,
          size: ii.size,
          page: safeUrl(ii.descriptionurl),
          description: plain(m.ImageDescription?.value),
          artist: plain(m.Artist?.value),
          license: plain(m.LicenseShortName?.value),
          licenseUrl: safeUrl(m.LicenseUrl?.value),
          date: plain(m.DateTimeOriginal?.value),
          collections: [category.replace(/^Category:/, '')],
        });
      }
    },
  );
  return files;
}

// Root category plus its direct subcategories; a file listed in several keeps every collection.
async function fetchCatalog() {
  const cats = [ROOT_CATEGORY, ...(await subcategories(ROOT_CATEGORY))];
  const byTitle = new Map();
  for (const list of await Promise.all(cats.map(filesIn))) {
    for (const f of list) {
      const seen = byTitle.get(f.title);
      if (seen) seen.collections.push(...f.collections);
      else byTitle.set(f.title, f);
    }
  }
  const files = [...byTitle.values()].sort((a, b) => a.name.localeCompare(b.name));
  return { categories: cats.map((c) => c.replace(/^Category:/, '')), files };
}

const UPLOAD = 'https://upload.wikimedia.org/wikipedia/commons/';
const THUMB = 'https://thumb.wikimedia.org/wikipedia/commons/thumb/';
const PAGE = 'https://commons.wikimedia.org/wiki/File:';

// catalog.json records are compact (see compact() in tools/build_catalog.py): URLs are rebuilt
// from the hash directory and encoded file name, unless the record carries an override.
function expand(r, categories) {
  return {
    title: `File:${r.n}.svg`,
    name: r.n,
    url: safeUrl(r.u || `${UPLOAD}${r.h}/${r.f}`),
    thumb: safeUrl(r.t || `${THUMB}${r.h}/${r.f}/500px-${r.f}.png`),
    page: safeUrl(r.p || `${PAGE}${r.f}`),
    width: r.w,
    height: r.ht,
    size: r.s,
    description: '', // details.json, loaded off the critical path
    artist: r.a || '',
    license: r.l || '',
    licenseUrl: safeUrl(r.lu),
    collections: (r.c || []).map((i) => categories[i]).filter(Boolean),
    kind: r.k || null,
  };
}

// Data files sit next to the assets, wherever they are served from (see the HTML bootstrap).
// Default cache mode, so the fetch reuses the HTML's <link rel=preload> of catalog.json.
const getJson = async (path) => {
  const res = await fetch(new URL(`../${path}`, import.meta.url));
  if (!res.ok) throw new Error(`${path} ${res.status}`);
  return res.json();
};

// Built hourly on Toolforge by tools/build_catalog.py: one small same-origin request instead
// of a dozen API round trips, with each file's kind already known.
async function prebuiltCatalog() {
  const c = await getJson('catalog.json');
  if (c.version !== 2 || !Array.isArray(c.files) || !c.files.length) throw new Error('catalog.json malformed');
  const files = c.files.map((r) => expand(r, c.categories)).filter((f) => f.url);
  const prebuilt = { categories: c.categories, files };
  return Date.now() - Date.parse(c.built) > STALE_MS ? refreshed(prebuilt) : prebuilt;
}

// The hourly job has stopped: ask Commons itself, so that removed files disappear and new ones
// show. Only the job knows each file's kind, so that part of the old list is kept.
async function refreshed(old) {
  console.warn('catalog.json is out of date. Asking Commons instead.');
  try {
    const fresh = await fetchCatalog();
    if (!fresh.files.length) return old;
    const kinds = new Map(old.files.map((f) => [f.name, f.kind]));
    for (const f of fresh.files) f.kind = kinds.get(f.name) ?? null;
    return fresh;
  } catch (err) {
    console.warn(err);
    return old;
  }
}

// Descriptions: needed for search and the detail page, not to paint the gallery.
let detailsPromise = null;
export function loadDetails(files) {
  detailsPromise ??= (async () => {
    try {
      const hit = JSON.parse(localStorage.getItem(DETAILS_KEY) || 'null');
      if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.descriptions;
    } catch { /* refetch */ }
    const d = await getJson('details.json');
    if (d.version !== 2 || typeof d.descriptions !== 'object') throw new Error('details.json malformed');
    try { localStorage.setItem(DETAILS_KEY, JSON.stringify({ at: Date.now(), descriptions: d.descriptions })); } catch { /* quota */ }
    return d.descriptions;
  })();
  return detailsPromise.then((descriptions) => {
    for (const f of files) if (!f.description) f.description = String(descriptions[f.name] || '');
    return files;
  });
}

export async function loadCatalog() {
  try {
    const hit = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    const age = hit ? Date.now() - hit.at : -1;
    if (age >= 0 && age < CACHE_TTL_MS) {
      // Storage is not trusted either: these end up in links and frames.
      for (const f of hit.catalog.files) for (const k of ['url', 'thumb', 'page', 'licenseUrl']) f[k] = safeUrl(f[k]);
      return hit.catalog;
    }
  } catch { /* corrupt or unavailable storage: refetch */ }
  const catalog = await prebuiltCatalog().catch((err) => {
    console.warn('Falling back to the Commons API:', err.message);
    return fetchCatalog();
  });
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), catalog })); } catch { /* quota */ }
  return catalog;
}

export function viewUrl(file) {
  return `view.html?file=${encodeURIComponent(file.name)}`;
}
