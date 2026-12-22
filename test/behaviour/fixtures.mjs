// Drawings with a stored behaviour block, built here so each test states exactly what it changes.
import { createHash } from 'node:crypto';

export const sha = (alg, data) => createHash(alg).update(data).digest('hex');

// XML parsing turns CRLF into LF, so the hash covers the code with LF.
// Overrides replace attributes of the block; `blocks` repeats it; `body` is the drawing.
export function stored(source, { version = '1', autoplay, sha256, blocks = 1, tag = 'metadata id="isvg-behaviour"', body, head = '', prolog = '', root = '' } = {}) {
  const code = `\n${source}\n`;
  const hash = sha256 ?? sha('sha256', code.replaceAll('\r\n', '\n'));
  const cdata = `<![CDATA[${code.replaceAll(']]>', ']]]]><![CDATA[>')}]]>`;
  const block = `<${tag} data-isvg-version="${version}"${autoplay ? ` data-isvg-autoplay="${autoplay}"` : ''} data-isvg-sha256="${hash}">${cdata}</${tag.split(' ')[0]}>`;
  return `${prolog}<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="200" height="100"${root}>${head}
<metadata>about</metadata>
${body ?? '<rect id="r" width="200" height="100" fill="red"/>'}
${block.repeat(blocks)}</svg>`;
}

const post = (expr) => `parent.postMessage({ test: ${expr} }, '*');`;

// Reports what the code can see and do. BEACON is replaced by the test server's origin.
const probe = `
const seen = { root: isvg.root.localName, sameRoot: isvg.root === document.querySelector('svg'), state: document.readyState,
  strayRect: !!isvg.root.querySelector('#r'), metadata: isvg.root.innerHTML.includes('data-isvg-version'), reduced: typeof isvg.reducedMotion,
  loadSeen: false, origin: String(self.origin), csp: document.head.firstElementChild.httpEquiv };
isvg.on('rect', 'click', function (e) { seen.clickThis = this.id; });
isvg.on(isvg.root.querySelector('#r'), 'click', () => { seen.clickElement = true; });
isvg.root.querySelector('#r').dispatchEvent(new MouseEvent('click'));
const attempt = (name, fn) => { try { const v = fn(); seen[name] = 'LEAK ' + String(v).slice(0, 40); } catch (e) { seen[name] = 'refused'; } };
attempt('parent', () => parent.document.title);
attempt('top', () => top.location.href);
attempt('localStorage', () => localStorage.length);
attempt('sessionStorage', () => sessionStorage.length);
attempt('cookie', () => document.cookie);
attempt('eval', () => eval('1+1'));
seen.violations = [];
document.addEventListener('securitypolicyviolation', (e) => seen.violations.push(e.effectiveDirective));
const settle = (p) => Promise.race([p, new Promise((r) => setTimeout(r, 1500, 'timeout'))]);
const event = (o) => new Promise((r) => { o.onload = o.onopen = () => r('LEAK'); o.onerror = () => r('refused'); });
addEventListener('load', async () => {
  seen.loadSeen = true;
  seen.fetch = await settle(fetch('BEACON/beacon/fetch').then(() => 'LEAK', () => 'refused'));
  const img = new Image(); const imgDone = event(img); img.src = 'BEACON/beacon/img'; seen.img = await settle(imgDone);
  try { seen.ws = await settle(event(new WebSocket('BEACON/beacon/ws'.replace('http', 'ws')))); } catch { seen.ws = 'refused'; }
  try { seen.sendBeacon = navigator.sendBeacon('BEACON/beacon/send', 'x'); } catch { seen.sendBeacon = 'threw'; }
  const s = document.createElement('script'); const sDone = event(s); s.src = 'BEACON/beacon/script'; document.body.append(s); seen.script = await settle(sDone);
  const css = document.createElement('style'); css.textContent = '@import "BEACON/beacon/import"; body { background: url(BEACON/beacon/cssurl) }'; document.head.append(css);
  const f = document.createElement('iframe'); f.src = 'BEACON/beacon/frame'; document.body.append(f);
  await new Promise((r) => setTimeout(r, 300));
  ${post('seen')}
});`;

// Every way we know to put code or a parser trap outside the block. None may reach `hit`.
const stray = (what) => `parent.postMessage({ stray: '${what}' }, '*')`;
const strayBody = `<script>${stray('svg script')}</script>
<script xmlns="urn:x">${stray('foreign script')}</script>
<SCRIPT>${stray('upper script')}</SCRIPT>
<s:script xmlns:s="http://www.w3.org/2000/svg">${stray('prefixed script')}</s:script>
<rect id="r" width="200" height="100" onclick="${stray('onclick')}" ONLOAD="${stray('onload')}"/>
<image href="data:image/png;base64,AAAA" onerror="${stray('image onerror')}"/>
<!--><img src="data:," onerror="${stray('comment')}">-->
<?pi ><img src="data:," onerror="${stray('pi')}"?>
<a id="js" href=" java&#10;script:${stray('js link')}"><text>x</text></a>
<g data-isvg-attrs="[[null,&quot;onclick&quot;,&quot;${stray('restore')}&quot;]]" id="restore"/>
<title><![CDATA[</title></svg><img src="data:," onerror="${stray('title')}">]]></title>
<style><![CDATA[/* </style></svg><img src="data:," onerror="${stray('style')}"> */ #r { fill: green }]]></style>
<foreignObject width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml"><![CDATA[ ><img src="data:," onerror="${stray('cdata')}"> ]]>
<iframe srcdoc="&lt;script&gt;parent.${stray('srcdoc')}&lt;/script&gt;"/><template shadowrootmode="open"><img src="data:," onerror="${stray('template')}"/></template>
<noscript>x</noscript><style>/* &lt;/style&gt;&lt;img src="data:," onerror="${stray('html style')}"&gt; */</style></div></foreignObject>`;
const strayCode = `
for (const el of isvg.root.querySelectorAll('*')) if (el.id !== 'js') el.dispatchEvent(new MouseEvent('click', { bubbles: false }));
isvg.root.querySelector('#js').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
setTimeout(() => { ${post(`{ fill: getComputedStyle(document.getElementById('r')).fill, inside: isvg.root.contains(document.getElementById('last')) }`)} }, 500);`;

// What XML and HTML parse differently.
const xmlBody = `<style><![CDATA[g > rect.a { fill: rgb(1, 2, 3) }]]></style>
<p>unrendered</p>
<s:g xmlns:s="http://www.w3.org/2000/svg"><s:rect class="a" id="pre" width="5" height="5"/></s:g>
<linearGradient id="lg" gradientUnits="userSpaceOnUse"/><text id="t">&who; &amp; &lt;b&gt;</text>
<g id="empty"/><rect id="sibling" data-fooBar="Kept" xmlns:k="urn:k" k:label="L" width="1" height="1"/>
<defs><rect id="target" width="9" height="9"/></defs><use id="u" xlink:href="#target"/>
<foreignObject width="50" height="50"><h:div xmlns:h="http://www.w3.org/1999/xhtml" id="hd"><h:span/><h:br/>after</h:div></foreignObject><rect id="last"/>`;
const xmlCode = `
const q = (s) => isvg.root.querySelector(s);
const report = { fill: getComputedStyle(q('#pre')).fill, preNs: q('#pre').namespaceURI, text: q('#t').textContent, gradient: q('linearGradient')?.getAttribute('gradientUnits'),
  emptyKids: q('#empty').childNodes.length, camel: q('#sibling').getAttribute('data-fooBar'), nsAttr: q('#sibling').getAttributeNS('urn:k', 'label'),
  use: q('#u').getBBox().width, html: q('#hd') instanceof HTMLDivElement, after: q('#hd').lastChild.data, last: !!q('#last'), viewBox: isvg.root.getAttribute('viewBox'),
  marker: isvg.root.innerHTML.includes('data-isvg-attrs') };
${post('report')}`;

const breaker = 'const a = "</script><!--", b = String.raw`</script ]]> <!-- <script>`, c = 1 </script/.lastIndex;\r\n' + post('[a, b, c, document.currentScript.textContent.length]');

const ran = post("'ran'");
export function fixtures(origin, stunPort) {
  const rtc = `const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${stunPort}' }] }); pc.createDataChannel('x'); pc.createOffer().then((o) => pc.setLocalDescription(o));`;
  const f = {
    'Probe': stored(probe.replaceAll('BEACON', origin)),
    'Unapproved': stored(ran, { head: `<script>${stray('unapproved')}</script>` }),
    'Breaker': stored(breaker),
    'Stray': stored(strayCode, { body: `${strayBody}<rect id="last"/>`, root: ` onload="${stray('root onload')}"` }),
    'Xml_rules': stored(xmlCode, { body: xmlBody, prolog: '<!DOCTYPE svg [<!ENTITY who "Ada">]>' }),
    'Tour': stored("isvg.on('#r', 'click', () => {});"),
    'Self': stored("isvg.on('#r', 'click', () => {});", { autoplay: 'self' }),
    'Navigate': stored(`location.href = '${origin}/beacon/navigate';`),
    'Link': stored("const a = isvg.root.querySelector('a'); a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); setTimeout(() => parent.postMessage({ test: 'still here' }, '*'), 500);",
      { body: `<a href="${origin}/beacon/link"><rect id="r" width="9" height="9"/></a>` }),
    'Fragment': stored("isvg.root.querySelector('text').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); setTimeout(() => parent.postMessage({ test: [location.href, getComputedStyle(document.getElementById('r')).fill] }, '*'), 500);",
      { body: '<style>#r:target { fill: rgb(0, 0, 255) }</style><a href="#r"><text>x</text></a><rect id="r" width="9" height="9"/>' }),
    'References': stored("isvg.root.dataset.ran = '1';", { body: `<defs><linearGradient id="g"><stop stop-color="#00f"/></linearGradient><linearGradient id="g2" xlink:href="#g"/>
<rect id="sq" width="100" height="100"/><clipPath id="c"><rect x="100" width="50" height="100"/></clipPath></defs>
<use xlink:href="#sq" fill="url(#g2)"/><rect x="100" width="100" height="100" fill="#0f0" clip-path="url(#c)"/>` }),
    'Measure': stored(post("[innerWidth > 0, isvg.root.querySelector('text').getComputedTextLength() > 0, isvg.root.querySelector('use').getBBox().width, document.readyState]"),
      { body: '<rect id="r" width="9" height="9"/><use href="#r"/><text>hello</text>' }),
    'Same origin': stored(post("[location.href, self.origin]")),
    'Self navigation': stored(`const doc = '<script>new Image().src="${origin}/beacon/inner"<\\/script>'; location.href = 'data:text/html,' + encodeURIComponent(doc);`),
    'WebRTC': stored(rtc),
    'WebRTC nested': stored(`const f = document.createElement('iframe'); f.srcdoc = ${JSON.stringify(`<script>${rtc}</script>`).replaceAll('</', '<\\/')}; document.body.append(f);`),
    'Prefixed': stored(ran, { tag: 's:metadata xmlns:s="http://www.w3.org/2000/svg"' }),
    // Refused, whoever approves them.
    'Tampered': stored(ran, { sha256: sha('sha256', `${ran} `) }),
    'Two blocks': stored(ran, { blocks: 2 }),
    'Version 2': stored(ran, { version: '2' }),
    'Bad autoplay': stored(ran, { autoplay: 'always' }),
    'Too big': stored(`${ran}//${'é'.repeat(128 * 1024)}`),
    'Biggest': stored(`${ran}//`.padEnd(256 * 1024 - 2, 'x')),
    'Not XML': stored(ran).replace('</svg>', ''),
    // No block.
    'Ordinary script': `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect id="r" width="200" height="100" onclick="1"/><script>${ran}</script></svg>`,
    'Ordinary origin': `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><script><![CDATA[
      let storage = 'refused'; try { storage = 'LEAK ' + localStorage.length; } catch {}
      parent.postMessage({ test: [location.href.slice(0, 9), String(self.origin), storage] }, '*');]]></script></svg>`,
    // A label at half opacity that the drawing hides, unless its group is hovered.
    'Not hover': `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><style>.t{opacity:.5}g:not(:hover) .t{opacity:0}.x:hover,g:not(:hover) .never{opacity:1}</style>
      <g id="g"><rect width="9" height="9"/><text class="t" y="50">label</text></g><script><![CDATA[
      const state = () => [document.querySelectorAll('.isvg-demo').length, getComputedStyle(document.querySelector('.t')).opacity];
      let said = false;
      setInterval(() => { if (!said && state()[0]) { said = true; parent.postMessage({ test: ['during', ...state()] }, '*');
        document.querySelector('.isvg-demo').classList.remove('isvg-demo'); parent.postMessage({ test: ['after', ...state()] }, '*'); } }, 20);]]></script></svg>`,
    'Mentions a block': `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><!-- <metadata data-isvg-version="1"/> --><g data-isvg-version="1"/><script>${ran}</script></svg>`,
    'Commented script': '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><!-- <script>x</script> --><style>rect:hover { fill: red }</style><rect width="9" height="9"/></svg>',
    'Spin': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 140 10"><style>.f .c{visibility:hidden}.f:hover .c{visibility:visible}</style>${
      Array.from({ length: 14 }, (_, i) => `<g class="f"><rect x="${i * 10}" width="10" height="10"/><circle class="c" r="3"/></g>`).join('')}</svg>`,
  };
  return new Map(Object.entries(f));
}
