const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Hiding a message keeps it on this device and nowhere else. The row stays in
// the cache and every page of it carries the mark, so the choice survives a
// reload; Telegram is never asked, which is what makes it different from a
// delete. This drives the menu a person uses, then the way back from the chat's
// own header menu.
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
    const posts = [];
    page.on('request', (r) => { if (r.method() === 'POST') posts.push(new URL(r.url()).pathname); });
    await page.goto(process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForFunction(() => state.status?.state === 'ready');

    const target = 402;
    // The row, the render and the menu open happen in one evaluate: the menu
    // closes the moment its row stops being connected, so a render between the
    // two leaves a window where the item never appears.
    const openMenu = (action) => page.evaluate((action) => {
      const message = state.messages.find((m) => m.msg_id === 402);
      if (!message) return { opened: false, reason: 'no message' };
      renderMessages();
      const row = document.querySelector('.msg[data-id="402"]');
      if (!row || !row.isConnected) return { opened: false, reason: 'no row' };
      showMessageMenu(row, null, null);
      const item = document.querySelector(`#message-menu [data-message-menu-action="${action}"]`);
      return { opened: !!item, actions: messageMenuActions(row, message) };
    }, action);

    // 1. The menu offers hiding on an ordinary message, and the action list has
    //    no second way to the same thing.
    const offered = await openMenu('hide');
    assert.ok(offered.actions.includes('hide'), `the menu offers hiding: ${JSON.stringify(offered.actions)}`);
    assert.ok(!offered.actions.includes('unhide'), 'an unhidden message does not offer unhide');
    assert.ok(offered.opened, 'the hide item is in the menu that opened');
    await page.click('#message-menu [data-message-menu-action="hide"]');
    await page.waitForFunction(() => state.hiddenCount === 1, { timeout: 5000 });

    // 2. Nothing went to Telegram: the only request was this device's own hide.
    assert.ok(posts.includes('/api/message/hide'), `the hide was asked for: ${JSON.stringify(posts)}`);
    assert.ok(!posts.includes('/api/delete'), `hiding never deletes: ${JSON.stringify(posts)}`);

    // 3. The row is gone from the list, and the message is still the device's:
    //    a page read again carries the flag rather than losing the message.
    const afterHide = await page.evaluate(() => ({
      drawn: !!document.querySelector('.msg[data-id="402"]'),
      count: state.hiddenCount,
    }));
    assert.equal(afterHide.drawn, false, `the hidden row is not drawn: ${JSON.stringify(afterHide)}`);

    await page.evaluate(() => reloadCurrentHistory());
    await page.waitForFunction(() => state.hiddenCount === 1 && !state.loadingOlder, { timeout: 10000 });
    const reloaded = await page.evaluate(() => ({
      drawn: !!document.querySelector('.msg[data-id="402"]'),
      inState: state.messages.some((m) => m.msg_id === 402),
      count: state.hiddenCount,
    }));
    assert.equal(reloaded.drawn, false, `a reload keeps it out of sight: ${JSON.stringify(reloaded)}`);
    assert.equal(reloaded.inState, false, `the page is applied without it: ${JSON.stringify(reloaded)}`);

    // 4. The chat's own header menu is the way back, and it says how many.
    const menuLabel = await page.evaluate(() => {
      const model = chatHeaderMenuModel();
      return model?.actions.includes('hidden') || false;
    });
    assert.equal(menuLabel, true, 'the header menu offers the hidden messages back');
    await page.evaluate(() => { showChatHeaderMenu(document.querySelector('#btn-chat-actions'), null); });
    const label = await page.evaluate(() =>
      document.querySelector('#chat-header-menu [data-chat-header-action="hidden"]')?.textContent || '');
    assert.match(label, /\(1\)/, `the item carries the count: ${label}`);
    await page.click('#chat-header-menu [data-chat-header-action="hidden"]');
    await page.waitForFunction(() => state.messages.some((m) => m.msg_id === 402), { timeout: 10000 });
    const shown = await page.evaluate(() => {
      const message = state.messages.find((m) => m.msg_id === 402);
      renderMessages();
      return {
        drawn: !!document.querySelector('.msg[data-id="402"]'),
        hidden: message?.hidden === true,
        showHidden: showHidden('user:1'),
        actions: messageMenuActions(document.querySelector('.msg[data-id="402"]'), message),
      };
    });
    assert.equal(shown.drawn, true, `showing the hidden ones draws it again: ${JSON.stringify(shown)}`);
    assert.equal(shown.hidden, true, 'the message still carries the mark, so it can be put back');
    assert.ok(shown.actions.includes('unhide'), `a shown message offers the way back: ${JSON.stringify(shown.actions)}`);

    // 5. Putting it back is the same call the other way, and the count follows.
    await page.evaluate(() => {
      const message = state.messages.find((m) => m.msg_id === 402);
      return hideMessage(message, false);
    });
    await page.waitForFunction(() => state.hiddenCount === 0, { timeout: 5000 });
    const back = await page.evaluate(() => ({
      drawn: !!document.querySelector('.msg[data-id="402"]'),
      hidden: state.messages.find((m) => m.msg_id === 402)?.hidden === true,
    }));
    assert.equal(back.drawn, true, `an unhidden message stays on screen: ${JSON.stringify(back)}`);
    assert.equal(back.hidden, false, `the mark is gone: ${JSON.stringify(back)}`);

    // 6. The view belongs to one account's view of one chat. Two accounts can
    //    hold the same peer key, and showing the hidden ones in one must not
    //    show them in the other.
    const accountScoped = await page.evaluate(() => {
      const self = state.status.self;
      state.showHidden = { [hiddenScope('user:1')]: true };
      const mine = showHidden('user:1');
      state.status.self = { ...self, id: Number(self.id) + 1 };
      const theirs = showHidden('user:1');
      const differs = hiddenScope('user:1') !== `${self.id}|user:1`;
      state.status.self = self;
      return { mine, theirs, differs };
    });
    assert.ok(accountScoped.differs, 'the view flag carries the account');
    assert.equal(accountScoped.mine, true, `this account is showing them: ${JSON.stringify(accountScoped)}`);
    assert.equal(accountScoped.theirs, false, `another account is not: ${JSON.stringify(accountScoped)}`);

    // 7. A deliberate jump asks for one message by name, so that message shows
    //    even though this device hides it - and it says so, rather than looking
    //    like any other row. The rest of the hidden ones stay out.
    const jump = await page.evaluate(() => {
      const peer = state.peers['user:1'];
      const page = (extra) => ({
        messages: [
          { peer_key: 'user:1', msg_id: 401, sender_key: 'user:1', ts: 1765000600, out: false,
            text: 'an ordinary line', media_kind: '', media_json: '', reply_to: 0, edit_ts: 0 },
          { peer_key: 'user:1', msg_id: 402, sender_key: 'user:1', ts: 1765000601, out: false,
            text: 'the hidden one', media_kind: '', media_json: '', reply_to: 0, edit_ts: 0, hidden: true },
        ], peers: {}, hidden_count: 1, ...extra,
      });
      state.active = peer.key;
      state.showHidden = {};
      state.messages = [];
      state.searchTarget = 402;
      applyHistory(peer.key, page({}), []);
      renderMessages();
      const aimed = document.querySelector('.msg[data-id="402"]');
      const aimedResult = {
        drawn: !!aimed,
        marked: aimed?.classList.contains('hidden-here') || false,
        label: aimed?.querySelector('.hidden-here-label')?.textContent || '',
        neighbour: !!document.querySelector('.msg[data-id="401"]'),
      };
      // The same page with nothing aimed at: the hidden message stays out.
      state.messages = [];
      state.searchTarget = 0;
      applyHistory(peer.key, page({}), []);
      renderMessages();
      return { aimedResult, plain: !!document.querySelector('.msg[data-id="402"]') };
    });
    assert.equal(jump.aimedResult.drawn, true, `a jump to a hidden message shows it: ${JSON.stringify(jump)}`);
    assert.equal(jump.aimedResult.marked, true, `and the row says it is hidden: ${JSON.stringify(jump)}`);
    assert.ok(jump.aimedResult.label.trim().length > 0, `with a label a person can read: ${JSON.stringify(jump)}`);
    assert.equal(jump.plain, false, `the same message with nothing aimed at it stays out: ${JSON.stringify(jump)}`);

    assert.deepEqual(errors, []);
    console.log('Hide a message: the menu hides it here, nothing is deleted, a reload keeps it out of sight, the header menu shows the count and the way back');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
