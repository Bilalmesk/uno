// A repaint under a live text selection drops the selection mid-gesture, so
// the list waits for the selection to end. That wait is the whole subject here:
// what it must not swallow, and how it ends.
//
// The harness makes a real selection in the page - a real Range over a real
// message body, which is what selectionLiveInMessages reads - and then asks the
// list to repaint. A row carries a marker attribute across a repaint only if it
// was never replaced, so "did it repaint" is read off the DOM rather than off a
// flag the code sets about itself.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const url = process.argv[2] || 'http://127.0.0.1:8907/#peer=user:1';

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'], defaultViewport: { width: 1100, height: 800 },
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForFunction(() => state.status?.state === 'ready');
    await page.waitForSelector('#messages .msg[data-id="405"] .body');

    await page.evaluate(() => {
      window.__paint = {
        select(id, chars) {
          const body = document.querySelector(`#messages .msg[data-id="${id}"] .body`);
          if (!body) throw new Error('no body for ' + id);
          const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
          const node = walk.nextNode() || body;
          const range = document.createRange();
          range.setStart(node, 0);
          range.setEnd(node, Math.min(chars || 5, (node.textContent || '').length || 1));
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
          return selection.toString();
        },
        collapse() { window.getSelection().removeAllRanges(); },
        mark() { for (const el of document.querySelectorAll('#messages .msg')) el.dataset.paintMark = '1'; },
        marks() { return document.querySelectorAll('#messages .msg[data-paint-mark]').length; },
        rows() { return [...document.querySelectorAll('#messages .msg')].map((el) => el.dataset.id); },
        pending() { return messagesPaintPending; },
        live() { return selectionLiveInMessages(); },
        // A benign refresh: a message arrives while the reader is selecting.
        arrive(id) {
          const last = state.messages[state.messages.length - 1];
          state.messages.push({ ...last, msg_id: id, text: 'arrived while the reader was selecting', edit_ts: 0 });
          renderMessages();
        },
        wait(ms) { return new Promise((r) => setTimeout(r, ms)); },
        // An edit to a row that is on screen: the newest state, in the list the
        // reader is looking at, with no window arithmetic to get wrong.
        edit(id, text) {
          const row = state.messages.find((m) => m.msg_id === id);
          if (!row) throw new Error('no message ' + id);
          row.text = text;
          row.edit_ts = (row.edit_ts || 0) + 1;
          renderMessages();
        },
        text(id) {
          const body = document.querySelector(`#messages .msg[data-id="${id}"] .body`);
          return body ? body.textContent.trim() : '';
        },
      };
    });

    // 1. A benign refresh waits, and the selection is still there and still the
    //    same text. This is the fault the deferral exists for.
    const benign = await page.evaluate(async () => {
      const selected = __paint.select(405, 6);
      __paint.mark();
      __paint.arrive(9101);
      const held = { pending: __paint.pending(), marks: __paint.marks(), live: __paint.live(),
        selection: window.getSelection().toString() };
      __paint.collapse();
      await __paint.wait(60);
      return { selected, held, after: { pending: __paint.pending(), marks: __paint.marks(), rows: __paint.rows() } };
    });
    assert.ok(benign.selected.length >= 4, `the selection is real: ${JSON.stringify(benign)}`);
    assert.equal(benign.held.pending, true, `a refresh under a live selection waits: ${JSON.stringify(benign.held)}`);
    assert.ok(benign.held.marks > 0, 'nothing was rebuilt under the selection');
    assert.equal(benign.held.selection, benign.selected, 'the selection kept its text');
    assert.equal(benign.after.pending, false, 'the collapse releases the wait');
    assert.equal(benign.after.marks, 0, 'the release paints the newest state');
    assert.ok(benign.after.rows.includes('9101'), 'the message that arrived while selecting is on screen');
    assert.equal(benign.after.rows.filter((id) => id === '9101').length, 1, 'it is drawn once, not twice');

    // 2. A confirmed delete paints at once, selection or not: waiting would
    //    leave removed content on screen and copyable.
    await page.evaluate(() => {
      const realFetch = window.fetch;
      __paint.deletes = [];
      __paint.restore = () => { window.fetch = realFetch; };
      window.fetch = (target, init) => {
        if (!String(target).includes('/api/delete')) return realFetch(target, init);
        __paint.deletes.push(JSON.parse(init.body));
        return new Promise(resolve => { __paint.release = () => resolve(Response.json({ ok: true })); });
      };
      __paint.deleting = deleteMessage(406, true);
    });
    await page.waitForSelector('#action-confirm[open]');
    assert.equal(await page.evaluate(() => __paint.deletes.length), 0);
    await page.keyboard.press('Escape');
    await page.evaluate(() => __paint.deleting);
    assert.equal(await page.evaluate(() => __paint.deletes.length), 0, 'cancel sends no delete');
    await page.evaluate(() => { __paint.deleting = deleteMessage(406, true); });
    await page.click('#action-confirm[open] #action-confirm-approve');
    await page.waitForFunction(() => !!__paint.release);
    const deleted = await page.evaluate(async () => {
      // Make the selection after the trusted click so it is still live when
      // the server confirms deletion, even if the click cleared a selection.
      const selected = __paint.select(406, 5);
      __paint.mark();
      __paint.release();
      await __paint.deleting;
      __paint.restore();
      return { selected, rows: __paint.rows(), pending: __paint.pending(), marks: __paint.marks(),
        inState: state.messages.some((m) => m.msg_id === 406), deletes: __paint.deletes };
    });
    assert.deepEqual(deleted.deletes, [{ peer: 'user:1', ids: [406], revoke: true }]);
    assert.ok(deleted.selected.length > 0, 'the delete case starts from a live selection');
    assert.equal(deleted.inState, false, 'the deleted message left the list');
    assert.ok(!deleted.rows.includes('406'), `the deleted row is gone from the screen: ${JSON.stringify(deleted.rows)}`);
    assert.equal(deleted.pending, false, 'a delete does not wait for the selection');
    assert.equal(deleted.marks, 0, 'a delete rebuilds the list');

    // 3. A hide paints at once for the same reason.
    const hidden = await page.evaluate(async () => {
      const message = state.messages.find((m) => m.msg_id === 407);
      const selected = __paint.select(407, 5);
      __paint.mark();
      await hideMessage(message, true);
      return { selected, rows: __paint.rows(), pending: __paint.pending(), marks: __paint.marks(),
        inState: state.messages.some((m) => m.msg_id === 407) };
    });
    assert.ok(hidden.selected.length > 0, 'the hide case starts from a live selection');
    assert.equal(hidden.inState, false, 'the hidden message left the list');
    assert.ok(!hidden.rows.includes('407'), `the hidden row is gone from the screen: ${JSON.stringify(hidden.rows)}`);
    assert.equal(hidden.pending, false, 'a hide does not wait for the selection');
    assert.equal(hidden.marks, 0, 'a hide rebuilds the list');

    // 4. An explicit jump paints at once: the reader asked to be moved.
    const jumped = await page.evaluate(async () => {
      __paint.select(401, 6);
      __paint.mark();
      landOnMessage(408);
      const out = { pending: __paint.pending(), marks: __paint.marks(), rows: __paint.rows() };
      await __paint.wait(500);
      return out;
    });
    assert.equal(jumped.pending, false, 'a jump does not wait for the selection');
    assert.equal(jumped.marks, 0, 'a jump rebuilds the list');
    assert.ok(jumped.rows.includes('408'), 'the jump landed on the message it named');

    // 5. The window losing focus ends the wait even when the browser keeps the
    //    selection alive. Without this a selection that outlives focus would
    //    hold the list for ever.
    const blurred = await page.evaluate(async () => {
      __paint.select(405, 6);
      __paint.mark();
      __paint.edit(405, 'edited while the reader was selecting (blur)');
      const before = { pending: __paint.pending(), marks: __paint.marks(), text: __paint.text(405) };
      window.dispatchEvent(new Event('blur'));
      await __paint.wait(900);
      return { before, after: { pending: __paint.pending(), marks: __paint.marks(), text: __paint.text(405),
        live: __paint.live() } };
    });
    assert.equal(blurred.before.pending, true, 'the refresh was waiting before the blur');
    assert.ok(blurred.before.marks > 0, 'nothing was rebuilt before the blur');
    assert.equal(blurred.after.pending, false, 'a blur ends the wait');
    assert.equal(blurred.after.marks, 0, 'a blur paints the newest state');
    assert.match(blurred.after.text, /\(blur\)/, `the newest state is on screen after the blur: ${JSON.stringify(blurred.after)}`);

    // 6. A press outside the conversation ends it the same way.
    const pressed = await page.evaluate(async () => {
      __paint.select(405, 6);
      __paint.mark();
      __paint.edit(405, 'edited while the reader was selecting (press)');
      const before = { pending: __paint.pending(), marks: __paint.marks() };
      document.getElementById('composer').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      await __paint.wait(900);
      return { before, after: { pending: __paint.pending(), marks: __paint.marks(), text: __paint.text(405) } };
    });
    assert.equal(pressed.before.pending, true, 'the refresh was waiting before the press');
    assert.equal(pressed.after.pending, false, 'a press outside ends the wait');
    assert.match(pressed.after.text, /\(press\)/, `the newest state is on screen after the press: ${JSON.stringify(pressed.after)}`);

    // 7. The held paint belongs to one account, chat and load. A repaint for
    //    another one is not the list the selection was made in, so it goes
    //    through - a selection must never keep another chat's rows on screen.
    const moved = await page.evaluate(async () => {
      __paint.select(405, 6);
      __paint.mark();
      __paint.arrive(9104);
      const before = { pending: __paint.pending(), marks: __paint.marks() };
      state.chatLoad += 1;
      renderMessages();
      return { before, after: { pending: __paint.pending(), marks: __paint.marks() } };
    });
    assert.equal(moved.before.pending, true, 'the refresh was waiting before the load moved');
    assert.equal(moved.after.marks, 0, 'a different load of the chat paints through the selection');
    assert.equal(moved.after.pending, false, 'the moved load leaves nothing waiting');

    // 7b. The same question with nothing waiting: a selection made in one list
    //     and a repaint for another must not be held, even though no paint is
    //     pending when the repaint arrives. This is the first-deferral hole -
    //     the held-owner check alone would hold here and leave the old rows up.
    const transition = await page.evaluate(async () => {
      // Put the list back in a settled state first, so nothing is waiting.
      __paint.collapse();
      await __paint.wait(50);
      renderMessages();
      const selected = __paint.select(405, 6);
      __paint.mark();
      const before = { pending: __paint.pending(), marks: __paint.marks(), live: __paint.live() };
      state.chatLoad += 1;
      renderMessages();
      return { selected, before, after: { pending: __paint.pending(), marks: __paint.marks(), rows: __paint.rows() } };
    });
    assert.ok(transition.selected.length > 0, 'the transition case starts from a live selection');
    assert.equal(transition.before.pending, false, 'nothing was waiting when the repaint arrived');
    assert.ok(transition.before.marks > 0, 'nothing was rebuilt before the repaint');
    assert.equal(transition.after.marks, 0, 'a repaint for another list is not held even with nothing pending');
    assert.equal(transition.after.pending, false, 'and it leaves nothing waiting behind it');

    // 8. And the wait has an end even when nothing happens at all: the deadline
    //    is 30s, long enough that it never fires while a reader is still holding
    //    the text in a chat where messages keep arriving.
    const bounded = await page.evaluate(async () => {
      __paint.select(405, 6);
      __paint.mark();
      __paint.edit(405, 'edited while the reader was selecting (bound)');
      const before = { pending: __paint.pending(), marks: __paint.marks() };
      await __paint.wait(31500);
      return { before, after: { pending: __paint.pending(), marks: __paint.marks(), text: __paint.text(405) } };
    });
    assert.equal(bounded.before.pending, true, 'the refresh was waiting');
    assert.equal(bounded.after.pending, false, 'the hold ends on its own');
    assert.equal(bounded.after.marks, 0, 'the hold paints the newest state when it runs out');
    assert.match(bounded.after.text, /\(bound\)/, `the newest state is on screen after the hold: ${JSON.stringify(bounded.after)}`);

    assert.deepEqual(errors, [], `the page ran without errors: ${JSON.stringify(errors)}`);
    assert.equal(await page.evaluate(() => MESSAGES_PAINT_HOLD_MAX_MS), 30000, 'the deadline is 30s');
    console.log('selection paint: a live selection holds a benign refresh, and a delete, a hide, a jump, a blur, a press outside, another load and the 30s deadline all end it');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
