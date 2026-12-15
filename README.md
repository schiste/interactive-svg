# Interactive SVG gallery

A live gallery of [Category:Interactive SVG](https://commons.wikimedia.org/wiki/Category:Interactive_SVG)
on Wikimedia Commons, for the Toolforge tool `interactive-svg`
(<https://interactive-svg.toolforge.org/>).

It is a static site: no server code. The browser reads the category from the Commons API and
fetches each SVG from `upload.wikimedia.org`.

## How the SVGs run live

An SVG only runs its scripts, SMIL and CSS interaction when it is a document, not an `<img>`.
`assets/live.js` fetches the file, wraps it in a `Blob` of type `image/svg+xml` and loads it in
`<iframe sandbox="allow-scripts">`:

- Commons' CSP header on `upload.wikimedia.org` (`script-src 'none'; frame-ancestors 'none'`, report-only
  today) does not travel with the fetched bytes, so the site keeps working if Wikimedia enforces it.
- Without `allow-same-origin` the frame has an opaque origin: uploaded code cannot read this page,
  its storage or its cookies. `test/live-test.html` proves both (expect `"reached":"isolated"`,
  `"storage":"no storage"`, `"origin":"null"`).

## Pages

- `index.html`: the gallery. Cards on screen go live (at most 8 at once, files over 600 KB only on
  hover). The "Live previews" toggle defaults to off for visitors who ask for reduced motion.
- `view.html?file=<name>`: one page per file, with the drawing fully interactive, restart, fit or
  actual size, full screen, credits and licence from Commons, and previous/next (arrow keys).

The catalogue is cached in `localStorage` for an hour.

## Run locally

```sh
python3 -m http.server 8791 --bind 127.0.0.1
# open http://127.0.0.1:8791/
```

## Deploy to Toolforge

```sh
ssh login.toolforge.org
become interactive-svg
git clone <this repository> ~/public_html     # or copy the files there
toolforge webservice php8.2 start             # lighttpd serves ~/public_html as static files
```

To update later: `cd ~/public_html && git pull`. Static files need no webservice restart.
