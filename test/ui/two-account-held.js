const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const fixture = require('./fixture-accounts');

// Two accounts that share a peer key and message ids, switched the way a person
// switches: the app's own account dialog. The switch replaces the document, so
// the case follows the navigation rather than assuming one document.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new', defaultViewport: { width: 1100, height: 780 },
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await fixture.install(page);
    const url = process.argv[2] || 'http://127.0.0.1:8901/';
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForSelector('#chatlist [data-peer="user:7"]');
    const body = () => page.$eval('.msg .body', (el) => el.textContent);

    await page.click('#chatlist [data-peer="user:7"]');
    await page.waitForSelector('.msg .body');
    assert.equal(await body(), 'First Account user:7 #1', 'the first account shows its own first message');

    // Switch through the app's own dialog. The app answers a select with a
    // reload, so the click is what survives the navigation, not an evaluate.
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'networkidle2' }),
      (async () => {
        await page.click('#btn-me');
        await page.waitForSelector('#account-switcher[open]');
        await page.waitForSelector('#account-switch-rows [data-profile]');
        const rows = await page.$$('#account-switch-rows [data-profile]');
        const target = rows.find(async () => true);
        // The second row is the other account; the first is the current one.
        await (rows[1] || rows[0]).click();
      })(),
    ]);
    await page.waitForSelector('#chatlist [data-peer="user:7"]');
    await page.waitForFunction(() => state.status?.self?.id === 31);

    await page.click('#chatlist [data-peer="user:7"]');
    await page.waitForSelector('.msg .body');
    assert.equal(await body(), 'Second Account user:7 #1',
      'the second account shows its own message for the same peer and message id');

    // A reply held for the first account never arrives in the second: it was
    // being delivered to the document the switch replaced.
    const heldForA = await page.evaluate(() => (window.fixtureHolds || []).length);
    assert.equal(heldForA, 0, 'the held request belonged to the document that was replaced');
    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    console.log('Two accounts: the switch replaces the document, and each account keeps its own rows for the same ids.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
