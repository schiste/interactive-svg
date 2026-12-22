// The demo tour, injected into each SVG by live.js and run inside the drawing's own sandboxed
// document. Most files in the category wait for the reader: 108 react only to CSS :hover, and
// most SMIL ones start on `begin="x.click"` or `x.mouseover`. Previews can't be hovered or
// clicked, so the tour does it for them: it finds the parts that react and triggers them one
// after another. A real pointer, key or wheel event hands control back to the reader.
//
// It must stay self-contained: live.js injects its source text, so it cannot use imports or
// anything outside its own body.

export function demoTour(STEP_MS, MAX_TARGETS) {
  const doc = document;
  const targets = [];
  const reveals = new Set(); // elements whose :hover shows hidden content (flipbook frames)
  const add = (el, how) => {
    if (!el || el === doc.documentElement || el === window.isvg?.root || el.closest('a')) return; // never follow links
    if (!targets.some((t) => t.el === el)) targets.push({ el, how });
  };

  // 1. SMIL animations that begin on an event of another element: begin="id.click; ..."
  for (const a of doc.querySelectorAll('animate, animateTransform, animateMotion, animateColor, set')) {
    for (const part of (a.getAttribute('begin') || '').split(';')) {
      const m = /^\s*([^\s.;+-][^\s;+-]*)\.(click|mousedown|mouseup|mouseover|mouseenter|focusin|activate)\b/.exec(part);
      if (m) add(doc.getElementById(m[1]), /over|enter|focus/.test(m[2]) ? 'hover' : 'click');
    }
  }

  // 2. Inline script handlers.
  for (const el of doc.querySelectorAll('[onclick], [onmousedown], [onmouseover], [onmouseenter]')) {
    add(el, el.matches('[onclick], [onmousedown]') ? 'click' : 'hover');
  }

  // Stored code (docs/PUBLISHING.md) registers its handlers through isvg.on instead.
  for (const [el, type] of Array.isArray(window.isvg?.bound) ? window.isvg.bound : []) {
    if (!(el instanceof Element)) continue;
    if (/^(click|mousedown|mouseup)$/.test(type)) add(el, 'click');
    else if (/^mouse(over|enter)$/.test(type)) add(el, 'hover');
  }

  // 3. CSS :hover. A script can't set :hover, so each :hover rule is copied as a .isvg-demo
  //    rule, and the tour sets that class on the element the selector hovers.
  //    `:not(:hover)` is the opposite: there the class joins the condition, so that a part counts
  //    as hovered during its turn. A copy of such a rule would apply to everything, for good.
  const copies = [];
  const selectors = (text) => { // splits at the commas that are not inside brackets
    const out = [''];
    let depth = 0;
    for (const c of text) {
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      if (c === ',' && !depth) out.push('');
      else out[out.length - 1] += c;
    }
    return out;
  };
  const NOT_HOVER = /:not\(\s*:hover\s*\)/g;
  const walk = (list, owner) => {
    for (const rule of list) {
      if (rule.cssRules && !rule.selectorText) walk(rule.cssRules, rule); // @media and friends
      if (!rule.selectorText || !rule.selectorText.includes(':hover')) continue;
      const original = selectors(rule.selectorText);
      const plain = original.filter((sel) => sel.includes(':hover') && !/:not\([^)]*:hover/.test(sel));
      if (plain.length) {
        const body = rule.cssText.slice(rule.selectorText.length);
        copies.push([owner, plain.join().replace(/:hover\b/g, '.isvg-demo') + body]);
      }
      if (NOT_HOVER.test(rule.selectorText)) {
        rule.selectorText = rule.selectorText.replace(NOT_HOVER, ':not(:hover, .isvg-demo)');
      }
      for (const sel of original) {
        if (!sel.includes(':hover')) continue;
        const base = sel.split(/:not\(\s*:hover|:hover/)[0].trim();
        // A flipbook frame shows a hidden part inside itself on hover: `.frame:hover .content`.
        const shows = /\S/.test(sel.split(':hover')[1] || '')
          && /visibility|display|opacity/.test(rule.style ? rule.style.cssText : '');
        try {
          for (const el of doc.querySelectorAll(base || '*:not(*)')) {
            add(el, 'hover');
            if (shows) reveals.add(el);
          }
        } catch { /* exotic selector */ }
      }
    }
  };
  for (const sheet of doc.styleSheets) {
    try { walk(sheet.cssRules, sheet); } catch { /* unreadable sheet */ }
  }
  for (const [owner, text] of copies) {
    try { owner.insertRule(text, owner.cssRules.length); } catch { /* rule the parser rejects */ }
  }

  // 3D models (CMG Lee's "move left and right to rotate") are flipbooks: a row of sibling
  // groups of the same class, each revealing one pre-rendered view on :hover. Sampling 12 of
  // them reads as a slideshow, so play every frame in order, fast enough to read as a turn.
  const groups = new Map();
  for (const t of targets) {
    if (t.how !== 'hover' || !reveals.has(t.el)) continue;
    const key = t.el.parentNode;
    const run = groups.get(key) || [];
    if (!run.length || run[0].el.getAttribute('class') === t.el.getAttribute('class')) run.push(t);
    groups.set(key, run);
  }
  const frames = [...groups.values()].sort((a, b) => b.length - a.length)[0] || [];
  const spin = frames.length >= 12;

  // Large maps have hundreds of hover regions: tour an even spread of them.
  let tour = spin ? frames : targets;
  if (!spin && tour.length > MAX_TARGETS) {
    const stride = tour.length / MAX_TARGETS;
    tour = Array.from({ length: MAX_TARGETS }, (_, i) => targets[Math.floor(i * stride)]);
  }
  const say = (state) => {
    try { parent.postMessage({ isvgDemo: state, targets: tour.length, spin }, '*'); } catch { /* no parent */ }
  };
  if (!tour.length) return say('none');

  const fire = (el, type) => el.dispatchEvent(new MouseEvent(type, { bubbles: !/enter|leave/.test(type), cancelable: true, view: window }));
  const leave = (t) => {
    if (t && t.how === 'hover') {
      t.el.classList.remove('isvg-demo');
      fire(t.el, 'mouseout');
      fire(t.el, 'mouseleave');
    }
  };
  const enter = (t) => {
    if (t.how === 'hover') {
      t.el.classList.add('isvg-demo');
      fire(t.el, 'mouseover');
      fire(t.el, 'mouseenter');
    } else {
      fire(t.el, 'mousedown');
      fire(t.el, 'mouseup');
      fire(t.el, 'click');
    }
  };

  let i = 0;
  let current = null;
  // One full turn in about four seconds, whatever the number of frames.
  const stepMs = spin ? Math.min(120, Math.max(40, Math.round(4000 / tour.length))) : STEP_MS;
  const timer = setInterval(() => {
    leave(current);
    current = tour[i++ % tour.length];
    enter(current);
  }, stepMs);
  const stop = (e) => {
    if (!e.isTrusted) return; // our own synthetic events must not stop the tour
    clearInterval(timer);
    leave(current);
    current = null;
    for (const type of ['pointermove', 'pointerdown', 'keydown', 'wheel']) removeEventListener(type, stop, true);
    say('stopped');
  };
  for (const type of ['pointermove', 'pointerdown', 'keydown', 'wheel']) addEventListener(type, stop, true);
  say('playing');
}
