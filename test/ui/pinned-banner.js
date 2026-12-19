const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// The chat pins one message. The banner under the header has to say which, take
// the reader to it, let the reader unpin it from there, and the message menu has
// to offer the same pin state the banner is showing.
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
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/pin') pins.push(JSON.parse(req.postData()));
    });
    await page.goto(process.argv[2] || 'http://127.0.0.1:8917/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');

    const bar = await page.$eval('#pinned-bar', (el) => ({
      hidden: el.hidden,
      id: el.dataset.id,
      label: el.querySelector('.pinned-label').textContent,
      preview: el.querySelector('.pinned-preview').textContent,
    }));
    assert.equal(bar.hidden, false, 'the pinned banner is hidden in a chat with a pinned message');
    assert.equal(bar.id, '404');
    assert.equal(bar.label, 'Pinned');
    assert.ok(bar.preview.length > 10, `the banner previewed nothing useful: ${JSON.stringify(bar.preview)}`);

    // Jumping scrolls the pinned message into the reader's view rather than
    // only claiming to.
    const before = await page.$eval('#messages', (el) => el.scrollTop);
    await page.click('#pinned-jump');
    await page.waitForFunction(() => {
      const row = document.querySelector('#messages .msg[data-id="404"]');
      if (!row) return false;
      const box = document.querySelector('#messages').getBoundingClientRect();
      const rect = row.getBoundingClientRect();
      return rect.bottom > box.top && rect.top < box.bottom;
    }, { timeout: 8000 });
    const after = await page.$eval('#messages', (el) => el.scrollTop);
    assert.notEqual(after, before, 'the jump left the history where it was');

    // The menu offers Unpin on the pinned message and Pin on another one, so the
    // label follows the state the banner shows.
    // The menu opens from the row itself, which is how a keyboard reaches it on
    // a message with no hover strip: Shift+F10 is the documented path and it
    // works for text and media alike.
    const menuAction = async (msgID) => {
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
    assert.ok((await menuAction(404)).includes('unpin'), 'the pinned message does not offer Unpin');
    assert.ok((await menuAction(401)).includes('pin'), 'an unpinned message does not offer Pin');

    // Unpinning from the banner asks the core, and the banner goes away.
    await page.click('#pinned-unpin');
    await page.waitForFunction(() => document.querySelector('#pinned-bar').hidden === true, { timeout: 5000 });
    assert.deepEqual(pins.at(-1), { peer: 'user:1', id: 404, pin: false });

    console.log('The pinned banner shows the chat pin, jumps to it, and unpins through the core.');
  } finally {
    await browser.close();
  }
})();
