const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    defaultViewport: { width: 1440, height: 900 },
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.goto(process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');
    const rows = await page.$$eval('#chatlist [data-peer]', (els) => els.map((el) => el.dataset.peer));
    assert.ok(rows.length > 2);
    assert.equal((await page.$$('#chatlist [data-peer][tabindex="0"]')).length, 1);
    await page.focus('#chatlist [data-peer][tabindex="0"]');
    const readRequests = [];
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/read') readRequests.push(JSON.parse(req.postData()));
    });
    const active = () => page.evaluate(() => state.active);
    const focused = () => page.evaluate(() => document.activeElement.dataset.peer);
    const original = await active();
    await page.keyboard.press('Home');
    assert.equal(await focused(), rows[0]);
    await page.keyboard.press('ArrowDown');
    assert.equal(await focused(), rows[1]);
    await page.keyboard.press('End');
    assert.equal(await focused(), rows.at(-1));
    assert.equal(await active(), original, 'focus alone opened a chat');
    assert.equal(readRequests.length, 0, 'focus alone marked a chat read');
    await page.keyboard.press('Enter');
    await page.waitForFunction((peer) => state.active === peer, {}, rows.at(-1));
    assert.equal(await focused(), rows.at(-1), 'focus was lost during rerender');
    assert.equal(await page.$eval('#chatlist [aria-current="true"]', (el) => el.dataset.peer), rows.at(-1));
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Space');
    await page.waitForFunction((peer) => state.active === peer, {}, rows.at(-2));
    assert.equal(await focused(), rows.at(-2));
    await page.focus('#composer');
    await page.keyboard.press('Space');
    assert.equal(await page.$eval('#composer', (el) => el.value), ' ');
    assert.equal(await active(), rows.at(-2));
    console.log('Chat navigation keeps focus, opens only on activation, and leaves the composer alone.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
