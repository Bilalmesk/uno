// Measuring overflow in either direction.
//
// scrollWidth only measures a box's positive side. Content that leaves the box
// past its start edge - the left in a left-to-right box, the right in a
// right-to-left one - does not grow it, so a clipped Arabic word measures as
// fitting. A check built on scrollWidth/clientWidth therefore passes a box that
// is visibly cut off, and in right-to-left the cut is on the side a reader starts
// from.
//
// To be exact about what it does see: a long word in a nowrap box that runs past
// the END edge does grow scrollWidth - 291 against a clientWidth of 120 in this
// directory's own test - so this is not "scrollWidth is blind in Arabic". It is
// blind to the start edge, which is the side that moves when the direction does.
//
// This measures the union of the rects inside an element against the element's
// own box, on both axes, which is the same question in either direction.
//
// Usage from a harness:
//   const { overflow } = require('./overflow');
//   const m = await overflow(page, '#settings');
//   assert.equal(m.overflow, false, `#settings overflows: ${JSON.stringify(m)}`);

// Runs in the page. Kept as a plain function so page.$eval can serialize it.
function measure(el, tolerance) {
  const box = el.getBoundingClientRect();
  const rects = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.nodeValue || !node.nodeValue.trim()) continue;
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) {
      if (rect.width || rect.height) rects.push(rect);
    }
  }
  // Replaced elements have no text rect, and they clip just as visibly.
  for (const child of el.querySelectorAll('img, svg, input, textarea, button')) {
    const rect = child.getBoundingClientRect();
    if (rect.width || rect.height) rects.push(rect);
  }
  if (!rects.length) {
    return { overflow: false, horizontal: false, vertical: false, rects: 0, left: 0, right: 0, top: 0, bottom: 0 };
  }
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const rect of rects) {
    left = Math.min(left, rect.left);
    right = Math.max(right, rect.right);
    top = Math.min(top, rect.top);
    bottom = Math.max(bottom, rect.bottom);
  }
  // How far the content sticks out on each side, in pixels. Positive means it
  // left the box on that side, whichever side that is in this direction.
  const out = {
    left: Math.round(box.left - left),
    right: Math.round(right - box.right),
    top: Math.round(box.top - top),
    bottom: Math.round(bottom - box.bottom),
  };
  // Horizontal and vertical are reported apart because a panel that scrolls is
  // meant to overflow downwards: its content is taller than its box and that is
  // the design, while content sticking out sideways is a clipped word. Callers
  // that mean "does it clip" ask for horizontal; callers that mean "does it fit
  // on the screen at all" ask for both.
  const horizontal = out.left > tolerance || out.right > tolerance;
  const vertical = out.top > tolerance || out.bottom > tolerance;
  return {
    overflow: horizontal || vertical,
    horizontal,
    vertical,
    rects: rects.length,
    ...out,
  };
}

async function overflow(page, selector, tolerance = 1) {
  return page.$eval(selector, measure, tolerance);
}

module.exports = { overflow, measure };
