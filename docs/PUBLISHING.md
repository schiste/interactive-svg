# Publishing scripted SVGs through Commons: the contract

Commons rejects SVGs that contain scripts. The publisher moves the code into an inert, readable
metadata block, uploads the file from the author's own account, and this site turns the block
back into a running script inside a sandbox. Commons itself never runs the code, and the file
page says openly that the file carries it.

## Stored format (version 1)

```xml
<metadata id="isvg-behaviour" data-isvg-version="1" data-isvg-autoplay="tour"
          data-isvg-sha256="HEX"><![CDATA[
JavaScript
]]></metadata>
```

- An ordinary SVG `metadata` element, last child of the root. MediaWiki accepts only a fixed list
  of element namespaces, so a custom one is refused (`uploadscriptednamespace`).
- Find it by `metadata` in the SVG namespace with `data-isvg-version`, never by id: the id is left
  out when the drawing already uses it. At most one per file; more than one is invalid.
- `data-isvg-version` must be `1`. `data-isvg-autoplay` is `self` (the code animates by itself, so no demo tour) or
  `tour` (default).
- `data-isvg-sha256`: lowercase hex SHA-256 of the UTF-8 code, exactly the element's `textContent`,
  newlines included. It detects corruption. It is not a trust signal. XML parsing turns CRLF into
  LF, so hash the code after that change.
- The code is always readable plain text. Never base64, compressed or otherwise obscured: Commons
  reviewers must be able to read it. If Commons refuses a file, report that; do not disguise it.
- `]]>` in code is split across two CDATA sections. Code is limited to 256 KiB.

## Runtime

The code runs as a classic script in an HTML document with the SVG inline in `<body>`, after the
SVG is parsed and before `load`. The global `isvg` is defined first:

- `isvg.root`: the `<svg>` element. Use it, not `document.documentElement`.
- `isvg.reducedMotion`: boolean.
- `isvg.on(target, type, fn)`: `target` is an element or a CSS selector resolved in `isvg.root`;
  adds `fn` to every match, with `this` = the element. The demo tour plays the `click` and
  `mouseover` handlers added this way.

Scripts, `on*` attributes, `javascript:` links and nested frames outside the block are left out of
the document. So are comments and the block itself. Links out of the drawing do nothing;
`#fragment` links work.

The document has a CSP: `default-src 'none'; script-src 'unsafe-inline'; style-src
'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'`, and
runs in `<iframe sandbox="allow-scripts">`, never with `allow-same-origin`. A document's own CSP
does not stop it from navigating itself to another site, so the page that frames it must first call
`confineFrames()`, which gives that page `frame-src blob:`. Load the document through `srcdoc`,
never a blob: URL: that has the site's origin, so opening the frame in a new tab would run the code
outside the sandbox. `loadWhenLaidOut(frame, html)` does so once the frame has a size, so that the
code can measure text from its first line. A `srcdoc` frame inherits the page's own CSP, which must allow inline scripts.
Known gaps, for which no reliable block is known: `<link rel="dns-prefetch">` and `preconnect` ignore
the CSP, and code that builds a nested frame can reach WebRTC although it is removed from the
document. Running code can therefore contact another server, which reveals the reader's IP address,
and pass on small amounts of data such as what the reader does in the drawing. Never approve code
that uses any of the three.

## Trust

`approved.json`: `{"version":1,"files":{"File name without .svg":["sha1 of an approved revision"]}}`.
Stored code runs automatically only if the SHA-1 of the bytes actually fetched is listed.
Otherwise the static drawing shows, with a "Run code" button on the detail page (never in the
gallery). Files without a block behave as before.

## Modules

- `assets/behaviour.js`: `VERSION`, `MAX_CODE_BYTES`,
  `async readBehaviour(svgText) -> {code, autoplay, sha256} | null` (rejects on an invalid block),
  `buildDocument(svgText, {fit, demoSource}) -> htmlString` (synchronous; checks everything but
  `sha256`, so call `readBehaviour` first; throws without a block), `confineFrames()`,
  `loadWhenLaidOut(frame, htmlString)`.
- `assets/encoder.js`: `async encode(svgText) -> {svg, code, changes, warnings, errors}`.
  `changes`, `warnings`, `errors` are arrays of `{code, message}` in plain English. `svg` is null
  when `errors` is non-empty.
- `assets/commons-filter.js`: `checkSvg(svgText) -> [{code, message}]`, predicts Commons'
  upload checks from their documented and observed behaviour; empty means no known reason to refuse.
- `publish.html`, `assets/publish.js`: the author-facing page.
- `api/`: the PHP 8.2 backend (OAuth 2, stash, publish). Its configuration lives outside the web
  root.

## Backend API (same origin, JSON)

- `GET api/session.php` -> `{configured, user: string|null, csrf}`.
- `GET api/login.php` -> redirect to Wikimedia. `GET api/callback.php` -> back to `publish.html`.
- `POST api/logout.php` (header `X-CSRF`).
- `POST api/stash.php` (header `X-CSRF`; multipart `file`, `filename`) ->
  `{ok, stash, filename, warnings: [{code, message}], error}`. Runs Commons' own checks; publishes
  nothing. `filename` is the name as cleaned by the server. Any warning means `ok: false` and
  `stash: null`: warnings are never overridden, so publishing would fail.
- `POST api/publish.php` (header `X-CSRF`; JSON `{stash, filename, description, date, license,
  categories, ownWork: true}`) -> `{ok, page, error}`. Called only on the author's explicit click.
