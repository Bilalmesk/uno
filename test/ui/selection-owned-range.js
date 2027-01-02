const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A retired press clears the range it painted and nothing else. The range a
// newer, unrelated selection makes inside the same bubble is a different range
// with different boundaries, so it survives.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new', args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1100, height: 800 });
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.goto(process.argv[2] || 'http://127.0.0.1:8907/#peer=user:1', { waitUntil: 'networkidle2' });
    const row = '.msg[data-id="405"]';
    await page.waitForSelector(row + ' .body', { visible: true });
    await page.waitForFunction(() => state.status?.state === 'ready');

    await (await page.$(row + ' .body')).click({ button: 'right' });
    await page.waitForSelector('#message-menu [data-message-menu-action="select"]', { visible: true });
    await page.click('#message-menu [data-message-menu-action="select"]');
    await page.waitForFunction(() => state.selectMode === true);

    const box = await (await page.$(row + ' .body')).boundingBox();
    const y = box.y + box.height / 2;
    // One move only: the press's own record is what a one-move drag produces,
    // not what a longer drag leaves behind.
    await page.mouse.move(box.x + 6, y);
    await page.mouse.down();
    await page.mouse.move(box.x + 70, y, { steps: 1 });
    const painted = await page.evaluate(() => window.getSelection().toString());
    assert.ok(painted.length > 0, 'the press painted a range to retire');

    // A newer, independent selection in the same bubble, made while the stale
    // press is still open.
    const newer = await page.evaluate(() => {
      const text = document.querySelector('.msg[data-id="405"] .body');
      const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      const last = nodes[nodes.length - 1];
      const range = document.createRange();
      range.setStart(last, Math.max(0, last.length - 6));
      range.setEnd(last, last.length);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString();
    });
    assert.ok(newer.length > 0, 'the newer selection exists');
    assert.notEqual(newer, painted, 'and it is a different range from the painted one');

    // Retire the stale press without committing: this is the path that used to
    // clear whatever happened to be selected in the bubble.
    // Retiring the press also puts the bubble back to inert, and an inert subtree
    // cannot hold a selection at all - that collapse is the mode's, not the
    // press's clear. So the press's own clear is counted directly: it is the only
    // caller of removeAllRanges on this path.
    const after = await page.evaluate(async () => {
      const selection = window.getSelection();
      let clears = 0;
      const real = selection.removeAllRanges.bind(selection);
      selection.removeAllRanges = () => { clears += 1; real(); };
      window.dispatchEvent(new Event('blur'));
      await new Promise((r) => requestAnimationFrame(r));
      selection.removeAllRanges = real;
      const bubble = document.querySelector('.msg[data-id="405"] .bubble');
      return { clears, inert: bubble.inert, text: window.getSelection()?.toString() || '' };
    });
    await page.mouse.up();

    assert.equal(after.clears, 0, 'the retired press clears no range that is not its own');
    assert.equal(after.inert, true, 'the bubble goes back to inert with the mode, which is what collapses the selection');
    // A move that changes nothing produces no selection change at all, so the
    // press's arm must not survive it and wait for someone else's selection to
    // spend it. The unrelated selection made afterwards is not this press's and
    // cancelling the press must leave it alone.
    // A same-URL goto is a same-document navigation and leaves the page's state
    // where it was, so the first case's selection mode would still be on.
    await page.goto('about:blank');
    await page.goto(process.argv[2] || 'http://127.0.0.1:8907/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForSelector(row + ' .body', { visible: true });
    await page.waitForFunction(() => state.status?.state === 'ready');
    await (await page.$(row + ' .body')).click({ button: 'right' });
    await page.waitForSelector('#message-menu [data-message-menu-action="select"]', { visible: true });
    await page.click('#message-menu [data-message-menu-action="select"]');
    await page.waitForFunction(() => state.selectMode === true);
    await page.evaluate(() => {
      window.__clears = 0;
      // The harness's own call that replaces the selection must not count as the
      // app clearing one: only the app's calls are what this case measures.
      window.__scriptSelecting = false;
      const selection = window.getSelection();
      const real = selection.removeAllRanges.bind(selection);
      selection.removeAllRanges = () => {
        if (!window.__scriptSelecting) window.__clears += 1;
        real();
      };
      window.__pressId = null;
      window.addEventListener('pointerdown', (e) => { if (window.__pressId === null) window.__pressId = e.pointerId; }, true);
    });
    const box2 = await (await page.$(row + ' .body')).boundingBox();
    const y2 = box2.y + box2.height / 2;
    await page.mouse.move(box2.x + 6, y2);
    await page.mouse.down();
    // A drag, so the press owns a range; then a move to the same point, which
    // the browser answers with no selection change at all (measured: a move to
    // the same coordinates after a drag emits nothing). That is the move whose
    // arm must not survive to be spent by the selection made below.
    await page.mouse.move(box2.x + 70, y2, { steps: 1 });
    await new Promise((r) => setTimeout(r, 120));
    await page.mouse.move(box2.x + 70, y2);
    await new Promise((r) => setTimeout(r, 120));
    const unrelated2 = await page.evaluate(() => {
      const body = document.querySelector('.msg[data-id="405"] .body');
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      const last = nodes[nodes.length - 1];
      const range = document.createRange();
      range.setStart(last, Math.max(0, last.length - 5));
      range.setEnd(last, last.length);
      const selection = window.getSelection();
      window.__scriptSelecting = true;
      selection.removeAllRanges();
      selection.addRange(range);
      window.__scriptSelecting = false;
      return selection.toString();
    });
    const afterNoChange = await page.evaluate(async () => {
      window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: window.__pressId, isPrimary: true, bubbles: true }));
      await new Promise((r) => requestAnimationFrame(r));
      return { clears: window.__clears, text: window.getSelection()?.toString() || '' };
    });
    await page.mouse.up();
    assert.ok(unrelated2.length > 0, 'the unrelated selection was made');
    assert.equal(afterNoChange.clears, 0,
      'a press whose move changed nothing clears no range at all: ' + JSON.stringify(afterNoChange));
    // A selection one character in from the one this press painted is a
    // different range. It must survive the press's retirement and cannot be the
    // range the press narrows to.
    await page.goto('about:blank');
    await page.goto(process.argv[2] || 'http://127.0.0.1:8907/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForSelector(row + ' .body', { visible: true });
    await page.waitForFunction(() => state.status?.state === 'ready');
    await (await page.$(row + ' .body')).click({ button: 'right' });
    await page.waitForSelector('#message-menu [data-message-menu-action="select"]', { visible: true });
    await page.click('#message-menu [data-message-menu-action="select"]');
    await page.waitForFunction(() => state.selectMode === true);
    await page.evaluate(() => {
      window.__clears = 0;
      window.__scriptSelecting = false;
      const selection = window.getSelection();
      const real = selection.removeAllRanges.bind(selection);
      selection.removeAllRanges = () => { if (!window.__scriptSelecting) window.__clears += 1; real(); };
      window.__pressId = null;
      window.addEventListener('pointerdown', (e) => { if (window.__pressId === null) window.__pressId = e.pointerId; }, true);
    });
    const box3 = await (await page.$(row + ' .body')).boundingBox();
    const y3 = box3.y + box3.height / 2;
    await page.mouse.move(box3.x + 6, y3);
    await page.mouse.down();
    await page.mouse.move(box3.x + 70, y3, { steps: 1 });
    await new Promise((r) => setTimeout(r, 120));
    const nearBoundary = await page.evaluate(() => {
      // One character in at both ends of the range the press painted.
      const selection = window.getSelection();
      const painted = selection.getRangeAt(0);
      const range = document.createRange();
      range.setStart(painted.startContainer, painted.startOffset + 1);
      range.setEnd(painted.endContainer, Math.max(painted.startOffset + 1, painted.endOffset - 1));
      window.__scriptSelecting = true;
      selection.removeAllRanges();
      selection.addRange(range);
      window.__scriptSelecting = false;
      return selection.toString();
    });
    const afterNear = await page.evaluate(async () => {
      window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: window.__pressId, isPrimary: true, bubbles: true }));
      await new Promise((r) => requestAnimationFrame(r));
      return { clears: window.__clears };
    });
    assert.ok(nearBoundary.length > 0, 'the near-boundary selection was made');
    assert.equal(afterNear.clears, 0,
      'a range one character in is not the press\'s range: ' + JSON.stringify(afterNear));

    // The same range, met by the real release rather than a cancel: it is still
    // not this press's range, so the release neither narrows to it nor clears it.
    await page.mouse.up();
    const afterNearRelease = await page.evaluate(() => ({
      clears: window.__clears, text: window.getSelection()?.toString() || '',
      selectMode: state.selectMode,
    }));
    assert.equal(afterNearRelease.clears, 0,
      'a real release does not clear a range this press did not paint: ' + JSON.stringify(afterNearRelease));
    // What happens to that range afterwards is the mode's business: ending the
    // whole-message selection puts the bubble back to inert, and an inert subtree
    // cannot hold a selection. The press's own hand in it is the zero clears.
    assert.equal(afterNearRelease.selectMode, true,
      'and the whole-message selection stays on, because the release did not narrow to anything this press made');

    // The same near-boundary range on a fresh press with no cancel before it.
    // This is the case finish(true) actually has to answer: the real release is
    // the first thing that ends the press, so nothing has retired it first, and
    // a range this press did not paint must be neither narrowed to nor cleared.
    await page.goto('about:blank');
    await page.goto(process.argv[2] || 'http://127.0.0.1:8907/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForSelector(row + ' .body', { visible: true });
    await page.waitForFunction(() => state.status?.state === 'ready');
    await (await page.$(row + ' .body')).click({ button: 'right' });
    await page.waitForSelector('#message-menu [data-message-menu-action="select"]', { visible: true });
    await page.click('#message-menu [data-message-menu-action="select"]');
    await page.waitForFunction(() => state.selectMode === true);
    await page.evaluate(() => {
      window.__clears = 0;
      window.__scriptSelecting = false;
      const selection = window.getSelection();
      const real = selection.removeAllRanges.bind(selection);
      selection.removeAllRanges = () => { if (!window.__scriptSelecting) window.__clears += 1; real(); };
      window.__pressId = null;
      window.addEventListener('pointerdown', (e) => { if (window.__pressId === null) window.__pressId = e.pointerId; }, true);
    });
    const box5 = await (await page.$(row + ' .body')).boundingBox();
    const y5 = box5.y + box5.height / 2;
    await page.mouse.move(box5.x + 6, y5);
    await page.mouse.down();
    await page.mouse.move(box5.x + 70, y5, { steps: 1 });
    await new Promise((r) => setTimeout(r, 120));
    const painted5 = await page.evaluate(() => window.getSelection()?.toString() || '');
    const near5 = await page.evaluate(() => {
      const selection = window.getSelection();
      const painted = selection.getRangeAt(0);
      const range = document.createRange();
      range.setStart(painted.startContainer, painted.startOffset + 1);
      range.setEnd(painted.endContainer, Math.max(painted.startOffset + 1, painted.endOffset - 1));
      window.__scriptSelecting = true;
      selection.removeAllRanges();
      selection.addRange(range);
      window.__scriptSelecting = false;
      return selection.toString();
    });
    assert.ok(painted5.length > near5.length,
      'the press painted more than the one-character-in range it was given: ' + JSON.stringify({ painted5, near5 }));
    // What the browser is holding before the release, so the comparison after it
    // is about this range rather than about "not the painted text".
    const beforeRelease = await page.evaluate(() => {
      const selection = window.getSelection();
      const range = selection.rangeCount ? selection.getRangeAt(0) : null;
      return {
        text: selection.toString(),
        start: range ? range.startOffset : null,
        end: range ? range.endOffset : null,
        ranges: selection.rangeCount,
      };
    });
    // The person's own release, with no cancel before it in this press.
    await page.mouse.up();
    const afterFreshRelease = await page.evaluate(() => {
      const selection = window.getSelection();
      const range = selection.rangeCount ? selection.getRangeAt(0) : null;
      return {
        clears: window.__clears,
        text: selection.toString(),
        start: range ? range.startOffset : null,
        end: range ? range.endOffset : null,
        ranges: selection.rangeCount,
        selectMode: state.selectMode,
      };
    });
    assert.equal(afterFreshRelease.clears, 0,
      'a real release clears nothing when the range is not this press\'s: ' + JSON.stringify(afterFreshRelease));
    // The same range, endpoint for endpoint: not narrowed to the painted one, not
    // widened, and not dropped. The endpoints and the range count are the
    // evidence. The text is not: ending the whole-message selection makes the
    // bubble inert, and a range inside an inert subtree still reads as the same
    // offsets while toString() returns nothing. That is the mode ending, not the
    // release moving the range.
    assert.deepEqual(
      { start: afterFreshRelease.start, end: afterFreshRelease.end, ranges: afterFreshRelease.ranges },
      { start: beforeRelease.start, end: beforeRelease.end, ranges: beforeRelease.ranges },
      'the release neither narrows nor widens nor drops the range it did not paint: ' +
        JSON.stringify({ beforeRelease, afterFreshRelease }));
    assert.ok(afterFreshRelease.text === beforeRelease.text || afterFreshRelease.text === '',
      'the range still reads the same text, or reads nothing because the bubble went inert: ' +
        JSON.stringify({ beforeRelease, afterFreshRelease }));
    assert.notEqual(afterFreshRelease.text, painted5,
      'and the range is still not the one the press painted: ' + JSON.stringify(afterFreshRelease));
    assert.equal(afterFreshRelease.selectMode, true,
      'and the whole-message selection stays on, because the release narrowed to nothing this press made');

    // A synthesised release carrying the right pointer id is not the person
    // letting go: it must not commit, clear or end the gesture.
    await page.goto('about:blank');
    await page.goto(process.argv[2] || 'http://127.0.0.1:8907/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForSelector(row + ' .body', { visible: true });
    await page.waitForFunction(() => state.status?.state === 'ready');
    await (await page.$(row + ' .body')).click({ button: 'right' });
    await page.waitForSelector('#message-menu [data-message-menu-action="select"]', { visible: true });
    await page.click('#message-menu [data-message-menu-action="select"]');
    await page.waitForFunction(() => state.selectMode === true);
    await page.evaluate(() => {
      window.__clears = 0;
      const selection = window.getSelection();
      const real = selection.removeAllRanges.bind(selection);
      selection.removeAllRanges = () => { window.__clears += 1; real(); };
      window.__pressId = null;
      window.addEventListener('pointerdown', (e) => { if (window.__pressId === null) window.__pressId = e.pointerId; }, true);
    });
    const box4 = await (await page.$(row + ' .body')).boundingBox();
    const y4 = box4.y + box4.height / 2;
    await page.mouse.move(box4.x + 6, y4);
    await page.mouse.down();
    await page.mouse.move(box4.x + 70, y4, { steps: 1 });
    await new Promise((r) => setTimeout(r, 120));
    const forged = await page.evaluate(async () => {
      window.dispatchEvent(new PointerEvent('pointerup', {
        pointerId: window.__pressId, isPrimary: true, bubbles: true,
      }));
      await new Promise((r) => requestAnimationFrame(r));
      return { selectMode: state.selectMode, clears: window.__clears, text: window.getSelection()?.toString() || '' };
    });
    assert.equal(forged.selectMode, true, 'a synthesised release does not end the gesture');
    assert.equal(forged.clears, 0, 'and clears nothing');
    assert.ok(forged.text.length > 0, 'and the press keeps its range');
    // The person's own release then narrows, once, to the range the press
    // admitted - not to whatever the synthesised one left behind.
    await page.mouse.up();
    const afterRealRelease = await page.evaluate(() => ({
      clears: window.__clears, text: window.getSelection()?.toString() || '',
      selectMode: state.selectMode,
    }));
    assert.equal(afterRealRelease.selectMode, false, 'the real release ends the whole-message mode');
    assert.equal(afterRealRelease.clears, 0, 'and clears nothing on its way out');
    assert.ok(afterRealRelease.text.length > 0, 'and the narrowing it commits keeps the range');
    assert.equal(afterRealRelease.text, forged.text,
      'to the same range the press admitted, not a different one');
    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    console.log('Selection owned range: a retired press clears only the range it painted.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
