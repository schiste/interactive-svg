// Predicts whether Wikimedia Commons would refuse an SVG, by porting MediaWiki's own checks.
//
// Source: https://github.com/wikimedia/mediawiki
//   commit 0f380810646e502741a59b5ebf1e8805fcfea9ab (master, 2026-12-22)
//   includes/Upload/UploadVerification.php  detectScript, checkXMLEncodingMismatch,
//                                           checkSvgPICallback, checkSvgExternalDTD,
//                                           checkSvgScriptCallback
//   includes/Upload/SvgCssChecker.php       the CSS checks
//   includes/libs/Mime/XmlTypeCheck.php     parsing, checkDTDIsSafe
//   includes/libs/Mime/MimeAnalyzer.php     the type is guessed from the root element
//   includes/Parser/Sanitizer.php           checkCss (fallback for style attributes)
// and https://github.com/wikimedia/css-sanitizer tag v6.2.3, src/Parser (the CSS tokenizer).
// On that day Commons ran 1.48.0-wmf.9 (1926376d4a1e). Its copy differs in one line:
// `attributeName="href"` was refused on <animate> only, not yet on <animateTransform>.
//
// The codes are MediaWiki's message keys. MediaWiki stops at one problem; this lists them all.
// Not covered, because the source cannot tell: AbuseFilter rules, the virus scanner, title and
// duplicate checks, and human review. Those answers come from Commons itself (api/stash.php).

import { scanXml } from './xml-scan.js';

const SAFE_XML_ENCODINGS = ['UTF-8', 'US-ASCII', 'ISO-8859-1', 'ISO-8859-2', 'UTF-16', 'UTF-32',
  'WINDOWS-1250', 'WINDOWS-1251', 'WINDOWS-1252', 'WINDOWS-1253', 'WINDOWS-1254', 'WINDOWS-1255',
  'WINDOWS-1256', 'WINDOWS-1257', 'WINDOWS-1258'];

const ALLOWED_DTDS = [
  'http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd',
  'http://www.w3.org/TR/2001/REC-SVG-20010904/DTD/svg10.dtd',
  'http://www.w3.org/Graphics/SVG/1.1/DTD/svg11-basic.dtd',
  'http://www.w3.org/Graphics/SVG/1.1/DTD/svg11-tiny.dtd',
  'http://www.w3.org/TR/2001/PR-SVG-20010719/DTD/svg10.dtd',
];

// Compared in lower case, as MediaWiki does. An element in any other namespace is refused.
const VALID_NAMESPACES = new Set(`
adobe:ns:meta/
http://c2pa.org/
http://c2pa.org/manifest
http://cipa.jp/exif/1.0/
http://creativecommons.org/ns#
http://developer.sonyericsson.com/cell/1.0/
http://inkscape.sourceforge.net/dtd/sodipodi-0.dtd
http://iptc.org/std/iptc4xmpcore/1.0/xmlns/
http://iptc.org/std/iptc4xmpext/2008-02-29/
http://leica-camera.com/digital-shift-assistant/1.0/
http://ns.acdsee.com/iptc/1.0/
http://ns.acdsee.com/regions/
http://ns.adobe.com/adobeillustrator/10.0/
http://ns.adobe.com/adobesvgviewerextensions/3.0/
http://ns.adobe.com/album/1.0/
http://ns.adobe.com/camera-raw-defaults/1.0/
http://ns.adobe.com/camera-raw-embedded-lens-profile/1.0/
http://ns.adobe.com/camera-raw-saved-settings/1.0/
http://ns.adobe.com/camera-raw-settings/1.0/
http://ns.adobe.com/creatoratom/1.0/
http://ns.adobe.com/dicom/
http://ns.adobe.com/exif/1.0/
http://ns.adobe.com/exif/1.0/aux/
http://ns.adobe.com/extensibility/1.0/
http://ns.adobe.com/flows/1.0/
http://ns.adobe.com/hdr-gain-map/1.0/
http://ns.adobe.com/hdr-metadata/1.0/
http://ns.adobe.com/ix/1.0/
http://ns.adobe.com/lightroom/1.0/
http://ns.adobe.com/illustrator/1.0/
http://ns.adobe.com/imagereplacement/1.0/
http://ns.adobe.com/pdf/1.3/
http://ns.adobe.com/pdfx/1.3/
http://ns.adobe.com/photoshop/1.0/
http://ns.adobe.com/photoshop/1.0/camera-profile
http://ns.adobe.com/photoshop/1.0/panorama-profile
http://ns.adobe.com/raw/1.0/
http://ns.adobe.com/swf/1.0/
http://ns.adobe.com/saveforweb/1.0/
http://ns.adobe.com/tiff/1.0/
http://ns.adobe.com/variables/1.0/
http://ns.adobe.com/xap/1.0/
http://ns.adobe.com/xap/1.0/bj/
http://ns.adobe.com/xap/1.0/g/
http://ns.adobe.com/xap/1.0/g/img/
http://ns.adobe.com/xap/1.0/mm/
http://ns.adobe.com/xap/1.0/plus/
http://ns.adobe.com/xap/1.0/rights/
http://ns.adobe.com/xap/1.0/stype/dimensions#
http://ns.adobe.com/xap/1.0/stype/font#
http://ns.adobe.com/xap/1.0/stype/manifestitem#
http://ns.adobe.com/xap/1.0/stype/resourceevent#
http://ns.adobe.com/xap/1.0/stype/resourceref#
http://ns.adobe.com/xap/1.0/stype/version#
http://ns.adobe.com/xap/1.0/t/pg/
http://ns.adobe.com/xmp/1.0/dynamicmedia/
http://ns.adobe.com/xmp/identifier/qual/1.0/
http://ns.adobe.com/xmp/note/
http://ns.adobe.com/xmp/stype/area#
http://ns.apple.com/adjustment-settings/1.0/
http://ns.apple.com/faceinfo/1.0/
http://ns.apple.com/hdrgainmap/1.0/
http://ns.apple.com/pixeldatainfo/1.0/
http://ns.exiftool.org/1.0/
http://ns.extensis.com/extensis/1.0/
http://ns.fastpictureviewer.com/fpv/1.0/
http://ns.google.com/photos/1.0/audio/
http://ns.google.com/photos/1.0/camera/
http://ns.google.com/photos/1.0/container/
http://ns.google.com/photos/1.0/creations/
http://ns.google.com/photos/1.0/depthmap/
http://ns.google.com/photos/1.0/focus/
http://ns.google.com/photos/1.0/image/
http://ns.google.com/photos/1.0/panorama/
http://ns.google.com/photos/dd/1.0/profile/
http://ns.google.com/videos/1.0/spherical/
http://ns.idimager.com/ics/1.0/
http://ns.iview-multimedia.com/mediapro/1.0/
http://ns.leiainc.com/photos/1.0/image/
http://ns.microsoft.com/expressionmedia/1.0/
http://ns.microsoft.com/photo/1.0
http://ns.microsoft.com/photo/1.1
http://ns.microsoft.com/photo/1.2/
http://ns.microsoft.com/photo/1.2/t/region#
http://ns.microsoft.com/photo/1.2/t/regioninfo#
http://ns.nikon.com/asteroid/1.0/
http://ns.nikon.com/nine/1.0/
http://ns.nikon.com/sdc/1.0/
http://ns.optimasc.com/dex/1.0/
http://ns.seal/2024/1.0/
http://ns.useplus.org/ldf/xmp/1.0/
http://prismstandard.org/namespaces/basic/2.0/
http://prismstandard.org/namespaces/pmi/2.2/
http://prismstandard.org/namespaces/prismusagerights/2.1/
http://prismstandard.org/namespaces/prl/2.1/
http://prismstandard.org/namespaces/prm/3.0/
http://purl.org/dc/elements/1.1/
http://purl.org/dc/elements/1.1
http://rs.tdwg.org/dwc/index.htm
http://schemas.microsoft.com/visio/2003/svgextensions/
http://sodipodi.sourceforge.net/dtd/sodipodi-0.dtd
http://taptrix.com/inkpad/svg_extensions
http://www.digikam.org/ns/1.0/
http://www.dji.com/drone-dji/1.0/
http://www.metadataworkinggroup.com/schemas/collections/
http://www.metadataworkinggroup.com/schemas/keywords/
http://www.metadataworkinggroup.com/schemas/regions/
http://web.resource.org/cc/
http://www.freesoftware.fsf.org/bkchem/cdml
http://www.inkscape.org/namespaces/inkscape
http://www.opengis.net/gml
http://www.w3.org/1999/02/22-rdf-syntax-ns#
http://www.w3.org/2000/01/rdf-schema#
http://www.w3.org/2000/svg
http://www.w3.org/2000/02/svg/testsuite/description/
http://www.w3.org/tr/rec-rdf-syntax/
http://xmp.gettyimages.com/gift/1.0/
`.trim().split('\n').concat(''));

const CSS_ATTRS = new Set(['font', 'clip-path', 'fill', 'filter', 'marker', 'marker-end',
  'marker-mid', 'marker-start', 'mask', 'stroke', 'cursor']);

const TOKEN = "[a-zA-Z0-9!#$&'*+.^_`{|}~-]+";
const DATA_IMAGE = new RegExp(`^data:\\s*image/(gif|jpeg|jpg|a?png|webp|avif)(;${TOKEN}=(${TOKEN}|"([\\0-\\x0c\\x0e-\\x21\\x23-\\x5b\\x5d-\\x7f]+|\\\\[\\0-\\x7f])*"))*(;base64)?`, 'i');
const REMOTE = /(http|https|data|script):/i;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x08\x0b\x0e-\x1f\x7f]/;

export function checkSvg(svgText) {
  const found = [];
  const add = (code, message) => {
    if (!found.some((f) => f.code === code && f.message === message)) found.push({ code, message });
  };
  checkBytes(svgText, add);

  const doc = new DOMParser().parseFromString(svgText.replace(/^\ufeff/, ''), 'image/svg+xml');
  if (doc.querySelector('parsererror')) {
    add('uploadinvalidxml', 'The file is not well-formed XML.');
    return found;
  }
  const root = doc.documentElement;
  if (root.localName !== 'svg' || (root.namespaceURI && root.namespaceURI !== 'http://www.w3.org/2000/svg')) {
    add('filetype-mime-mismatch', 'The root element is not <svg>, so Commons would not recognise the file as SVG.');
  }
  for (const token of scanXml(svgText)) {
    if (token.type === 'pi' && /xml-stylesheet/i.test(token.name)) {
      add('upload-scripted-pi-callback', 'Commons does not accept <?xml-stylesheet?>. Put the CSS in a <style> element.');
    }
    if (token.type === 'doctype') checkDoctype(svgText.slice(token.start, token.end), add);
  }
  for (const element of doc.getElementsByTagName('*')) checkElement(element, add);
  return found;
}

// detectScript(): only the first 1024 bytes are searched for text that looks like HTML or
// script, wherever it stands: in a comment, a title or stored code alike.
function checkBytes(svgText, add) {
  const bytes = new TextEncoder().encode(svgText).subarray(0, 1024);
  const head = String.fromCharCode(...bytes);
  const refuse = (what) => add('uploadscripted', `The first 1024 bytes contain ${what}, which Commons takes for a script or a web page.`);

  if (head.includes('<?php')) add('filetype-badmime', 'The first 1024 bytes contain "<?php", so Commons would take the file for PHP.');
  let chunk = head.toLowerCase().trim();
  if (/<!doctype *x?html/.test(chunk)) refuse('an HTML doctype');
  checkEncoding(svgText.slice(0, 4096), refuse);
  for (const tag of ['<body', '<head', '<html', '<script']) if (chunk.includes(tag)) refuse(`"${tag}"`);
  chunk = decodeCharacterReferences(chunk);
  if (/type\s*=\s*['"]?\s*(?:\w*\/)?(?:ecma|java)/i.test(chunk)) refuse('a script type');
  if (/(?:href|src|data)\s*=\s*['"]?\s*(?:ecma|java)script:/i.test(chunk)) refuse('a javascript: address');
  if (/url\s*\(\s*['"]?\s*(?:ecma|java)script:/i.test(chunk)) refuse('a javascript: address in CSS');
}

// checkXMLEncodingMismatch(). The text here is already decoded, so the attempts at UTF-16 and
// UTF-32 are left out: this site always uploads UTF-8.
function checkEncoding(head, refuse) {
  const declaration = /<\?xml\b([\s\S]*?)\?>/i.exec(head);
  if (declaration) {
    const encoding = /encoding[ \t\n\r]*=[ \t\n\r]*['"]([\s\S]*?)['"]/i.exec(declaration[1]);
    if (encoding && !SAFE_XML_ENCODINGS.includes(encoding[1].toUpperCase())) refuse(`the unsupported encoding "${encoding[1]}"`);
  } else if (/<\?xml\b/i.test(head)) {
    refuse('an unfinished XML declaration');
  }
}

function decodeCharacterReferences(text) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", colon: ':', tab: '\t', newline: '\n', nbsp: '\u00a0', lpar: '(', sol: '/', equals: '=' };
  const char = (n) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '\ufffd');
  return text.replace(/&(?:([a-z0-9]+);|#([0-9]+);|#x([0-9a-f]+);)/gi, (all, name, dec, hex) => {
    if (name) return named[name.toLowerCase()] ?? all;
    return char(dec ? parseInt(dec, 10) : parseInt(hex, 16));
  });
}

function checkDoctype(text, add) {
  const m = /^<!DOCTYPE\s*\S+?\s*(?:(PUBLIC)\s*(?:"([^"]*)"|'([^']*)')\s*(?:"([^"]*)"|'([^']*)')|(SYSTEM)\s*(?:"([^"]*)"|'([^']*)'))?\s*(?:\[\s*([\s\S]*)\])?\s*>$/.exec(text);
  if (!m) {
    add('uploadinvalidxml', 'Commons cannot read the DOCTYPE.');
    return;
  }
  const publicId = m[2] ?? m[3] ?? '';
  const systemId = m[4] ?? m[5] ?? m[7] ?? m[8];
  if ((m[1] || m[6]) && (m[6] || !ALLOWED_DTDS.includes(systemId) || !publicId.startsWith('-//W3C//'))) {
    add('upload-scripted-dtd', `The DOCTYPE refers to "${systemId}". Only the standard SVG ones are accepted; it can usually be removed.`);
  }
  const safe = /^(?:\s*<!ENTITY\s+\S+\s+(?:"(?:&[^"%&;]{1,64};|(?:[^"%&]|&amp;|&quot;){0,255})"|'(?:&[^'%&;]{1,64};|(?:[^'%&]|&amp;|&apos;){0,255})')\s*>|\s*<!--(?:[^-]|-[^-])*-->|\s*<!ATTLIST svg xmlns:xlink CDATA #FIXED "http:\/\/www.w3.org\/1999\/xlink">)*\s*$/;
  if (m[9] && !safe.test(m[9])) {
    add('uploadinvalidxml', 'The DOCTYPE contains declarations that Commons does not accept (only short, simple entities are).');
  }
}

// checkSvgScriptCallback(): one element, its attributes and, for <style>, its text. The text of
// any other element is never examined.
function checkElement(element, add) {
  const refusal = elementRefusal(element);
  if (refusal) add(...refusal);
}

function elementRefusal(element) {
  const namespace = (element.namespaceURI ?? '').toLowerCase();
  const name = element.localName.toLowerCase();
  const tag = `<${element.tagName}>`;

  if (!VALID_NAMESPACES.has(namespace) && !/^&(#38;)*ns_[a-z_]+;$/.test(namespace)) {
    return ['uploadscriptednamespace', `${tag} is in the namespace "${element.namespaceURI}", which is not on Commons' list of accepted ones.`];
  }
  if (['script', 'handler', 'stylesheet', 'iframe'].includes(name)) {
    return ['uploaded-script-svg', `Commons does not accept ${tag} elements.`];
  }
  if (name === 'style') {
    const problem = checkStyleTag(ownText(element));
    if (problem) return ['uploaded-hostile-svg', `Commons does not accept the CSS in <style>: ${problem}.`];
  }
  for (const attr of element.attributes) {
    if (attr.namespaceURI === 'http://www.w3.org/2000/xmlns/') continue;
    const refusal = attributeRefusal({ namespace, name, tag }, attr);
    if (refusal) return refusal;
  }
  return null;
}

// XmlTypeCheck gathers the element's own text nodes, each one trimmed.
function ownText(element) {
  return [...element.childNodes].filter((n) => n.nodeType === 3 || n.nodeType === 4)
    // eslint-disable-next-line no-control-regex
    .map((n) => n.data.replace(/^[ \t\n\r\0\x0b]+|[ \t\n\r\0\x0b]+$/g, '')).join('');
}

function attributeRefusal({ namespace, name, tag }, attr) {
  const key = attr.localName.toLowerCase();
  const value = attr.value.toLowerCase();
  const shown = `${tag} has ${attr.name}="${attr.value.length > 80 ? `${attr.value.slice(0, 77)}...` : attr.value}"`;
  const inkscape = namespace === 'http://www.inkscape.org/namespaces/inkscape' && !attr.namespaceURI;

  if (key.startsWith('on') && !inkscape) return ['uploaded-event-handler-on-svg', `${shown}: event handlers are not accepted.`];
  if (key === 'href' && value !== '') {
    const isData = value.startsWith('data:');
    if (!isData && !value.startsWith('#') && !(name === 'a' && /^https?:\/\//.test(value))) {
      return ['uploaded-href-attribute-svg', `${shown}: only #fragments and embedded data: images are accepted (and http or https on <a>).`];
    }
    if (isData && !DATA_IMAGE.test(value)) {
      return ['uploaded-href-unsafe-target-svg', `${shown}: only GIF, JPEG, PNG, WebP and AVIF may be embedded.`];
    }
  }
  if (key === 'attributename') {
    if ((name === 'animate' || name === 'animatetransform') && value.split(':').pop() === 'href') {
      return ['uploaded-animate-svg', `${shown}: animating href is not accepted.`];
    }
    if ((name === 'set' || name === 'animate') && value.startsWith('on')) {
      return ['uploaded-setting-event-handler-svg', `${shown}: animating an event handler is not accepted.`];
    }
    if (name === 'set' && value.includes('href')) return ['uploaded-setting-href-svg', `${shown}: setting href is not accepted.`];
  }
  if (name === 'set' && key === 'to' && REMOTE.test(value)) return ['uploaded-wrong-setting-svg', `${shown}: that target is not accepted.`];
  if (key === 'handler' && REMOTE.test(value)) return ['uploaded-setting-handler-svg', `${shown}: that handler is not accepted.`];
  const css = (key === 'style' && checkStyleAttribute(value)) || (CSS_ATTRS.has(key) && checkPresentationAttribute(value));
  if (css) return ['uploaded-remote-url-svg', `${shown}: Commons does not accept this CSS (${css}).`];
  if (name === 'image' && key === 'filter' && /url\s*\(\s*["']?[^#]/i.test(value)) {
    return ['uploaded-image-filter-svg', `${shown}: only url(#...) is accepted.`];
  }
  return null;
}

// --- CSS: SvgCssChecker. Each check returns a description of the problem, or null. ---

function checkStyleTag(css) {
  if (CONTROL.test(css)) return 'it contains a control character';
  const { tokens, errors } = tokenizeCss(css);
  const rules = splitRules(tokens, errors);
  if (errors.length) return errors[0];
  for (const rule of rules) {
    const at = rule[0].type === 'at' ? rule[0].value : null;
    if (at !== null && (/^(charset|import)$/i.test(at) || /[^-a-z]/.test(at.toLowerCase()))) return `@${at} is not accepted`;
    const problem = checkCssTokens(rule, at === 'font-face');
    if (problem) return problem;
  }
  return null;
}

function checkStyleAttribute(css) {
  if (CONTROL.test(css)) return 'control character';
  const { tokens, errors } = tokenizeCss(css);
  checkBalance(tokens, errors);
  if (!errors.length) checkDeclarations(tokens, errors);
  // With syntax errors, MediaWiki accepts the attribute if its wikitext sanitizer would not
  // alter it: no escapes, no comments and none of the risky words.
  if (errors.length) return isPlainCss(css) ? null : errors[0];
  return checkCssTokens(tokens, false);
}

function checkPresentationAttribute(css) {
  if (CONTROL.test(css)) return 'control character';
  const { tokens, errors } = tokenizeCss(css);
  checkBalance(tokens, errors);
  return errors[0] ?? checkCssTokens(tokens, false);
}

function isPlainCss(css) {
  return !css.includes('\\') && !css.includes('/*') && !css.includes('\ufffd') && decodeCharacterReferences(css) === css
    && !/expression|accelerator\s*:|-o-link\s*:|-o-link-source\s*:|-o-replace\s*:|url\s*\(|src\s*\(|image\s*\(|image-set\s*\(|attr\s*\([^)]+[\s,]+url/i.test(css);
}

function checkCssTokens(tokens, allowDataFonts) {
  const allowed = (url) => url.startsWith('#')
    || (allowDataFonts && (url.startsWith('data:font/') || url.startsWith('data:;base64,')));
  for (let i = 0; i < tokens.length; i++) {
    const { type, value } = tokens[i];
    if (type === 'bad-url' || (type === 'url' && !allowed(value))) return `url(${(value ?? '').slice(0, 60)}) is not accepted, only url(#...)`;
    if (type !== 'function') continue;
    const name = value.toLowerCase();
    if (name === 'url') {
      let j = i + 1;
      while (tokens[j]?.type === 'space') j++;
      if (tokens[j]?.type !== 'string' || !allowed(tokens[j].value)) return `url("${(tokens[j]?.value ?? '').slice(0, 60)}") is not accepted, only url("#...")`;
    } else if (['src', 'image', 'image-set'].includes(name)) {
      return `${name}() is not accepted`;
    }
  }
  return null;
}

const CLOSER = { '{': '}', '[': ']', '(': ')', function: ')' };

// Index just after the component value at i. Like the parser it follows, a block runs to its own
// closing token; a different one in between is an ordinary token.
function skipValue(tokens, i, errors) {
  const end = CLOSER[tokens[i].type];
  if (!end) return i + 1;
  const stack = [end];
  let j = i + 1;
  for (; j < tokens.length && stack.length; j++) {
    if (tokens[j].type === stack.at(-1)) stack.pop();
    else if (CLOSER[tokens[j].type]) stack.push(CLOSER[tokens[j].type]);
    if (stack.length > 100) {
      errors.push('it is nested too deeply');
      return tokens.length;
    }
  }
  if (stack.length) errors.push('a bracket is not closed');
  return j;
}

function checkBalance(tokens, errors) {
  for (let i = 0; i < tokens.length;) i = skipValue(tokens, i, errors);
}

function splitRules(tokens, errors) {
  const rules = [];
  let i = 0;
  while (i < tokens.length) {
    if (['space', 'cdo', 'cdc'].includes(tokens[i].type)) { i++; continue; }
    const start = i;
    const isAt = tokens[i].type === 'at';
    let done = false;
    while (i < tokens.length && !done) {
      done = tokens[i].type === '{' || (isAt && tokens[i].type === ';');
      i = skipValue(tokens, i, errors);
    }
    if (!done) errors.push('it ends in the middle of a rule');
    rules.push(tokens.slice(start, i));
  }
  return rules;
}

function checkDeclarations(tokens, errors) {
  let i = 0;
  while (i < tokens.length) {
    if (tokens[i].type === 'space' || tokens[i].type === ';') { i++; continue; }
    if (tokens[i].type !== 'ident') errors.push('it is not a list of declarations');
    else {
      let j = i + 1;
      while (tokens[j]?.type === 'space') j++;
      if (tokens[j]?.type !== ':') errors.push('a colon is missing');
    }
    while (i < tokens.length && tokens[i].type !== ';') i = skipValue(tokens, i, errors);
  }
}

function tokenizeCss(input) {
  const css = input.replace(/\r\n?|\f/g, '\n').replace(/\0/g, '\ufffd');
  const tokens = [];
  const errors = [];
  let i = 0;
  const NAME = /(?:[-\w\u0080-\uffff]|\\[^\n])/y;
  const isStart = (at) => /^(?:-?(?:[a-z_\u0080-\uffff]|\\[^\n])|--)/i.test(css.slice(at, at + 3));
  const escape = () => { // at the backslash
    const hex = /^\\([0-9a-f]{1,6})[ \t\n]?/i.exec(css.slice(i, i + 8));
    if (hex) {
      i += hex[0].length;
      const n = parseInt(hex[1], 16);
      return n === 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff) ? '\ufffd' : String.fromCodePoint(n);
    }
    if (i + 1 >= css.length) { errors.push('a backslash ends it'); i++; return '\ufffd'; }
    i += 2;
    return css[i - 1];
  };
  const name = () => {
    let out = '';
    for (;;) {
      NAME.lastIndex = i;
      if (!NAME.test(css)) return out;
      if (css[i] === '\\') out += escape();
      else out += css[i++];
    }
  };
  const url = () => {
    const bad = (error) => {
      if (error) errors.push(error);
      while (i < css.length && css[i] !== ')') {
        if (css[i] === '\\') escape();
        else i++;
      }
      i++;
      tokens.push({ type: 'bad-url', value: '' });
    };
    let value = '';
    while (/[ \t\n]/.test(css[i] ?? '')) i++;
    for (;;) {
      if (i >= css.length) { errors.push('url( is not closed'); break; }
      const c = css[i];
      if (c === ')') { i++; break; }
      if (/[ \t\n]/.test(c)) {
        while (/[ \t\n]/.test(css[i] ?? '')) i++;
        if (i < css.length && css[i] !== ')') { bad(); return; }
      } else if (/["'(]/.test(c) || CONTROL.test(c)) { bad('url() contains a character that must be quoted'); return; } else if (c === '\\') {
        if (css[i + 1] === '\n') { bad('it contains a wrong escape'); return; }
        value += escape();
      } else { value += c; i++; }
    }
    tokens.push({ type: 'url', value });
  };
  const string = (quote) => {
    let value = '';
    i++;
    for (;;) {
      if (i >= css.length) { errors.push('a quoted string is not closed'); break; }
      if (css[i] === quote) { i++; break; }
      if (css[i] === '\n') { errors.push('a quoted string contains a line break'); break; }
      if (css[i] === '\\') {
        if (i + 1 >= css.length) i++;
        else if (css[i + 1] === '\n') i += 2;
        else value += escape();
      } else value += css[i++];
    }
    tokens.push({ type: 'string', value });
  };

  while (i < css.length) {
    const c = css[i];
    const number = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?/i.exec(css.slice(i, i + 64));
    if (css.startsWith('/*', i)) {
      const end = css.indexOf('*/', i + 2);
      if (end < 0) errors.push('a comment is not closed');
      i = end < 0 ? css.length : end + 2;
    } else if (/[ \t\n]/.test(c)) {
      while (/[ \t\n]/.test(css[i] ?? '')) i++;
      tokens.push({ type: 'space' });
    } else if (c === '"' || c === "'") string(c);
    else if (number) {
      i += number[0].length;
      if (isStart(i)) name();
      tokens.push({ type: 'number' });
    } else if (css.startsWith('-->', i)) { i += 3; tokens.push({ type: 'cdc' }); } else if (css.startsWith('<!--', i)) { i += 4; tokens.push({ type: 'cdo' }); } else if (c === '@' && isStart(i + 1)) {
      i++;
      tokens.push({ type: 'at', value: name() });
    } else if (c === '#') { i++; tokens.push({ type: 'hash', value: name() }); } else if (isStart(i)) {
      const value = name();
      if (css[i] !== '(') { tokens.push({ type: 'ident', value }); continue; }
      i++;
      if (value.toLowerCase() === 'url' && !/^[ \t\n]*["']/.test(css.slice(i))) url();
      else tokens.push({ type: 'function', value });
    } else {
      if (c === '\\') errors.push('it contains a wrong escape');
      i++;
      tokens.push({ type: c });
    }
  }
  return { tokens, errors };
}
