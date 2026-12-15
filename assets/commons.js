// Commons API access: list the category tree, describe each file, cache the result.
// Everything runs in the browser; the Commons API allows anonymous CORS with origin=*.

export const ROOT_CATEGORY = 'Category:Interactive SVG';
const API = 'https://commons.wikimedia.org/w/api.php';
const CACHE_KEY = 'isvg:catalog:v3'; // v3: kinds from catalog.json; drops older caches
const CACHE_TTL_MS = 60 * 60 * 1000; // one hour

async function api(params) {
  const url = new URL(API);
  const all = { format: 'json', formatversion: '2', origin: '*', ...params };
  for (const [k, v] of Object.entries(all)) url.searchParams.set(k, v);
  // Wikimedia asks browser clients to identify themselves with Api-User-Agent.
  const res = await fetch(url, { headers: { 'Api-User-Agent': 'interactive-svg (https://interactive-svg.toolforge.org/)' } });
  if (!res.ok) throw new Error(`Commons API ${res.status}`);
  return res.json();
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

// catalog.json is built hourly on Toolforge by tools/build_catalog.py: one same-origin
// request instead of a dozen API round trips, with each file's kind already known.
async function prebuiltCatalog() {
  const res = await fetch('catalog.json', { cache: 'no-cache' }); // revalidates: cheap 304 when unchanged
  if (!res.ok) throw new Error(`catalog.json ${res.status}`);
  const c = await res.json();
  if (c.version !== 1 || !Array.isArray(c.files) || !c.files.length) throw new Error('catalog.json malformed');
  for (const f of c.files) {
    for (const k of ['url', 'thumb', 'page', 'licenseUrl']) f[k] = safeUrl(f[k]);
  }
  c.files = c.files.filter((f) => f.url);
  return c;
}

export async function loadCatalog() {
  try {
    const hit = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.catalog;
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
