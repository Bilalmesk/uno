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
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.pathname === '/api/pin') pins.push(JSON.parse(req.postData()));
      if (url.pathname === '/api/messages' && url.searchParams.get('before')) messagePages.push(url.searchParams.get('before'));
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
    assert.equal(bar.preview, 'Pinned message', `the banner claimed a preview it cannot have yet: ${JSON.stringify(bar.preview)}`);
    assert.equal(await page.$('#messages .msg[data-id="305"]'), null, 'the pinned message was already loaded, so this case does not prove paging');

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
    const menuActions = async (msgID) => {
      await page.evaluate((id) => {
        const row = document.querySelector(`#messages .msg[data-id="${id}"]`);
        row.tabIndex = -1;
        row.focus({ preventScroll: true });
      }, msgID);
      await page.keyboard.down('Shift');
      await page.keyboard.press('F10');
      await page.keyboard.up('Shift');
      await page.waitForFunction(() => document.querySelector('#message-menu')?.hidden === false, { timeout: 5000 });
      const actions = await page.$$eval('#message-menu [role="menuitem"]', (els) => els.map((el) => el.dataset.messageMenuAction));
      await page.keyboard.press('Escape');
      return actions;
    };
    assert.ok((await menuActions(305)).includes('unpin'), 'the pinned message does not offer Unpin');
    assert.ok((await menuActions(420)).includes('pin'), 'an unpinned message does not offer Pin');

    // Unpinning from the banner asks the core, and the banner goes away when the
    // core publishes the update - not when the request is accepted.
    await page.click('#pinned-unpin');
    await page.waitForFunction(() => document.querySelector('#pinned-bar').hidden === true, { timeout: 10000 });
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
