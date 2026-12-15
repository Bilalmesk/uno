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
    await page.click('#search-latest');
    await page.waitForSelector('.msg[data-id="401"]');
    assert.equal(await page.$eval('#search-context', (el) => el.hidden), true);
    await page.keyboard.down('Control');
    await page.keyboard.press('k');
    await page.keyboard.up('Control');
    await page.waitForFunction(() => window.searchRequests.some((r) => r.peer === null && r.query === 'old'));
    console.log('Scoped search jumps to the exact cached hit; Back to latest restores the conversation.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
