# Interactive SVG gallery

A live gallery of [Category:Interactive SVG](https://commons.wikimedia.org/wiki/Category:Interactive_SVG)
on Wikimedia Commons, for the Toolforge tool `interactive-svg`
(<https://interactive-svg.toolforge.org/>).

The gallery is static; a small PHP API (`api/`) serves only the publish page. The browser reads `catalog.json` (built hourly on Toolforge
by `tools/build_catalog.py`, falling back to the live Commons API if it is missing) and fetches
each SVG from `upload.wikimedia.org`. The catalogue holds only what the cards need, about 11 KB
gzipped: URLs are rebuilt from each file's hash directory and encoded name, and descriptions live
in `details.json`, fetched after first paint for search and in parallel on detail pages.
Toolforge is far from most visitors and slow per byte, so bytes on the critical path matter most.

## How the SVGs run live

An SVG only runs its scripts, SMIL and CSS interaction when it is a document, not an `<img>`.
`assets/live.js` fetches the file, wraps it in a `Blob` of type `image/svg+xml` and loads it inside
`<iframe sandbox="allow-scripts">`:

- Commons' CSP header on `upload.wikimedia.org` (`script-src 'none'; frame-ancestors 'none'`, report-only
  today) does not travel with the fetched bytes, so the site keeps working if Wikimedia enforces it.
- Without `allow-same-origin` the frame has an opaque origin: uploaded code cannot read this page,
  its storage or its cookies. `test/live-test.html` proves both (expect `"reached":"isolated"`,
  `"storage":"no storage"`, `"origin":"null"`).
- The blob: URL is made inside the sandbox too. Made by the page, it would carry the site's origin,
  and opening it in a new tab would run the drawing's code outside the sandbox.

## The demo tour

Most files wait for the reader: in the category, 108 react only to CSS `:hover` and most SMIL
files start on `begin="x.click"` or `x.mouseover`, so nothing moves until someone interacts.
`assets/demo.js` is injected into each running copy and tours the parts that react: SMIL event
targets, inline `onclick`/`onmouseover` handlers, and elements hovered by `:hover` rules (copied
as `.isvg-demo` rules, since script cannot set `:hover`). It never triggers anything inside a
link. A real pointer, key or wheel event stops it, and the detail page says so.

Rotating 3D models (such as CMG Lee's "move left and right to rotate" files) are flipbooks: a
row of sibling groups, each showing one pre-rendered view when hovered. When at least 12 such
siblings reveal a part of themselves on hover, the tour plays every frame in order, about one
turn every four seconds, instead of sampling 12 of them, so the model turns with its rendered
shading and textures.

## Stored code

Commons refuses SVGs with scripts, so a file may carry its code in an inert block instead
(`docs/PUBLISHING.md`). `assets/live.js` runs it only if `approved.json` lists the SHA-1 of the
fetched bytes, or the reader presses "Run code"; otherwise the drawing shows as a still image.
`assets/behaviour.js` and `approved.json` are fetched only when a file has a block. Tests, in a
fresh headless Chrome (needs Node 22 or later) and in Python:

```sh
node test/behaviour/run.mjs 8801
python3 test/behaviour/test_catalog.py
```

## Publishing

`publish.html` lets an author prepare a scripted SVG for Commons, compare it with the original,
download it, and publish it from their own account through `api/` (PHP, no dependencies).
`docs/PUBLISHING.md` is the contract between the parts; `docs/OAUTH-SETUP.md` says how to turn
signing in on. Without that setup, preparing and downloading still work.

```sh
node test/publish/run.mjs [folder for screenshots]   # the page, headless Chrome, fake api/
php test/api/run.php                                 # the backend logic, fake network
bash test/api/web.sh                                 # sessions, cookies and uploads over HTTP
```

## Pages

- `index.html`: the gallery. It opens on one featured drawing the visitor can handle, a different
  one each visit, from the `FEATURED` list in `assets/gallery.js`. Cards on screen go live (at most
  8 at once, files over 600 KB only on hover), and each says whether it is live. The "Live previews"
  toggle defaults to off for visitors who ask for reduced motion. The search, collection, kind and
  sort live in the URL (`?q=&collection=&kind=&sort=`), so a view can be shared and Back works.
- `publish.html`: see "Publishing". It loads everything from its own origin, not from
  tools-static, because it acts on the author's account.
- `view.html?file=<name>`: one page per file, with the drawing fully interactive and as large as the
  window allows, the demo's status, restart, fit or actual size, full screen, copy link, credits and
  licence from Commons, previous/next (arrow keys) and related drawings. Under reduced motion the
  demo tour does not start.

`assets/card.js` holds the card markup both pages use. `assets/app.css` defines the colours once per
theme as custom properties; drawings always sit on white, as on Commons.

The catalogue is cached in `localStorage` for an hour.

## Performance

`bench/bench.mjs` loads a page cold in a fresh headless Chrome profile and reports the page's
own `isvg:*` performance marks, network bytes by kind, and main-thread blocking:

```sh
node bench/bench.mjs http://127.0.0.1:8791/ 3 10
```

Cold medians on 2026-12-15, before → after the catalogue, preload hints and thumbnail changes:
gallery catalogue 1330 → ~160 ms, first thumbnail 1706 → ~320 ms, first live card 1817 → ~420 ms;
detail page live 1136–1365 → 175–392 ms. Commons latency varies a lot between runs: compare
variants interleaved, not one after another.

Keep `index.html` and `view.html` under 4 KB: Toolforge's proxy delays whatever follows the first
4096 bytes of a page by about 200 ms, and its web server has no compression module (2026-12-22).

## Run locally

```sh
python3 -m http.server 8791 --bind 127.0.0.1
# open http://127.0.0.1:8791/
```

## Deploy to Toolforge

One checkout serves both hosts: `~/www/static` is what `tools-static.wmflabs.org/interactive-svg/`
serves (CSS, JS, `catalog.json`, `details.json`), and `~/public_html` is a symlink to it, so the
tool's web service serves the HTML pages. The pages load their static files from tools-static
when served from `interactive-svg.toolforge.org` (see the bootstrap in the `<head>`), because it
answers about twice as fast; anywhere else they load them from the page's own origin.

```sh
ssh login.toolforge.org
become interactive-svg
git clone https://github.com/schiste/interactive-svg ~/www/static
ln -s www/static ~/public_html
toolforge webservice php8.2 start
```

Build the catalogue once, then hourly (a scheduled job on Toolforge's Python image):

```sh
CMD="python3 /data/project/interactive-svg/www/static/tools/build_catalog.py --out /data/project/interactive-svg/www/static/catalog.json --cache /data/project/interactive-svg/catalog-cache.json"
toolforge jobs run catalog-once --image python3.13 --wait --command "$CMD"
toolforge jobs run catalog --image python3.13 --schedule "17 * * * *" --timeout 1800 --emails onfailure --command "$CMD"
```

A failed run sends an email to the tool's maintainers. If the catalogue is more than six hours old,
the pages stop trusting it and ask the Commons API instead, which is slower but current.

To update the site later: `git -C ~/www/static pull --ff-only`. Static files need no restart.
tools-static sends no Cache-Control, so browsers keep old assets for a while. The pages therefore
load them through `v5/`, a symlink to this folder. When a deploy changes assets that pages need,
add the next link (`ln -s . v6`), update the three HTML files, and remove the link before the last
one. The last one stays, because browsers may still hold pages that point to it.

## Tests

`.github/workflows/test.yml` runs everything on each push. Wait for it before you deploy. By hand:

```sh
python3 test/behaviour/test_catalog.py   # the catalogue builder
node test/behaviour/run.mjs              # stored code, isolation, fitting, the demo tour
node test/gallery/run.mjs                # the gallery, the detail page, the API fallback
node test/encoder/run.mjs                # the encoder and the prediction of Commons' checks
node test/publish/run.mjs                # the publish page, with a fake server
php test/api/run.php && bash test/api/web.sh   # the PHP API (PHP 8.2, or a Toolforge shell)
```

The browser suites need Node 22 or later and Chrome; set `CHROME` if it is not in the usual macOS place.

## Licence

The code is under the Apache License 2.0 (see `LICENSE`). The drawings are not part of this
repository: each SVG belongs to its authors and keeps its own licence on Commons, which the
detail page shows.
