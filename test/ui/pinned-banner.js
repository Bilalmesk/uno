const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// The chat pins an old message that the first page does not contain. The banner
// under the header has to say something useful before the message is loaded,
// take the reader to it by paging back, show its text once it is there, let the
// reader unpin it, and the menu has to offer the pin state the banner shows.
//
// Nothing here writes the banner optimistically: unpinning changes it only when
// the core publishes the pin update, which the fixture delivers on the event
// stream exactly as the real core does.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    defaultViewport: { width: 1440, height: 900 },
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    const pins = [];
    const messagePages = [];
    // Requests still out, so a menu is never opened while the window is moving.
    let inFlight = 0;
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.pathname === '/api/pin') pins.push(JSON.parse(req.postData()));
      if (url.pathname === '/api/messages' && url.searchParams.get('before')) messagePages.push(url.searchParams.get('before'));
    });
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/messages') inFlight += 1;
    });
    page.on('requestfinished', (req) => {
      if (new URL(req.url()).pathname === '/api/messages') inFlight -= 1;
    });
    page.on('requestfailed', (req) => {
      if (new URL(req.url()).pathname === '/api/messages') inFlight -= 1;
    });
    await page.goto(process.argv[2] || 'http://127.0.0.1:8948/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');

    const bar = await page.$eval('#pinned-bar', (el) => ({
      hidden: el.hidden,
      id: el.dataset.id,
      label: el.querySelector('.pinned-label').textContent,
      preview: el.querySelector('.pinned-preview').textContent,
    }));
    assert.equal(bar.hidden, false, 'the pinned banner is hidden in a chat with a pinned message');
    assert.equal(bar.id, '305');
    assert.equal(bar.label, 'Pinned');
    // The pinned message is older than the loaded page, so the banner can only
    // say what it is until the jump loads it. That is the honest first state.
    assert.equal(bar.preview, 'Go to message', `the banner claimed a preview it cannot have yet: ${JSON.stringify(bar.preview)}`);
    assert.equal(await page.$('#messages .msg[data-id="305"]'), null, 'the pinned message was already loaded, so this case does not prove paging');
    await page.evaluate(async () => {
      const original = api;
      try {
        api = async path => path.startsWith('/api/pins?') ?
          { ids: [305], total: 1, complete: true, previews: {305: 'An older <pin>'} } : original(path);
        invalidatePins();
        await askForPins();
      } finally { api = original; }
    });
    assert.equal(await page.$eval('#pinned-preview', el => el.textContent), 'An older <pin>');
    assert.equal(await page.$('#pinned-preview pin'), null);
    // A deletion can arrive before or after a slow pin list, including when
    // the message itself has never been in the loaded window.
    const afterDelete = await page.evaluate(async () => {
      const original = api;
      const read = () => document.querySelector('#pinned-preview').textContent;
      try {
        handleEvent('delete', {peer_key: 'user:1', ids: [305]});
        const first = read();
        api = async (path, options) => {
          if (!path.startsWith('/api/pins?')) return original(path, options);
          handleEvent('delete', {peer_key: 'user:1', ids: [305]});
          return {ids: [305], total: 1, complete: true, previews: {305: 'Stale text'}};
        };
        invalidatePins();
        await askForPins();
        return [first, read()];
      } finally { api = original; }
    });
    assert.deepEqual(afterDelete, ['Go to message', 'Go to message']);
    // Reopen with the original fixture before testing a real history jump.
    await page.reload({waitUntil: 'networkidle2'});
    await page.waitForSelector('.msg');

    // The jump pages back until the message is in view.
    await page.click('#pinned-jump');
    await page.waitForFunction(() => {
      const row = document.querySelector('#messages .msg[data-id="305"]');
      if (!row) return false;
      const box = document.querySelector('#messages').getBoundingClientRect();
      const rect = row.getBoundingClientRect();
      return rect.bottom > box.top && rect.top < box.bottom;
    }, { timeout: 15000 });
    assert.ok(messagePages.length > 0, 'the jump did not page back for a message outside the window');
    const preview = await page.$eval('#pinned-preview', (el) => el.textContent);
    assert.equal(preview, 'history line 305', `the banner did not pick up the loaded message: ${JSON.stringify(preview)}`);

    // The menu offers Unpin on the pinned message and Pin on another one, so the
    // label follows the state the banner shows.
    // The list re-renders while the jump's paging finishes, and a re-render
    // replaces the row nodes and drops whatever had focus. A menu opened in the
    // middle of that belongs to whichever row was focused before, which reads
    // as a menu that ignored the request. So the harness waits for the window
    // to stop moving - no /api/messages request in flight for a moment - and
    // opens the menu by keyboard on the row it has just focused.
    const settle = async () => {
      let quiet = 0;
      for (let i = 0; i < 100 && quiet < 3; i++) {
        quiet = inFlight === 0 ? quiet + 1 : 0;
        await new Promise((r) => setTimeout(r, 100));
      }
    };
    const menuActions = async (msgID) => {
      await settle();
      const held = await page.evaluate((id) => {
        const row = document.querySelector(`#messages .msg[data-id="${id}"]`);
        if (!row) return false;
        row.tabIndex = -1;
        row.focus({ preventScroll: true });
        return document.activeElement === row;
      }, msgID);
      assert.ok(held, `the row ${msgID} is not in the window, so its menu cannot be opened`);
      await page.keyboard.down('Shift');
      await page.keyboard.press('F10');
      await page.keyboard.up('Shift');
      const opened = await page.waitForFunction(() => document.querySelector('#message-menu')?.hidden === false, { timeout: 5000 })
        .then(() => true).catch(() => false);
      // What the page thought it was acting on, not only what the menu drew: a
      // menu built before the pin state landed and a menu built for another row
      // fail the same assertion and need different fixes.
      const seen = await page.evaluate(() => ({
        opened: document.querySelector('#message-menu')?.hidden === false,
        pinned: Number(state.dialogs.find((row) => row.peer.key === state.active)?.dialog?.pinned_message) || 0,
        actions: Array.from(document.querySelectorAll('#message-menu [role="menuitem"]')).map((el) => el.dataset.messageMenuAction),
      }));
      await page.keyboard.press('Escape');
      return { ...seen, opened };
    };
    const pinnedMenu = await menuActions(305);
    assert.ok(pinnedMenu.actions.includes('unpin'),
      `the pinned message does not offer Unpin: ${JSON.stringify(pinnedMenu)}`);
    // Which messages are on screen after the jump depends on how far the paging
    // had to walk, so the unpinned row is taken from the window itself rather
    // than named in advance: a hard-coded id is either loaded or not, and when
    // it is not, focus() lands nowhere and the menu opens for the row that was
    // focused before it.
    const otherID = await page.evaluate((pinned) => {
      const rows = Array.from(document.querySelectorAll('#messages .msg[data-id]'));
      const other = rows.reverse().find((row) => row.dataset.id !== pinned);
      return other ? other.dataset.id : '';
    }, '305');
    assert.ok(otherID, 'the window after the jump has no message other than the pinned one');
    const otherMenu = await menuActions(otherID);
    assert.ok(otherMenu.actions.includes('pin'),
      `an unpinned message does not offer Pin: ${JSON.stringify({ ...otherMenu, row: otherID })}`);

    // Unpinning from the banner asks the core, and the banner goes away when the
    // core publishes the update - not when the request is accepted.
    await page.click('#pinned-unpin');
    // The banner goes away when the core publishes the unpin, never on the
    // request alone. Wait for that state and, when it does not come, say which
    // of the two halves is missing: the request that was never sent, or the
    // publish that never reached the page. A bare timeout hides both.
    const gone = await page.waitForFunction(() => document.querySelector('#pinned-bar').hidden === true, { timeout: 15000 })
      .then(() => true).catch(() => false);
    if (!gone) {
      const after = await page.evaluate(() => ({
        barHidden: document.querySelector('#pinned-bar').hidden,
        barID: document.querySelector('#pinned-bar').dataset.id,
        pinned: Number(state.dialogs.find((row) => row.peer.key === state.active)?.dialog?.pinned_message) || 0,
        peer: state.active,
        ready: state.status?.state || '',
      }));
      const sent = JSON.stringify(pins.at(-1) || null);
      assert.fail(after.pinned === 0
        ? `the core published the unpin and the banner still shows it: request ${sent}, page ${JSON.stringify(after)}`
        : `the unpin request ${sent} never came back as a publish: page ${JSON.stringify(after)}`);
    }
    assert.deepEqual(pins.at(-1), { peer: 'user:1', id: 305, pin: false });

    // Switch chats while both cache and live history are still pending.
    // No previous preview or action can remain bound to the new chat.
    const switching = await page.evaluate(() => {
      handleEvent('dialog_meta', {peer_key: 'user:1', pinned_message: 305});
      const bar = document.querySelector('#pinned-bar');
      const shown = !bar.hidden;
      const original = window.fetch;
      window.fetch = (url, options) => new URL(url, location.href).pathname === '/api/messages'
        ? new Promise(() => {}) : original(url, options);
      void openPeer('user:2');
      document.querySelector('#pinned-unpin').click();
      return {shown, peer: state.active, hidden: bar.hidden, preview: document.querySelector('#pinned-preview').textContent};
    });
    assert.deepEqual(switching, {shown: true, peer: 'user:2', hidden: true, preview: ''});
    assert.equal(pins.length, 1, 'the previous pin was sent to a different chat');

    console.log('The pinned banner pages to the pin, follows Telegram\'s own update, and unpins through the core.');
  } finally {
    await browser.close();
  }
})();
