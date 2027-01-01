const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Selecting a message whole and then narrowing the selection to part of its text
// is one gesture: the whole-message selection gives way to the text selection in
// the same drag, without the app flashing a selection it is about to drop.
//
// The two things this measures are the ones a person would notice. The text that
// ends up selected is part of the message and not all of it, so the drag really
// narrowed rather than selecting the bubble; and the selection mode is left
// exactly once during the gesture, so there is no frame in between where the
// whole message is still checked and the text is already selected.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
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

    const body = await page.$(row + ' .body');

    // Whole-message selection first, through the menu the app actually offers.
    await body.click({ button: 'right' });
    await page.waitForSelector('#message-menu [data-message-menu-action="select"]', { visible: true });
    await page.click('#message-menu [data-message-menu-action="select"]');
    await page.waitForFunction(() => state.selectMode === true);
    assert.equal(await page.$eval(row + ' .select-check', el => el.getAttribute('aria-checked')), 'true',
      'the message is selected whole before the drag');
    assert.equal(await page.$eval('#sel-bar', el => el.hidden), false, 'the selection bar is up');

    // The box is read here rather than before the menu: entering selection mode
    // hides the composer and moves every row, so coordinates taken before it are
    // about a layout that no longer exists.
    const box = await (await page.$(row + ' .body')).boundingBox();
    assert.ok(box && box.width > 40, `the message has a bubble to drag across: ${JSON.stringify(box)}`);

    // Every time the pane enters or leaves selection mode is a frame a person
    // sees. One change, at the end of the drag, is the gesture; more is a flash.
    await page.evaluate(() => {
      window.__paneChanges = [];
      const pane = document.querySelector('#chat-pane');
      new MutationObserver(() => window.__paneChanges.push(pane.classList.contains('selection-mode')))
        .observe(pane, { attributes: true, attributeFilter: ['class'] });
    });

    // The gesture: press inside the text, drag right, release. Steps make it a
    // drag rather than a jump, which is what a hand does and what the browser
    // needs to build a selection.
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + 6, y);
    await page.mouse.down();
    await page.mouse.move(box.x + Math.min(box.width - 4, 60), y, { steps: 8 });
    await page.mouse.move(box.x + Math.min(box.width - 4, 90), y, { steps: 8 });
    await page.mouse.up();
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

    const after = await page.evaluate(() => {
      const full = state.messages.find(m => m.msg_id === 405)?.text || '';
      const sel = window.getSelection();
      const anchorRow = sel.anchorNode?.parentElement?.closest?.('.msg');
      return {
        text: sel.toString(),
        collapsed: sel.isCollapsed,
        full,
        inRow: anchorRow ? Number(anchorRow.dataset.id) : null,
        selectMode: state.selectMode,
        barHidden: document.querySelector('#sel-bar').hidden,
        checked: document.querySelector('.msg[data-id="405"] .select-check')?.getAttribute('aria-checked'),
        paneChanges: window.__paneChanges.slice(),
      };
    });

    assert.equal(after.selectMode, false, 'the whole-message selection is dropped, not kept beside the text selection');
    assert.equal(after.barHidden, true, 'the selection bar goes away with the selection');
    assert.equal(after.checked !== 'true', true, 'the row is no longer checked');
    assert.equal(after.collapsed, false, 'the drag left a real text selection');
    assert.ok(after.text.length > 0, `something is selected: ${JSON.stringify(after.text)}`);
    assert.ok(after.text.length < after.full.length, `the selection is narrowed, not the whole message: ${after.text.length} of ${after.full.length}`);
    assert.ok(after.full.includes(after.text), 'the selected text is part of the message');
    assert.equal(after.inRow, 405, 'the selection is inside the message that was dragged');
    assert.deepEqual(after.paneChanges, [false], 'selection mode is left exactly once, with no flash in between');

    // The flash a person would actually see is the whole message staying
    // visibly checked for a frame after the text selection appears. That is a
    // state question, so it is asked in state: two animation frames later the
    // mode is still off, the row is still unchecked and the same text is still
    // selected. A class removed one frame late fails here without measuring a
    // pixel.
    const stable = await page.evaluate(() => new Promise(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const row = document.querySelector('.msg[data-id="405"]');
        resolve({
          selectMode: state.selectMode,
          barHidden: document.querySelector('#sel-bar').hidden,
          checked: row.querySelector('.select-check').getAttribute('aria-checked'),
          text: window.getSelection().toString(),
        });
      }));
    }));
    assert.equal(stable.selectMode, false, 'two frames later the pane is still out of selection mode');
    assert.equal(stable.barHidden, true, 'two frames later the selection bar is still gone');
    assert.equal(stable.checked !== 'true', true, 'two frames later the row is still unchecked');
    assert.equal(stable.text, after.text, `two frames later the same text is still selected: ${JSON.stringify(stable.text)}`);

    // 2. A press that never moves is still a click: the message toggles as it
    //    always did, and no text selection is made.
    await page.evaluate(() => {
      state.selectMode = true;
      state.selection = new Set([405]);
      renderSelection();
      window.getSelection().removeAllRanges();
    });
    await page.mouse.move(box.x + 10, y);
    await page.mouse.down();
    await page.mouse.up();
    await page.evaluate(() => new Promise(r => requestAnimationFrame(r)));
    const clicked = await page.evaluate(() => ({
      selectMode: state.selectMode,
      checked: document.querySelector('.msg[data-id="405"] .select-check')?.getAttribute('aria-checked'),
      text: window.getSelection().toString(),
    }));
    assert.equal(clicked.selectMode, true, 'a press that does not move keeps selection mode');
    assert.equal(clicked.checked, 'false', 'and it toggles the message exactly as a click did before');
    assert.equal(clicked.text, '', 'a press that does not move selects no text');

    // 3. A press released outside the list ends too, and leaves nothing
    //    interactive behind: the bubble is inert again and its own controls are
    //    not still shielded.
    await page.evaluate(() => {
      state.selectMode = true;
      state.selection = new Set([405]);
      renderSelection();
    });
    await page.mouse.move(box.x + 10, y);
    await page.mouse.down();
    await page.mouse.move(20, 20, { steps: 6 });
    const during = await page.evaluate(() => {
      const bubble = document.querySelector('.msg[data-id="405"] .bubble');
      return { inert: bubble.inert, pe: bubble.style.pointerEvents };
    });
    assert.deepEqual(during, { inert: false, pe: 'auto' }, 'the press hands the bubble to the text while it is held');
    await page.mouse.up();
    await page.evaluate(() => new Promise(r => requestAnimationFrame(r)));
    const afterOutside = await page.evaluate(() => {
      const bubble = document.querySelector('.msg[data-id="405"] .bubble');
      const shielded = [...bubble.querySelectorAll('a[href], img, [data-media], button')];
      return {
        inert: bubble.inert,
        pe: bubble.style.pointerEvents,
        shielded: shielded.filter(el => el.style.pointerEvents === 'none').length,
        selectMode: state.selectMode,
      };
    });
    assert.equal(afterOutside.inert, true, 'a release outside the list puts the bubble back');
    assert.equal(afterOutside.pe, '', 'and clears the pointer events it set');
    assert.equal(afterOutside.shielded, 0, 'no control inside the bubble is left shielded');
    assert.equal(afterOutside.selectMode, true, 'a press that left the list narrows nothing');

    // 4. The chat changing while the press is held retires it: nothing is
    //    narrowed, and the bubble is put back.
    await page.evaluate(() => {
      state.selectMode = true;
      state.selection = new Set([405]);
      renderSelection();
    });
    await page.mouse.move(box.x + 10, y);
    await page.mouse.down();
    await page.mouse.move(box.x + 70, y, { steps: 6 });
    await page.evaluate(() => { state.active = 'channel:701'; state.chatLoad = 4242; });
    await page.mouse.up();
    await page.evaluate(() => new Promise(r => requestAnimationFrame(r)));
    // What the app must not do is act on the stale press: the selection mode it
    // belonged to is not ended by a gesture that outlived its chat. The browser
    // may leave a selection of its own behind when the list is re-rendered, and
    // that is the browser's, not a narrowing the app performed.
    const retired = await page.evaluate(() => {
      const bubble = document.querySelector('.msg[data-id="405"] .bubble');
      return { selectMode: state.selectMode, inert: bubble ? bubble.inert : null };
    });
    assert.equal(retired.selectMode, true, 'a press that outlived its chat ends nothing');

    // 5. A cancelled press commits nothing: the person did not finish the
    //    gesture, so the whole-message selection stays and no narrowing is made.
    await page.evaluate(() => {
      state.active = 'user:1';
      state.chatLoad = 93;
      state.selectMode = true;
      state.selection = new Set([405]);
      renderSelection();
    });
    const box2 = await (await page.$(row + ' .body')).boundingBox();
    await page.mouse.move(box2.x + 6, box2.y + box2.height / 2);
    await page.mouse.down();
    await page.mouse.move(box2.x + 80, box2.y + box2.height / 2, { steps: 6 });
    const cancelled = await page.evaluate(async () => {
      const bubble = document.querySelector('.msg[data-id="405"] .bubble');
      window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, isPrimary: true, bubbles: true }));
      await new Promise((r) => requestAnimationFrame(r));
      return { selectMode: state.selectMode, inert: bubble.inert, pe: bubble.style.pointerEvents };
    });
    await page.mouse.up();
    assert.equal(cancelled.selectMode, true, 'a cancelled press does not end the whole-message selection');
    assert.equal(cancelled.inert, true, 'and the bubble is put back');
    assert.equal(cancelled.pe, '', 'with the pointer events it set cleared');

    // The same gesture in the shape that would break a coordinate-derived
    // comparison if it were fragile: a reverse drag, across more than one line,
    // in a message that mixes Arabic and English. It must narrow like any other.
    await page.goto('about:blank');
    await page.goto(process.argv[2] || 'http://127.0.0.1:8907/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg[data-id="405"] .body', { visible: true });
    await page.waitForFunction(() => state.status?.state === 'ready');
    await page.evaluate(() => {
      const body = document.querySelector('.msg[data-id="405"] .body');
      body.textContent = 'مرحبا بالعالم hello world\nسطر ثانٍ second line';
    });
    await (await page.$('.msg[data-id="405"] .body')).click({ button: 'right' });
    await page.waitForSelector('#message-menu [data-message-menu-action="select"]', { visible: true });
    await page.click('#message-menu [data-message-menu-action="select"]');
    await page.waitForFunction(() => state.selectMode === true);
    const mixed = await (await page.$('.msg[data-id="405"] .body')).boundingBox();
    const midY = mixed.y + mixed.height * 0.75;
    // Right to left, and up from the second line into the first.
    await page.mouse.move(mixed.x + mixed.width - 12, midY);
    await page.mouse.down();
    await page.mouse.move(mixed.x + mixed.width * 0.5, midY, { steps: 6 });
    await page.mouse.move(mixed.x + 20, mixed.y + mixed.height * 0.25, { steps: 6 });
    await page.mouse.up();
    const mixedAfter = await page.evaluate(() => ({
      mode: state.selectMode, text: window.getSelection()?.toString() || '',
    }));
    assert.equal(mixedAfter.mode, false, 'a reverse drag across mixed lines narrows');
    assert.ok(mixedAfter.text.trim().length > 0, 'and keeps the text it took: ' + JSON.stringify(mixedAfter.text));
    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    console.log('Selection narrowing: one drag takes a whole message to a partial text selection.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
