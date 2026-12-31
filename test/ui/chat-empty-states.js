const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A chat that opens empty says which empty it is: loading, nothing here yet, or a
// failure with a reason and a retry. It never tells the reader to press reload.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new', args: ['--no-sandbox'],
  });
  try {
    const page = await browser.newPage();
    let mode = 'fail';
    let hits = 0;
    let holdReload = false;
    const reloads = [];
    const previews = new Map();
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.pathname === '/api/history/reload' && holdReload) {
        reloads.push(req);
        return;
      }
      if (url.pathname === '/api/media-b64' && url.searchParams.has('thumb')) {
        const id = url.searchParams.get('id');
        const count = (previews.get(id) || 0) + 1;
        previews.set(id, count);
        const ok = id === '991' && count === 2;
        const body = ok ? { mime: 'image/gif', data: 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==' }
          : { code: id === '992' ? 'flood_wait' : 'ipc_busy', error: 'Preview unavailable' };
        return req.respond({ status: ok ? 200 : 503, contentType: 'application/json', body: JSON.stringify(body) });
      }
      if (url.pathname !== '/api/messages') return req.continue();
      hits++;
      if (mode === 'fail') {
        return req.respond({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'Telegram did not answer' }) });
      }
      return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ messages: [] }) });
    });
    await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
    await page.waitForSelector('#messages');

    const failed = await page.waitForFunction(() => {
      const box = document.querySelector('#messages');
      return box && /Could not load this chat/.test(box.textContent) ? box.textContent : false;
    }, { timeout: 8000 });
    const failedText = await failed.jsonValue();
    assert.match(failedText, /Could not load this chat/);
    assert.ok(await page.$('#chat-retry'), 'a failed chat offers no retry');
    assert.ok(!/press reload/i.test(failedText), 'a failure still tells the reader to press reload');

    const before = hits;
    mode = 'empty';
    await page.click('#chat-retry');
    await page.waitForFunction(() => /No messages here yet/.test(document.querySelector('#messages').textContent), { timeout: 8000 });
    assert.ok(hits > before, 'the retry did not ask again');
    const emptyText = await page.$eval('#messages', el => el.textContent);
    assert.ok(!/press reload/i.test(emptyText), 'an empty chat still gives an instruction');
    assert.ok(!/Could not load/.test(emptyText), 'an empty chat still looks like a failure');
    const results = await page.evaluate(async () => Promise.all([991, 992, 993].map(async id => {
      const src = await mediaSrc('/api/media-b64?peer=user%3A1&id=' + id + '&thumb=1', true, null, chatMenuScope());
      return src.startsWith('data:image/gif');
    })));
    assert.deepEqual(results, [true, false, false]);
    assert.deepEqual([991, 992, 993].map(id => previews.get(String(id))), [2, 1, 3],
      'only IPC refusals retry, with at most two extra requests');

    mode = 'fail';
    await page.evaluate(() => openPeer('user:1'));
    await page.waitForSelector('#chat-retry', {visible: true});
    holdReload = true;
    const pending = page.waitForRequest(req => new URL(req.url()).pathname === '/api/history/reload');
    await page.click('#chat-retry');
    await pending;
    assert.equal(await page.$eval('#chat-retry', button => {
      reloadCurrentHistory();
      return button.disabled;
    }), true);
    mode = 'empty';
    await page.evaluate(() => openPeer('user:2'));
    assert.equal(reloads.length, 1, 'repeated retry started another reload');
    await reloads[0].respond({status: 200, contentType: 'application/json', body: '{"ran":true,"recovered":9,"reached":true}'});
    await page.waitForFunction(() => historyRetry === null);
    assert.equal(await page.evaluate(() => state.active), 'user:2', 'late retry switched back to the previous chat');
    assert.doesNotMatch(await page.$eval('#toasts', el => el.textContent), /Recovered 9/);
    console.log('PASS chat states: a failure says what went wrong and offers a retry, and an empty chat says it is empty.');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error('FAIL chat states:', err && err.message ? err.message : err);
  process.exit(1);
});
