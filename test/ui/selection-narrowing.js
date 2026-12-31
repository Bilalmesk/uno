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

    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    console.log('Selection narrowing: one drag takes a whole message to a partial text selection.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
