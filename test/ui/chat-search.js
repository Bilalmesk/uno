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

      if (lang === 'ar') await keyboard.$eval('#folders .chip.active', el => el.click());
      await keyboard.focus('#search');
      assert.equal(await focused(), 'search', 'focusing the sidebar field does not open search');
      assert.equal(await keyboard.$eval('#overlay', el => el.hidden), true);
      await keyboard.keyboard.press('Enter');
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
      await keyboard.keyboard.press('Enter');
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
    const pending = await browser.newPage();
    await pending.goto(process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1', { waitUntil: 'networkidle2' });
    await pending.waitForSelector('.msg[data-id="402"]');
    await pending.evaluate(() => {
      const searches = window.pendingCachedSearches = [];
      const jumps = window.cachedSearchJumps = [];
      const previous = window.fetch;
      window.fetch = (url, init) => {
        const target = new URL(url, location.href);
        if (target.pathname === '/api/search') {
          return new Promise(resolve => searches.push({
            query: target.searchParams.get('q'), peer: target.searchParams.get('peer'), resolve,
          }));
        }
        if (target.pathname === '/api/messages' && target.searchParams.has('around')) {
          jumps.push({
            peer: target.searchParams.get('peer'), around: target.searchParams.get('around'),
          });
        }
        return previous(url, init);
      };
    });
    const release = (index, peer_key, msg_id) => pending.evaluate((index, peer_key, msg_id) => {
      window.pendingCachedSearches[index].resolve(Response.json({ hits: [{ peer_key, msg_id, text: 'Synthetic result' }] }));
    }, index, peer_key, msg_id);
    await pending.click('#search');
    await pending.type('#palette-input', 'old');
    await pending.waitForFunction(() => window.pendingCachedSearches.length === 1);
    await release(0, 'user:2', 222);
    await pending.waitForSelector('.hit[data-message="222"]');

    // Change from all chats to the open chat without closing the palette.
    // The old all-chat result must not be the next tab stop.
    await pending.keyboard.down('Control');
    await pending.keyboard.press('f');
    await pending.keyboard.up('Control');
    await pending.waitForFunction(() => window.pendingCachedSearches.length === 2);
    await pending.keyboard.press('Tab');
    const oldHitFocused = await pending.evaluate(() => document.activeElement.matches('.hit[data-message="222"]'));
    if (oldHitFocused) await pending.keyboard.press('Enter');
    assert.deepEqual(await pending.evaluate(() => window.cachedSearchJumps), [],
      'Enter must never navigate to an old result in a different chat');
    assert.equal(oldHitFocused, false, 'a stale hit from another scope must not be a tab stop');
    assert.equal(await pending.$('#palette-results .hit'), null, 'pending scope must not show results from the previous scope');
    await release(1, 'user:1', 666);
    await pending.waitForSelector('.hit[data-message="666"]');

    const replaceQuery = async value => {
      await pending.focus('#palette-input');
      await pending.keyboard.down('Control');
      await pending.keyboard.press('a');
      await pending.keyboard.up('Control');
      await pending.keyboard.type(value);
    };
    await replaceQuery('middle');
    assert.equal(await pending.$('#palette-results .hit'), null, 'changing the query clears hits before the debounce completes');
    await pending.waitForFunction(() => window.pendingCachedSearches.length === 3);
    await replaceQuery('new');
    await pending.waitForFunction(() => window.pendingCachedSearches.length === 4);
    await release(3, 'user:1', 888);
    await pending.waitForSelector('.hit[data-message="888"]');
    // The older request finishes after the current result is already rendered.
    await release(2, 'user:1', 777);
    await pending.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(await pending.$$eval('#palette-results .hit', els => els.map(el => el.dataset.message)), ['888']);
    assert.deepEqual(await pending.evaluate(() => window.pendingCachedSearches.map(({ peer, query }) => [peer, query])), [
      [null, 'old'], ['user:1', 'old'], ['user:1', 'middle'], ['user:1', 'new'],
    ]);
    // A row belongs to the request that drew it. If a newer search starts while
    // this row is still on screen, clicking it must not navigate: the row is
    // answering a question nobody is asking any more.
    await pending.evaluate(() => { state.searchRequest++; });
    await pending.click('#palette-results .hit[data-message="888"]');
    await pending.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(await pending.evaluate(() => window.cachedSearchJumps), [],
      'a superseded row must not navigate');
    assert.equal(await pending.evaluate(() => document.querySelector('#overlay').hidden), false,
      'the palette stays open after a superseded click');

    // And the row that belongs to the current request still works.
    await replaceQuery('final');
    await pending.waitForFunction(() => window.pendingCachedSearches.length === 5);
    await release(4, 'user:1', 999);
    await pending.waitForSelector('.hit[data-message="999"]');
    await pending.focus('#palette-input');
    await pending.keyboard.press('Tab');
    assert.equal(await pending.evaluate(() => document.activeElement.dataset.message), '999');
    await pending.keyboard.press('Enter');
    await pending.waitForFunction(() => window.cachedSearchJumps.length === 1);
    assert.deepEqual(await pending.evaluate(() => window.cachedSearchJumps), [{ peer: 'user:1', around: '999' }]);
    await pending.close();
    console.log('Scoped search jumps to the exact current hit, rejects stale hits and preserves edits and history focus.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
