import { encode } from '../../assets/encoder.js';
import { checkSvg } from '../../assets/commons-filter.js';
import { scanJs } from '../../assets/js-scan.js';
import { scanXml } from '../../assets/xml-scan.js';
import { runEncoded, runOriginal } from './harness.js';
import { filterCases } from './filter-cases.js';

const results = [];
const X = 'xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"';
const svg = (inner, root = '') => `<svg ${X} viewBox="0 0 100 100"${root}>\n${inner}\n</svg>\n`;
const show = (v) => (typeof v === 'string' ? v : JSON.stringify(v));

async function test(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail: typeof detail === 'string' ? detail : '' });
  } catch (error) {
    results.push({ name, ok: false, detail: error.stack ?? String(error) });
  }
}
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const equal = (a, b, what = 'values') => assert(show(a) === show(b), `${what} differ\n  got  ${show(a)}\n  want ${show(b)}`);
const codes = (list) => list.map((x) => x.code);

// Encodes, checks the invariants that hold for every success, and returns the result.
async function good(source) {
  const r = await encode(source);
  equal(r.errors, [], 'errors');
  const doc = new DOMParser().parseFromString(r.svg, 'image/svg+xml');
  const block = doc.querySelectorAll('metadata[data-isvg-version="1"]');
  assert(block.length === 1 && block[0] === doc.documentElement.lastElementChild, 'one block, last in the root');
  equal(block[0].textContent, r.code, 'stored code');
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(r.code));
  equal(block[0].dataset.isvgSha256, [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join(''), 'sha256');
  equal(checkSvg(r.svg), [], 'Commons filter');
  return { ...r, doc, block: block[0] };
}

async function bad(source, code, mention = '') {
  const r = await encode(source);
  assert(r.svg === null, 'svg should be null');
  const hit = r.errors.find((e) => e.code === code);
  assert(hit, `expected ${code}, got ${show(r.errors)}`);
  assert(hit.message.includes(mention), `message should mention ${mention}: ${hit.message}`);
}

// The encoded drawing behaves as the original did. Returns the encoder's result.
async function same(source, steps, expected) {
  const r = await good(source);
  const before = await runOriginal(source, steps);
  const after = await runEncoded(r.svg, steps);
  if (expected) equal(before, expected, 'original trace');
  equal(after, before, 'traces (got: encoded, want: original)');
  return r;
}

const refuses = (source, code) => {
  const got = codes(checkSvg(source));
  assert(got.includes(code), `expected ${code}, got ${show(got)}`);
};

async function filterTests() {
  await test('filter: a plain drawing passes', () => equal(checkSvg(svg('<path d="M0 0" fill="url(#g)" style="fill:red;marker:url(#m)"/><a href="https://example.org/"><text>x</text></a>')), []));
  await test('filter: the custom isvg namespace is refused', () => refuses(svg('<metadata><i:behaviour xmlns:i="https://interactive-svg.toolforge.org/ns/1" version="1">x</i:behaviour></metadata>'), 'uploadscriptednamespace'));
  await test('filter: SVG metadata with data-* passes, its text is not examined after 1024 bytes', () => {
    const block = '<metadata id="isvg-behaviour" data-isvg-version="1"><![CDATA[ var t = "<script type=text/javascript>"; ]]></metadata>';
    equal(checkSvg(svg(`<!-- ${'x'.repeat(1100)} -->${block}`)), []);
    refuses(svg(block), 'uploadscripted');
  });
  const refused = {
    'uploaded-script-svg': ['<script>1</script>', '<handler/>'],
    'uploaded-event-handler-on-svg': ['<g onclick="a()"/>', '<g xlink:onfoo="a"/>'],
    'uploaded-href-attribute-svg': ['<image href="http://x/a.png"/>', '<a xlink:href="page.html"/>', '<a href="javascript:a()"/>'],
    'uploaded-href-unsafe-target-svg': ['<image href="data:image/svg+xml,x"/>', '<a href="data:text/html,x"/>'],
    'uploaded-hostile-svg': ['<style>@import "a.css";</style>', '<style>a{fill:url(http://x/)}</style>', '<style>a{b:"x\n}</style>', '<style>a{</style>', '<style>a{b:image-set("x")}</style>'],
    'uploaded-remote-url-svg': ['<g style="fill:url(http://x/)"/>', '<g fill="url(\'a.svg#b\')"/>', '<g style="fill:\\75rl(x)"/>'],
    'uploaded-animate-svg': ['<animate attributeName="xlink:href"/>', '<animateTransform attributeName="href"/>'],
    'uploaded-setting-event-handler-svg': ['<set attributeName="onclick" to="a()"/>'],
    'uploaded-setting-href-svg': ['<set attributeName="href" to="#a"/>'],
    'uploaded-wrong-setting-svg': ['<set to="http://x"/>'],
    'uploadscriptednamespace': ['<foreignObject><p xmlns="http://www.w3.org/1999/xhtml">x</p></foreignObject>'],
    'upload-scripted-pi-callback': ['<?xml-stylesheet href="#a"?>'],
    'uploadinvalidxml': ['<g>'],
  };
  for (const [code, list] of Object.entries(refused)) {
    await test(`filter: ${code}`, () => list.forEach((inner) => refuses(svg(inner), code)));
  }
  await test('filter: accepted CSS, data fonts, data images, sloppy style attributes', () => equal(checkSvg(svg(`<style><![CDATA[
    @font-face{font-family:x;src:url(data:font/woff2;base64,AA==)} @media (min-width:1px){a:hover>b{fill:#fff}} /* c */ a{fill:url("#g")} ]]></style>
    <image href="data:image/png;base64,AA=="/><g style="fill:red;;stroke"/><g style="fill:red;-x:1"/>`)), []));
  await test('filter: DOCTYPE rules', () => {
    const body = `<svg ${X}/>`;
    equal(checkSvg(`<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [<!ENTITY a "b">]>${body}`), []);
    refuses(`<!DOCTYPE svg SYSTEM "http://x/y.dtd">${body}`, 'upload-scripted-dtd');
    refuses(`<!DOCTYPE svg [<!ELEMENT svg ANY>]>${body}`, 'uploadinvalidxml');
    refuses(`<!-- <html> -->${body}`, 'uploadscripted');
    refuses(`<?xml version="1.0" encoding="UTF-7"?>${body}`, 'uploadscripted');
  });
}

async function filterCaseTests() {
  for (const [name, source, expected] of filterCases) {
    await test(`filter case: ${name}`, () => equal(codes(checkSvg(source)), expected, 'codes'));
  }
}

async function encoderTests() {
  await test('scanner: strings, comments, regex, templates', () => {
    const source = 'a = b / c / d; x = /[/"]/g.test(`t ${ {a:"}"}.a + `n${1}` } "`); // c\nif (y) /re/.exec(z); i++ / 2; q?.5:1';
    const t = scanJs(source);
    equal(t.filter((x) => x.type === 'regex').map((x) => x.text), ['/[/"]/g', '/re/'], 'regexes');
    equal(t.filter((x) => x.type === 'template').map((x) => x.text), ['`t ${', '`n${', '}`', '} "`'], 'templates');
    equal(t.map((x) => x.text).join('').replace(/\s/g, ''), source.replace(/\s/g, ''), 'nothing lost');
  });

  await test('scripts: document order, CDATA, no semicolons, globals shared', async () => {
    const r = await same(svg(`<script>var a = 1
var f = function () { return a }</script>
<g id="g"/>
<script type="text/ecmascript"><![CDATA[(function () { log('two', f() < 2 && a) })()]]></script>
<script type="application/javascript">log('three')</script>`), "log(typeof f)", ['two 1', 'three', 'function']);
    assert(!r.svg.includes('<script'), 'scripts are gone');
  });

  await test('scripts: type rules', async () => {
    const r = await good(svg('<script>log(1)</script><script type="application/json">{"a":1}</script>'));
    equal(codes(r.warnings), ['data-block']);
    assert(!r.code.includes('"a"'), 'data is not code');
    await bad(svg('<script type="module">import a from "b"</script>'), 'module-script');
    const m = await good(svg('<script type="module">log("last")</script><script>log("first")</script>'));
    assert(m.code.indexOf('first') < m.code.indexOf('last') && codes(m.warnings).includes('module-script'), 'a plain module goes last, with a warning');
  });

  await test('scripts: errors for external, broken, missing and encoded', async () => {
    await bad(svg('<script href="https://x.org/a.js"/>'), 'external-script', 'https://x.org/a.js');
    await bad(svg('<script xlink:href="lib.js"/>'), 'external-script', 'lib.js');
    await bad(svg('<script src="lib2.js"/>'), 'external-script', 'lib2.js');
    await bad(svg('<script>var = 1</script>'), 'syntax', 'Script 1');
    await bad(svg('<script>const a = 1</script><script>const a = 2</script>'), 'syntax-combined');
    await bad(svg('<g/>'), 'no-code');
    await bad(svg('<!-- <script>x()</script> -->'), 'no-code', 'comment');
    await bad('<svg', 'invalid-xml');
    await bad('<html xmlns="http://www.w3.org/1999/xhtml"/>', 'not-svg');
    const r = await good(svg('<script>log(1)</script>'));
    await bad(r.svg, 'already-encoded');
  });

  await test('external images, fonts and stylesheets are errors naming the address', async () => {
    const s = '<script>log(1)</script>';
    await bad(svg(`${s}<image xlink:href="https://x.org/p.png"/>`), 'external-resource', 'https://x.org/p.png');
    await bad(svg(`${s}<use href="other.svg#a"/>`), 'external-resource', 'other.svg#a');
    await bad(svg(`${s}<style>@font-face{src:url("https://x.org/f.woff")}</style>`), 'external-resource', 'https://x.org/f.woff');
    await bad(svg(`${s}<style>@import url(https://x.org/c.css);</style>`), 'external-resource', 'https://x.org/c.css');
    await bad(svg(`${s}<g fill="url(p.svg#x)"/>`), 'external-resource', 'p.svg#x');
    await bad(`<?xml-stylesheet href="s.css"?>${svg(s)}`, 'external-resource', 's.css');
    await good(svg(`${s}<image href="data:image/png;base64,AA=="/><use href="#a"/><a href="https://x.org/"/>`));
  });

  await test('handlers: this, evt, event, arguments, functions from scripts', async () => {
    const r = await same(svg(`<script>function show(el, e) { log(el.id, e.type, e.currentTarget === el) }</script>
<rect id="a" onclick="show(this, evt)" onmouseover='show(this, event); log("over")'/>
<rect id="b" onclick="log(evt === event, arguments.length, this.id)"/>
<rect id="c" onclick="helper()"/><script>function helper() { log('helper', event.type) }</script>`),
    "fire('a','click'); fire('a','mouseover'); fire('b','click'); fire('c','click')",
    ['a click true', '-> click allowed', 'a mouseover true', 'over', '-> mouseover allowed', 'true 1 b', '-> click allowed', 'helper click', '-> click allowed']);
    assert(r.code.includes("isvg.on('#a', 'click', function (evt) { show(this, evt); });"), `readable call\n${r.code}`);
    assert(!/\son\w+=/.test(r.svg.split('<metadata')[0]), 'attributes are gone');
  });

  await test('handlers: return false prevents the default, other results do not', async () => {
    const r = await same(svg(`<script>function no() { return false }</script>
<g id="a" onclick="log('a'); return false"/><g id="b" onclick="return no()"/><g id="c" onclick="return true;"/>
<g id="d" onclick="if (evt.altKey) return false; log('d')"/><g id="e" onclick="return 0"/>`),
    "fire('a','click'); fire('b','click'); fire('c','click'); fire('d','click'); fire('d','click',{altKey:true}); fire('e','click')",
    ['a', '-> click prevented', '-> click prevented', '-> click allowed', 'd', '-> click allowed', '-> click prevented', '-> click allowed']);
    assert(r.code.includes("log('a'); evt.preventDefault();"), `simple form\n${r.code}`);
  });

  await test('handlers: bare property names of the element and the document', async () => {
    const r = await same(svg('<rect id="a" fill="red" onclick="setAttribute(\'fill\', \'blue\'); log(getAttribute(\'fill\'), getElementById(\'b\').id)"/><g id="b"/>'),
      "fire('a','click')", ['blue b', '-> click allowed']);
    assert(codes(r.warnings).includes('handler-scope'), 'warned');
  });

  await test('handlers: ids do not collide; awkward and duplicate ids still work', async () => {
    const r = await same(svg(`<g id="isvg-1"/><g id="1 a'b" onclick="log('odd')"/>
<g id="d" onclick="log('first')"/><g id="d" onclick="log('second')"/><g class="n" onclick="log('none')"/><g id="" class="n" onclick="log('empty')"/>`),
    "const go = (e) => e.dispatchEvent(new MouseEvent('click')); [...document.querySelectorAll('[id*=\"a\\'b\"], [id=d], .n')].forEach(go)",
    ['odd', 'first', 'second', 'none', 'empty']);
    equal([...r.doc.querySelectorAll('.n')].map((e) => e.id), ['isvg-2', 'isvg-3']);
  });

  await test('handlers: run before listeners that scripts add', async () => {
    await same(svg(`<g id="a" onclick="log('attribute')"/><script>document.getElementById('a').addEventListener('click', () => log('listener'))</script>`),
      "fire('a','click')", ['attribute', 'listener', '-> click allowed']);
  });

  await test('handlers: unknown, miscased and broken ones are dropped with a warning', async () => {
    const r = await good(svg('<g id="a" onClick="log(1)" onfrobnicate="log(2)" onmouseup="log(" onclick="log(3)"/>'));
    equal(await runEncoded(r.svg, "fire('a','click'); fire('a','mouseup')"), ['3', '-> click allowed', '-> mouseup allowed']);
    equal(codes(r.warnings).sort(), ['broken-handler', 'unknown-handler', 'unknown-handler']);
  });

  await test('root: onload runs once, after the scripts, before window load', async () => {
    const r = await same(svg(`<script>window.addEventListener('load', () => log('window load'));
var doc, root;
function init(e) { doc = e.target.ownerDocument; root = doc.documentElement; log('init', root.nodeName, this === window, doc.getElementById('g').id, n) }</script>
<g id="g"/><script>var n = 5; log('script end')</script>`, ' onload="init(evt); log(this.nodeName)"'), '',
    ['script end', 'init svg true g 5', 'svg', 'window load']);
    assert(r.code.includes('root = isvg.root'), 'followed the document through a variable');
  });

  await test('root: a script waiting for load on the root is warned (this shows what Chrome does)', async () => {
    const source = svg(`<script>document.documentElement.addEventListener('load', () => log('root load'))</script>`);
    const r = await good(source);
    assert(codes(r.warnings).includes('root-load'), 'warned');
    return `original ${show(await runOriginal(source))}, encoded ${show(await runEncoded(r.svg))}`;
  });

  await test('root: window events, keys and clicks', async () => {
    await same(svg('<g id="g"/>', ' onresize="if (!event.isTrusted) log(\'resize\')" onkeydown="log(\'key\', evt.key)" onclick="log(\'click\', evt.target.id)"'),
      "window.dispatchEvent(new Event('resize')); fire('root','keydown',{key:'x'}); fire('g','click')",
      ['resize', 'key x', '-> keydown allowed', 'click g', '-> click allowed']);
  });

  await test('javascript: links become click handlers', async () => {
    const r = await same(svg(`<script>function go(x) { log('go', x) }</script>
<a xlink:href="javascript:go('a%20b')"><text id="t">x</text></a>
<a id="l" href=" java&#10;script:void(go(2))"/><a id="m" href="javascript:go(3)" onclick="return false"/>`),
    'log(1)');
    const after = await runEncoded(r.svg, "fire('t','click'); fire('l','click'); fire('m','click')");
    equal(after, ['go a b', '-> click prevented', 'go 2', '-> click prevented', '-> click prevented']);
    equal([...r.doc.querySelectorAll('a')].map((a) => a.getAttribute('href') ?? a.getAttribute('xlink:href')), ['#', '#', '#']);
  });

  await test('documentElement: code only, not strings or comments; unclear uses are flagged', async () => {
    const r = await good(svg(`<script>// document.documentElement
var s = "document.documentElement", r = document.documentElement, q = window.document.rootElement;
var d = document; d.documentElement.id; log(\`\${document.documentElement.nodeName}\`); other.documentElement.x;</script>`));
    assert(r.code.includes('// document.documentElement\nvar s = "document.documentElement", r = isvg.root, q = isvg.root;'), r.code);
    assert(r.code.includes('d = document; isvg.root.id; log(`${isvg.root.nodeName}`); other.documentElement.x;'), r.code);
    assert(r.changes.some((c) => c.code === 'root' && c.message.includes('4 times')), show(r.changes));
    assert(r.warnings.some((w) => w.code === 'root-unclear' && w.message.includes('other.documentElement')), show(r.warnings));
  });

  await test('warnings for what a sandboxed page forbids', async () => {
    const warned = async (code) => codes((await good(svg(`<script><![CDATA[${code}]]></script>`))).warnings);
    const expect = {
      'document.createElement("circle")': 'create-element', 'parent.x()': 'frame-access', 'window.top.y': 'frame-access',
      'localStorage.a = 1': 'storage', 'fetch("a")': 'network', 'new XMLHttpRequest()': 'network', 'eval("1")': 'eval',
      'setTimeout("a()", 1)': 'eval', 'new Function("a")': 'eval', 'alert(1)': 'dialogs', 'location.href': 'location',
      'document.firstChild': 'document-tree', 'document.documentElement.addEventListener("load", f)': 'root-load',
      'document.documentElement.onkeydown = f': 'root-keys', 'var i = "https://x.org/a.png"': 'external-url',
    };
    for (const [code, key] of Object.entries(expect)) {
      const got = await warned(code);
      assert(got.includes(key), `${code}: expected ${key}, got ${got}`);
    }
    equal(await warned('var top = 1, b = { parent: 2 }; b.top = b.parent; g.createElementNS("http://www.w3.org/2000/svg", "g") // eval(x)\n; "alert(1)"'), []);
  });

  await test('a carriage return in a handler survives the round trip', async () => {
    const r = await good(svg('<g onclick="a=1;&#13;&#10;b=2"/>'));
    assert(!r.svg.includes('\r') && r.svg.includes('b=2'), r.svg);
  });

  await test('warnings when joining changes meaning', async () => {
    const r = await good(svg('<g id="a" onclick="f()"/><script>"use strict"; function f() {}</script><script>function f() {} a.onclick = f; a.cloneNode()</script>'));
    for (const key of ['joined', 'strict', 'function-twice', 'handler-replaced', 'clone']) assert(codes(r.warnings).includes(key), `${key} missing: ${codes(r.warnings)}`);
  });

  await test('autoplay: self only when the code animates unprompted', async () => {
    const mode = async (s) => (await good(s)).block.dataset.isvgAutoplay;
    equal(await mode(svg('<script>requestAnimationFrame(f)</script>')), 'self');
    equal(await mode(svg('<script>function f() {}</script>', ' onload="setInterval(f, 9)"')), 'self');
    equal(await mode(svg('<g onclick="setInterval(f, 9)"/><script>function f() {} // setInterval</script>')), 'tour');
  });

  await test(']]> in code survives, as do odd characters and line endings', async () => {
    const r = await good(svg('<script>var a = [[1]], s = "é \u{1f600} &lt;/script&gt; ]]&gt; &#13;\n";\r\nlog(a[a[0]]&gt;1)</script>'.replace('&#13;\n', '\\n')));
    assert(r.svg.includes(']]]]><![CDATA[>') && r.code.includes('a[a[0]]>1') && !r.code.includes('\r'), r.code);
  });

  await test('size limit', async () => {
    await bad(svg(`<script>/*${'é'.repeat(131072)}*/</script>`), 'too-large', '257 KiB');
    await good(svg(`<script>/*${'x'.repeat(262000)}*/</script>`));
  });

  await test('the rest of the file keeps its exact bytes', async () => {
    const head = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [\n<!ENTITY c "red">]>\n<!-- a > b -->\n<svg   ${X}\n  width='10'>\n`;
    const keep = '<title>T &amp; é</title><desc>D</desc>\n<metadata><r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/></metadata>\n<g  fill="&c;"   stroke = \'a>b\' />\n';
    const r = await good(`${head}${keep}<g id="q"\n   onclick="log(1)" x="1"/>\n  <script>log(2)</script>\n</svg>\n<!-- end -->\n`);
    assert(r.svg.startsWith(`${head}${keep}<g id="q" x="1"/>\n<metadata id="isvg-behaviour" data-isvg-version="1"`), r.svg);
    assert(r.svg.endsWith(']]></metadata>\n</svg>\n<!-- end -->\n'), r.svg.slice(-80));
  });

  await test('prefixed root, self-closing root, other encodings', async () => {
    const p = await good('<s:svg xmlns:s="http://www.w3.org/2000/svg"><s:script>log(1)</s:script></s:svg>');
    equal(p.block.tagName, 's:metadata');
    const e = await good('<svg xmlns="http://www.w3.org/2000/svg" onload="log(1)"/>');
    equal(await runEncoded(e.svg), ['1']);
    const l = await good(`<?xml version='1.0' encoding='ISO-8859-1'?>${svg('<script>log("é")</script>')}`);
    assert(l.svg.startsWith("<?xml version='1.0' encoding='UTF-8'?>"), 'declares UTF-8');
  });

  await test('code that looks like HTML in the first 1024 bytes is reported, not hidden', async () => {
    const r = await encode(svg('<script>log("&lt;html>")</script>'));
    assert(r.svg.includes('<html>'), 'the code is stored as written');
    refuses(r.svg, 'uploadscripted');
  });
}

async function realTests(files) {
  for (const file of files) {
    const text = await (await fetch(`cache/${encodeURIComponent(file)}`)).text();
    await test(`real: ${file}`, async () => {
      const r = await encode(text);
      return `encode: ${r.svg ? 'converted' : codes(r.errors)}; original filter: ${show(codes(checkSvg(text)))}\n${r.errors.map((e) => e.message).join('\n')}`;
    });
    // Its script is commented out. Enabled, from <script> on, it is real author code to convert.
    // (Some of these comments start with links to external tracing images, which stay out.)
    const enabled = text.replace(/<!--((?:(?!-->)[\s\S])*?)(<script[\s\S]*?)-->/, (all, before, script) => script);
    if (enabled === text) continue;
    await test(`real, with its commented-out script enabled: ${file}`, async () => {
      assert(codes(checkSvg(enabled)).includes('uploaded-script-svg'), 'Commons would refuse the scripted original');
      const r = await good(enabled);
      const steps = `const c = [...document.querySelectorAll('circle[r="99999"]')].pop(); log(!!c);
        history.replaceState = () => log('replaceState'); c.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 50, clientY: 40 }));
        const at = (id) => (document.getElementById(id).getAttribute('transform') || '').split(' ').pop(); log(at('cursor'), at('crosshair'));`;
      const [before, after] = [await runOriginal(enabled, steps), await runEncoded(r.svg, steps)];
      equal(after, before, 'traces');
      assert(after.some((x) => /scale/.test(x)) && after.includes('replaceState'), `the picker ran: ${show(after)}`);
      return `trace ${show(after)}\nchanges ${codes(r.changes)}; warnings ${codes(r.warnings)}`;
    });
  }
}

async function scanTests() {
  await test('a DOCTYPE ends where XML says, whatever its comments and instructions hold', () => {
    for (const doctype of ["<!DOCTYPE svg [<?a it's?>]>", "<!DOCTYPE svg [<!-- it's ]> -->]>", '<!DOCTYPE svg [<!ENTITY a "]>">]>', '<!DOCTYPE svg "']) {
      equal(scanXml(`${doctype}<svg/>`)[0].end, doctype.endsWith('>') ? doctype.length : doctype.length + 6, doctype);
    }
  });
}

export async function run(realFiles) {
  await scanTests();
  await filterTests();
  await filterCaseTests();
  await encoderTests();
  await realTests(realFiles);
  return results;
}
