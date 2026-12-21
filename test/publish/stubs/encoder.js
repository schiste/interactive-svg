// Stand-in for assets/encoder.js, used only while that module is absent. Handles <script> only.
export async function encode(svgText) {
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  if (doc.querySelector('parsererror')) {
    return { svg: null, code: null, changes: [], warnings: [], errors: [{ code: 'xml', message: 'The file is not well-formed XML.' }] };
  }
  const scripts = [...doc.querySelectorAll('script')];
  if (!scripts.length) return { svg: svgText, code: null, changes: [], warnings: [], errors: [] };
  const code = scripts.map((s) => s.textContent).join('\n');
  scripts.forEach((s) => s.remove());
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code));
  const block = doc.createElementNS('https://interactive-svg.toolforge.org/ns/1', 'isvg:behaviour');
  block.setAttribute('version', '1');
  block.setAttribute('autoplay', 'tour');
  block.setAttribute('sha256', [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join(''));
  block.append(doc.createCDATASection(code));
  const metadata = doc.createElementNS('http://www.w3.org/2000/svg', 'metadata');
  metadata.append(block);
  doc.documentElement.prepend(metadata);
  return {
    svg: new XMLSerializer().serializeToString(doc),
    code,
    changes: [{ code: 'script', message: 'Moved 1 script into the behaviour block.' }],
    warnings: [{ code: 'example', message: 'Example warning from the test stub.' }],
    errors: [],
  };
}
