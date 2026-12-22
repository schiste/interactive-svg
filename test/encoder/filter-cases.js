// Cases for assets/commons-filter.js: [name, svgText, expected codes in order]. For most rules a
// refused file is followed by similar ones that must pass.

const NS = 'xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"';
const svg = (inner = '', root = '') => `<svg ${NS}${root}>${inner}</svg>`;
const escape = (css) => css.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
const style = (css) => svg(`<style>${css.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</style>`);
const styled = (css) => svg(`<g style="${escape(css)}"/>`);
const filled = (css) => svg(`<g fill="${escape(css)}"/>`);
const doctype = (rest) => `<!DOCTYPE svg ${rest}>${svg()}`;
const nested = (depth) => `a{b:${'('.repeat(depth - 1)}${')'.repeat(depth - 1)}}`;
const PAD = `<!--${'x'.repeat(1100)}-->`;
const DTD11 = 'PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"';

// Expands { code: [[name, text], ...] } groups; the code '' stands for a file that passes.
const group = (title, make, lists) => Object.entries(lists).flatMap(([code, texts]) =>
  texts.map((text) => [`${title}: ${text.length > 70 ? `${text.slice(0, 67)}...` : text}`, make(text), code ? [code] : []]));

export const filterCases = [
  ['nothing wrong', svg('<path d="M0 0"/>'), []],
  ['byte order mark', `\ufeff<?xml version="1.0"?>${svg()}`, []],
  ['the same problem twice is listed once', svg('<g onclick="a"/><g onclick="b"/>'), ['uploaded-event-handler-on-svg']],
  ['different problems are all listed', svg('<g onclick="a"/><script/>', ' onload="x"'), ['uploadscripted', 'uploaded-event-handler-on-svg', 'uploaded-event-handler-on-svg', 'uploaded-script-svg']],
  ['one problem per element', svg('<g onclick="a" fill="url(x)" href="y"/>'), ['uploaded-event-handler-on-svg']],

  ...group('file start', (s) => svg(`<!-- ${s} -->`), {
    uploadscripted: ['<!DOCTYPE html>', '<!doctype\nXHTML', '<BODY>', '<head', '<Html', '<script', 'type="text/javascript"', 'TYPE = application/ecmascript', "type='javascript'", 'type="text&#47;java&#x73;cript"', 'href="javascript:a"', 'src=ecmascript:a', "data = ' JavaScript:a", 'url( "javascript:a")', 'url(&#106;avascript:a)'],
    'filetype-badmime': ['<?php echo 1 ?>'],
    '': ['<?PHP ?>', '< script', 'type="text/css"', 'href="java"', 'javascript:a', 'my(javascript:a)', '&#99999999999;'],
  }),
  ['file start: only the first 1024 bytes', svg(`${PAD}<!-- <html> <?php -->`), []],
  ['file start: bytes, not characters', `<!--${'é'.repeat(510)}<html>-->${svg()}`, []],
  ['file start: up to the last byte', `<!--${'x'.repeat(1015)}<html-->${svg()}`, ['uploadscripted']],

  ...['UTF-8', 'us-ascii', 'ISO-8859-1', 'iso-8859-2', 'UTF-16', 'UTF-32', 'windows-1250', 'Windows-1258'].map((e) =>
    [`encoding ${e}`, `<?xml version="1.0" encoding='${e}'?>${svg()}`, []]),
  ...['UTF-7', 'ISO-8859-15', 'windows-1259'].map((e) => [`encoding ${e}`, `<?xml version="1.0" encoding="${e}"?>${svg()}`, ['uploadscripted']]),
  ['XML declaration without an encoding', `<?xml version="1.0"?>${svg()}`, []],
  ['XML declaration never closed', `<?xml version="1.0" ${svg()}`, ['uploadscripted', 'uploadinvalidxml']],

  ['not well-formed', '<svg><g></svg>', ['uploadinvalidxml']],
  ['not XML', 'hello', ['uploadinvalidxml']],
  ['undeclared entity', svg('&nbsp;'), ['uploadinvalidxml']],
  ['root without a namespace', '<svg/>', []],
  ['root with a prefix', '<s:svg xmlns:s="http://www.w3.org/2000/svg"/>', []],
  ['root of another name', '<g xmlns="http://www.w3.org/2000/svg"/>', ['filetype-mime-mismatch']],
  ['root in another namespace', '<svg xmlns="http://purl.org/dc/terms/"/>', ['filetype-mime-mismatch']],
  ['stylesheet instruction', `<?xml-stylesheet href="a.css"?>${svg()}`, ['upload-scripted-pi-callback']],
  ['stylesheet instruction in the drawing', svg('<g><?xml-stylesheet href="#a"?></g>'), ['upload-scripted-pi-callback']],
  ['other instruction', `<?xpacket begin="" ?>${svg('<?other?>')}`, []],

  ...group('DOCTYPE', doctype, {
    '': ['', DTD11,
      'PUBLIC "-//W3C//DTD SVG 1.0//EN" "http://www.w3.org/TR/2001/REC-SVG-20010904/DTD/svg10.dtd"',
      'PUBLIC "-//W3C//DTD SVG 20010719//EN" "http://www.w3.org/TR/2001/PR-SVG-20010719/DTD/svg10.dtd"',
      "PUBLIC '-//W3C//DTD SVG 1.1 Basic//EN' 'http://www.w3.org/Graphics/SVG/1.1/DTD/svg11-basic.dtd'",
      'PUBLIC "-//W3C//DTD SVG 1.1 Tiny//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11-tiny.dtd" []',
      `${DTD11} [ <!-- it's ]> --> <!ENTITY a "b"> ]`,
      `[<!ENTITY a '"b" &amp;&quot;&apos;'><!ENTITY b "&a;">]`, `[<!ENTITY a "${'x'.repeat(255)}">]`,
      '[<!ATTLIST svg xmlns:xlink CDATA #FIXED "http://www.w3.org/1999/xlink">]'],
    'upload-scripted-dtd': ['SYSTEM "svg.dtd"', 'SYSTEM "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"',
      'PUBLIC "-//ME//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"',
      'PUBLIC "-//W3C//DTD SVG 1.1//EN" "https://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"',
      'PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://example.org/svg11.dtd"'],
    uploadinvalidxml: ['[<!ELEMENT svg ANY>]', '[<!ENTITY a SYSTEM "b">]', '[<!ENTITY % a "b">]', `[<!ENTITY a "${'x'.repeat(256)}">]`,
      '[<!ENTITY b "c"><!ENTITY a "x&b;">]', '[<!ENTITY a "&#65;">]', '[<!NOTATION n SYSTEM "x">]', "[<?a it's?>]",
      '[<!ATTLIST svg xmlns:xlink CDATA #FIXED "http://example.org/">]', '[<!ATTLIST g fill CDATA "red">]'],
  }),
  ['DOCTYPE after comments and instructions', `<?xml version="1.0"?><!-- <!DOCTYPE --><?a b?>\n<!DOCTYPE svg SYSTEM "x">${svg()}`, ['upload-scripted-dtd']],
  ['DOCTYPE only in a comment', svg('<!-- <!DOCTYPE svg SYSTEM "x"> -->'), []],
  ['DOCTYPE with both kinds of problem', doctype('SYSTEM "x" [<!ELEMENT svg ANY>]'), ['upload-scripted-dtd', 'uploadinvalidxml']],

  ...group('namespace', (uri) => svg(`<metadata><x:y xmlns:x="${uri}"/></metadata>`), {
    '': ['http://www.w3.org/1999/02/22-rdf-syntax-ns#', 'http://www.w3.org/2000/01/rdf-schema#', 'http://purl.org/dc/elements/1.1/', 'http://creativecommons.org/ns#', 'http://web.resource.org/cc/', 'http://www.inkscape.org/namespaces/inkscape', 'http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd', 'http://inkscape.sourceforge.net/DTD/sodipodi-0.dtd', 'http://ns.adobe.com/AdobeIllustrator/10.0/', 'adobe:ns:meta/', 'http://ns.adobe.com/xap/1.0/', 'http://ns.adobe.com/xap/1.0/sType/ResourceRef#', 'http://schemas.microsoft.com/visio/2003/SVGExtensions/', 'http://ns.adobe.com/exif/1.0/', 'http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/', 'http://www.opengis.net/gml', 'http://www.freesoftware.fsf.org/bkchem/cdml', 'HTTP://PURL.ORG/DC/TERMS/', '&amp;ns_svg;'],
    uploadscriptednamespace: ['http://www.w3.org/1999/xhtml', 'http://example.org/', '&amp;svg;'],
  }),
  ['namespace: none', svg('<g xmlns=""/>'), []],
  ['namespace: declared but not used by an element', svg('', ' xmlns:e="http://example.org/" e:a="b"'), []],
  ['namespace: an Adobe entity', `<!DOCTYPE svg [<!ENTITY ns_own "http://example.org/">]>${svg('<x:y xmlns:x="&ns_own;"/>')}`, []],
  ['namespace: another entity', `<!DOCTYPE svg [<!ENTITY own "http://example.org/">]>${svg('<x:y xmlns:x="&own;"/>')}`, ['uploadscriptednamespace']],
  ['namespace: an Adobe entity not used for it', `<!DOCTYPE svg [<!ENTITY ns_own "http://example.org/">]>${svg('<x:y xmlns:x="http://example.org/"/>')}`, ['uploadscriptednamespace']],

  ...group('element', (s) => svg(PAD + s), {
    'uploaded-script-svg': ['<script/>', '<SCRIPT/>', '<handler/>', '<stylesheet/>', '<iframe/>', '<d:script xmlns:d="http://purl.org/dc/terms/"/>'],
    'uploaded-event-handler-on-svg': ['<g onclick="a"/>', '<g ONfoo=""/>', '<g xlink:onfoo="a"/>', '<i:e xmlns:i="http://www.inkscape.org/namespaces/inkscape" i:only="a"/>'],
    'uploaded-href-attribute-svg': ['<image href="a.png"/>', '<image href="https://example.org/a.png"/>', '<use xlink:href="a.svg#b"/>', '<a href="page"/>', '<a href="//example.org/"/>', '<a href="mailto:a@example.org"/>', '<a href="javascript:a()"/>'],
    'uploaded-href-unsafe-target-svg': ['<image href="data:image/svg+xml,x"/>', '<a href="data:text/html,x"/>', '<image href="data:,x"/>', '<image href="data:image/png"/>', '<image href="data:image/pngx,x"/>'],
    'uploaded-animate-svg': ['<animate attributeName="href"/>', '<animateTransform attributeName="xlink:HREF"/>', '<animate attributeName="any:href"/>'],
    'uploaded-setting-event-handler-svg': ['<set attributeName="onclick"/>', '<animate attributeName="OnLoad"/>'],
    'uploaded-setting-href-svg': ['<set attributeName="href"/>', '<set attributeName="xlink:href"/>'],
    'uploaded-wrong-setting-svg': ['<set to="http://x"/>', '<set to="a HTTPS://x"/>', '<set to="data:x"/>', '<set to="javascript:a"/>'],
    'uploaded-setting-handler-svg': ['<g handler="data:x"/>', '<set handler="vbscript:x"/>'],
    'uploaded-image-filter-svg': [`<image filter="'url(a)'"/>`],
    'uploaded-remote-url-svg': [...['font', 'clip-path', 'fill', 'filter', 'marker', 'marker-start', 'marker-mid', 'marker-end', 'mask', 'stroke', 'cursor', 'style'].map((a) => `<g ${a}="a:url(x)"/>`), '<image filter="url(a)"/>'],
    '': ['<g><desc>&lt;script></desc></g>', '<i:e xmlns:i="http://www.inkscape.org/namespaces/inkscape" only_selected="true"/>',
      '<use href="#a"/>', '<g xlink:href=""/>', '<a href="http://example.org/"/>', '<a xlink:href="HTTPS://example.org/"/>',
      ...['gif', 'jpeg', 'jpg', 'png', 'apng', 'webp', 'avif', 'PNG'].map((t) => `<image href="data:image/${t};base64,AA=="/>`),
      '<image href="data:image/png,x"/>', '<image href="data:image/png;a=b;base64,AA=="/>',
      '<animate attributeName="x"/>', '<animateMotion attributeName="href"/>', '<animateTransform attributeName="onclick"/>', '<set attributeName="fill" to="red"/>',
      '<animate to="http://x"/>', '<set to="#a"/>', '<g handler="a"/>', '<image filter="url(#a)"/>', `<g filter="'url(a)'"/>`, '<g transform="url(x)"/>',
      '<style>a{}<title>url(x) {</title></style>', '<style/>'],
  }),

  ...group('stylesheet', style, {
    'uploaded-hostile-svg': ['a{fill:url(x)}', 'a{fill:url("x")}', "a{fill:URL( 'http://x' )}", 'a{fill:url()}', 'a{fill:\\75rl(x)}', 'a{fill:u\\00072 l(x)}', 'a{fill:url(\\78)}', 'a{fill:url(#a b)}', 'a{fill:url(#a"b)}',
      'a{fill:url(data:font/woff,x)}', '@font-face{} a{fill:url(data:font/woff,x)}', '@font-face{src:url(data:text/html,x)}', '@font-face{src:url(x.woff)}',
      'a{b:src("x")}', 'a{b:IMAGE("x")}', 'a{b:image-set("x")}', 'a{b:im\\61ge("x")}',
      '@import "x";', '@\\69mport "x";', '@media x{@import "x";}', '@charset "utf-8";', '@a1{}', '@a_b{}', 'a{b:\x7f}',
      'a{b:"x}', 'a{b:"x\n"}', 'a{} /* x', 'a{', 'a{b:(}', 'a{b:url(#x', 'a{b:\\\n}', 'a{}\\', 'a{}}', 'a{b:)}', 'a{b:[)]}', 'a{} b', '@media x', 'a{};', 'a{<!--}', nested(101)],
    '': ['', ' ', 'a{fill:url(#b)}', 'a{fill:url( "#b" )}', "a{fill:url('\\23 b')}", 'a{b:"url(x)"}', '/* url(x) @import */ a{}', 'a{b:"\\\nx"}', 'a{b:1url(x)}', 'a{b:my-url(x)}', 'a{b:url (x)}', '#url(x){}',
      '@font-face{src:url(data:font/woff2;base64,AA==)}', '@font-face{src:url("data:;base64,AA==")}', '@media x{@FONT-face{src:local(a), url(DATA:font/ttf,x)}}',
      '@media (min-width:1px){a:hover>b,c[d="e"]{fill:#fff}}', '@-webkit-keyframes a{0%{x:1.5e-3px}to{x:-.5%}}', '@namespace "http://www.w3.org/2000/svg";', '<!-- a{} -->', 'a{b}', 'é{ü:"\\e9"}', 'a{b:c;;}', nested(100)],
  }),
  ['stylesheet: in CDATA', svg('<style><![CDATA[a>b{fill:url(x)}]]></style>'), ['uploaded-hostile-svg']],

  ...group('presentation attribute', filled, {
    'uploaded-remote-url-svg': ['url(x)', 'url("x#a")', '\\75rl(x)', 'image-set("x")', 'src("x")', 'rgb(1', '"x', 'red /* x', 'url(#a', 'url(', '[', 'url(data:font/woff,x)', '\x7f'],
    '': ['', 'red', '#fff', 'url(#a) red', "url('#a')", 'rgb(1,2,3)', 'red)', 'a:b;c', 'red\\', '/* x */ red', '@import'],
  }),

  ...group('style attribute', styled, {
    'uploaded-remote-url-svg': ['fill:url(x)', 'fill:\\75rl(x)', 'a:image("x")', 'a:url(#b', 'a:url(#b);c', 'a\\62', 'a /* b */', 'a \ufffd', 'a &#58;', 'a &colon;', 'a EXPRESSION', '{a:expression(b)}', '=accelerator:a', '=-o-link:a', '=-o-link-source:a', '=-o-replace:a', '=url(#a)', 'a "src("', 'a "image("', 'a "image-set("', '=attr(a url)', '=attr(a type(<URL>))', 'a:"b\\', 'a:/* b'],
    '': ['', 'fill:red', 'fill:red;;stroke', 'fill:red;-x:1;', ';', 'fill', '*zoom:1', 'a:(', 'a:"b', 'a:b}', 'fill:url(#a)', 'a:b/* c */', 'a:"\\62"', 'a:expression(b)', '--a:{b;c}', 'a:attr(b url)', '=attr(b)', '=attr(b) url', '@import'],
  }),

  // Hostile repetition: anything slower than linear would take minutes here.
  ...['<!--', '<a b=', '/*', '\\', '(', 'url('].flatMap((unit) => {
    const text = unit.repeat(500000 / unit.length);
    return [
      [`500 kB of ${unit}`, text, ['uploadinvalidxml']],
      [`500 kB of ${unit} in a stylesheet`, style(text), unit === '<!--' ? [] : ['uploaded-hostile-svg']],
      [`500 kB of ${unit} in fill`, filled(text), ['/*', '(', 'url('].includes(unit) ? ['uploaded-remote-url-svg'] : []],
    ];
  }),
];
