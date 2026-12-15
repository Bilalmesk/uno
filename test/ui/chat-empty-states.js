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
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const url = new URL(req.url());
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
    console.log('PASS chat states: a failure says what went wrong and offers a retry, and an empty chat says it is empty.');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error('FAIL chat states:', err && err.message ? err.message : err);
  process.exit(1);
});
