const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: { width: 1440, height: 900 },
  });
  try {
    const page = await browser.newPage();
    await page.goto(process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');
    assert.equal(await page.$('.msg[data-id="222"]'), null);
    await page.evaluate(() => {
      window.searchRequests = [];
      const prior = window.fetch;
      window.fetch = (url, init) => {
        const target = new URL(url, location.href);
        const q = target.searchParams;
        if (target.pathname === '/api/search') {
          window.searchRequests.push({ peer: q.get('peer'), query: q.get('q') });
          return Promise.resolve(Response.json({ hits: [{ peer_key: 'user:1', msg_id: 222, text: 'Old cached match' }] }));
        }
        if (target.pathname === '/api/messages' && q.has('around')) {
          window.searchRequests.push({ window: q.get('around'), peer: q.get('peer') });
          const messages = [221, 222, 223].map((id) => ({
            peer_key: 'user:1', sender_key: 'user:1', msg_id: id, text: 'Cached fixture ' + id, ts: 1700000000,
          }));
          return Promise.resolve(Response.json({ messages, peers: {}, read_outbox: 200 }));
        }
        if (target.pathname === '/api/read') window.searchRequests.push({ read: JSON.parse(init.body).peer });
        return prior(url, init);
      };
    });
    await page.click('#btn-chat-search');
    await page.type('#palette-input', 'old');
    await page.waitForSelector('.hit[data-message="222"]');
    await page.click('.hit[data-message="222"]');
    await page.waitForSelector('.msg[data-id="222"].linked');
    assert.equal(await page.$eval('#search-context', (el) => el.hidden), false);
    assert.deepEqual(await page.evaluate(() => window.searchRequests), [
      { peer: 'user:1', query: 'old' }, { window: '222', peer: 'user:1' },
    ]);
    assert.deepEqual(await page.$$eval('.msg', (els) => els.map((el) => Number(el.dataset.id))), [221, 222, 223]);
    await page.focus('#search-latest');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.msg[data-id="401"]');
    assert.equal(await page.$eval('#search-context', (el) => el.hidden), true);
    const latestFocus = await page.evaluate(() => document.activeElement.id);
    await page.keyboard.down('Control');
    await page.keyboard.press('k');
    await page.keyboard.up('Control');
    await page.waitForFunction(() => window.searchRequests.some((r) => r.peer === null && r.query === 'old'));
    for (const [lang, width] of [['en', 1024], ['ar', 360]]) {
      const keyboard = await browser.newPage();
      await keyboard.setViewport({ width, height: 650 });
      await keyboard.evaluateOnNewDocument(lang => localStorage.setItem('uno-lang', lang), lang);
      await keyboard.goto(process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1', { waitUntil: 'networkidle2' });
      await keyboard.waitForSelector('.msg[data-id="402"]');
      const focused = () => keyboard.evaluate(() => document.activeElement.id);
      await keyboard.evaluate(() => startEdit(402));
      await keyboard.type('#composer', ' Keep this unsent edit.');
      const edit = await keyboard.$eval('#composer', el => el.value);
      await keyboard.keyboard.down('Control');
      await keyboard.keyboard.press('f');
      await keyboard.keyboard.up('Control');
      assert.equal(await focused(), 'palette-input');
      await keyboard.keyboard.press('Escape');
      assert.equal(await keyboard.$eval('#overlay', el => el.hidden), true);
      assert.equal(await keyboard.$eval('#edit-bar', el => el.hidden), false, 'Escape closes only search, not the underlying edit');
      assert.equal(await keyboard.$eval('#composer', el => el.value), edit);
      assert.equal(await focused(), 'composer', 'Escape returns to the keyboard shortcut initiator');
      await keyboard.keyboard.press('Escape');
      assert.equal(await keyboard.$eval('#edit-bar', el => el.hidden), true, 'a second Escape can still cancel the edit');

      await keyboard.focus('#btn-chat-search');
      await keyboard.keyboard.press('Enter');
      await keyboard.keyboard.press('Escape');
      assert.equal(await focused(), 'btn-chat-search', 'the in-chat button regains focus');
      assert.equal(await keyboard.$eval('#overlay', el => el.hidden), true);

      if (lang === 'ar') await keyboard.click('[data-nav="chats"]');
      await keyboard.focus('#search');
      assert.equal(await focused(), 'palette-input');
      await keyboard.keyboard.press('Escape');
      assert.equal(await focused(), 'search', 'the global search field regains focus without reopening');
      assert.equal(await keyboard.$eval('#overlay', el => el.hidden), true);
      await keyboard.keyboard.press('Enter');
      assert.equal(await focused(), 'palette-input', 'Enter reopens search from the already-focused sidebar field');
      await keyboard.keyboard.press('Escape');
      await keyboard.keyboard.type('old');
      assert.equal(await focused(), 'palette-input');
      assert.equal(await keyboard.$eval('#palette-input', el => el.value), 'old', 'typing after Escape starts the next query without losing the first letter');
      assert.equal(await keyboard.$eval('#search', el => el.value), '');
      // A change under the palette leaves nothing to return to. The keyboard
      // must land on the history, not inside the overlay that just closed.
      await keyboard.focus('#search');
      await keyboard.waitForFunction(() => !document.querySelector('#overlay').hidden);
      await keyboard.evaluate(() => { accountView.changing = true; });
      await keyboard.keyboard.press('Escape');
      assert.equal(await keyboard.$eval('#overlay', el => el.hidden), true);
      const stranded = await keyboard.evaluate(() => {
        const active = document.activeElement, overlay = document.querySelector('#overlay');
        return {
          id: active.id,
          insideHiddenOverlay: overlay.hidden && overlay.contains(active),
          historyVisible: document.querySelector('#messages').getClientRects().length > 0,
        };
      });
      assert.equal(stranded.insideHiddenOverlay, false,
        'a blocked return never strands the keyboard inside the overlay that closed');
      if (stranded.historyVisible) {
        assert.equal(stranded.id, 'messages', 'a blocked return keeps the keyboard on the history');
      }
      await keyboard.evaluate(() => { accountView.changing = false; });
      await keyboard.close();
    }
    assert.equal(latestFocus, 'messages', 'Back to latest lands keyboard focus on the current history');
    console.log('Scoped search jumps to the exact cached hit. Escape preserves edits and Back to latest restores history focus.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
