const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// The browser's accelerators are off in the shell, so the window answers its
// own keys or it answers nothing. These are the four a desktop client is
// expected to have: search with no chat open, Saved Messages, the archive, and
// walking the chat list from the keyboard.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new', args: ['--no-sandbox'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1100, height: 760 });
    await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
    await page.waitForSelector('#messages .msg', { visible: true, timeout: 15000 });
    const press = async (key, modifiers = []) => {
      for (const m of modifiers) await page.keyboard.down(m);
      await page.keyboard.press(key);
      for (const m of modifiers.slice().reverse()) await page.keyboard.up(m);
      await new Promise((resolve) => setTimeout(resolve, 350));
    };

    // Ctrl+F with no chat open searches everything, not just a chat.
    await page.evaluate(() => { resetConversation(); renderDialogs(); });
    await press('f', ['Control']);
    assert.deepEqual(await page.evaluate(() => ({ open: !document.querySelector('#overlay').hidden, peer: state.searchPeer })),
      { open: true, peer: null }, 'Ctrl+F opens search with no chat open');
    await page.keyboard.press('Escape');
    await new Promise((resolve) => setTimeout(resolve, 250));

    // Ctrl+9 is the archive.
    await press('9', ['Control']);
    assert.equal(await page.evaluate(() => state.folder), 'archive', 'Ctrl+9 opens the archive');

    // Alt+Down and Alt+Up walk the chat list, opening each chat as they go.
    await page.evaluate(() => { state.folder = 'all'; renderDialogs(); });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await press('ArrowDown', ['Alt']);
    const first = await page.evaluate(() => state.active);
    assert.ok(first, 'Alt+Down opens the first chat in the list');
    await press('ArrowDown', ['Alt']);
    const second = await page.evaluate(() => state.active);
    assert.ok(second && second !== first, 'Alt+Down moves to the next chat');
    await press('ArrowUp', ['Alt']);
    assert.equal(await page.evaluate(() => state.active), first, 'Alt+Up walks back');

    // Ctrl+0 is Saved Messages.
    await press('0', ['Control']);
    assert.equal(await page.evaluate(() => state.active), await page.evaluate(() => savedMessagesKey()),
      'Ctrl+0 opens Saved Messages');

    // Ctrl+W closes the open chat and leaves the list.
    await press('w', ['Control']);
    assert.equal(await page.evaluate(() => state.active), null, 'Ctrl+W closes the chat');

    // A chat closed a moment after typing keeps what was typed. The draft save
    // runs on a 250 ms timer, and closing cancels it, so the close has to write
    // first: this presses Ctrl+W inside that window and then reopens the chat.
    const draftChat = await page.evaluate(() => {
      const key = state.dialogs.map((row) => row.peer.key).find((peer) => peer !== savedMessagesKey());
      return key;
    });
    await page.evaluate((key) => openPeer(key), draftChat);
    await page.waitForFunction(() => Boolean(state.active));
    await page.click('#composer');
    await page.type('#composer', 'half a thought');
    await press('w', ['Control']);
    assert.equal(await page.evaluate(() => state.active), null, 'the chat closed before the draft timer ran');
    await page.evaluate((key) => openPeer(key), draftChat);
    await page.waitForFunction(() => Boolean(state.active));
    await page.waitForFunction(() => document.querySelector('#composer').value === 'half a thought', {timeout: 3000}).catch(() => {});
    assert.equal(await page.$eval('#composer', (el) => el.value), 'half a thought',
      'a draft typed inside the save window survives the chat being closed');

    // The keys the browser used to take are not the app's: nothing happens.
    for (const [key, modifiers, what] of [['p', ['Control'], 'print'], ['r', ['Control'], 'reload'], ['ArrowLeft', ['Alt'], 'back']]) {
      const before = await page.evaluate(() => ({ active: state.active, folder: state.folder }));
      await press(key, modifiers);
      assert.deepEqual(await page.evaluate(() => ({ active: state.active, folder: state.folder })), before,
        `Ctrl+${what} is the browser's and the app does not answer it`);
    }
    console.log('PASS desktop shortcuts: search with no chat, the archive, Saved Messages, walking the list, closing a chat, and the browser keys left dead.');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error('FAIL desktop shortcuts:', err && err.message ? err.message : err);
  process.exit(1);
});
