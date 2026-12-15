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
  const add = (el, how) => {
    if (!el || el === doc.documentElement || el.closest('a')) return; // never follow links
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

  // 3. CSS :hover. A script can't set :hover, so each :hover rule is copied as a .isvg-demo
  //    rule, and the tour sets that class on the element the selector hovers.
  const copies = [];
  const walk = (list, owner) => {
    for (const rule of list) {
      if (rule.cssRules && !rule.selectorText) walk(rule.cssRules, rule); // @media and friends
      if (!rule.selectorText || !rule.selectorText.includes(':hover')) continue;
      copies.push([owner, rule.cssText.replace(/:hover\b/g, '.isvg-demo')]);
      for (const sel of rule.selectorText.split(',')) {
        if (!sel.includes(':hover')) continue;
        const base = sel.split(':hover')[0].trim();
        try { for (const el of doc.querySelectorAll(base || '*:not(*)')) add(el, 'hover'); } catch { /* exotic selector */ }
      }
    }
  };
  for (const sheet of doc.styleSheets) {
    try { walk(sheet.cssRules, sheet); } catch { /* unreadable sheet */ }
  }
  for (const [owner, text] of copies) {
    try { owner.insertRule(text, owner.cssRules.length); } catch { /* rule the parser rejects */ }
  }

  // Large maps have hundreds of hover regions: tour an even spread of them.
  let tour = targets;
  if (tour.length > MAX_TARGETS) {
    const stride = tour.length / MAX_TARGETS;
    tour = Array.from({ length: MAX_TARGETS }, (_, i) => targets[Math.floor(i * stride)]);
  }
  const say = (state) => {
    try { parent.postMessage({ isvgDemo: state, targets: tour.length }, '*'); } catch { /* no parent */ }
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
  const timer = setInterval(() => {
    leave(current);
    current = tour[i++ % tour.length];
    enter(current);
  }, STEP_MS);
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
