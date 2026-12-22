const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const page = await browser.newPage();
  let hide = true;
  let fail = false;
  const writes = [];
  try {
    await page.setRequestInterception(true);
    page.on('request', async (request) => {
      if (!new URL(request.url()).pathname.endsWith('/api/privacy/read-time')) return request.continue();
      if (request.method() === 'PUT') {
        writes.push(JSON.parse(request.postData()));
        if (fail) return request.respond({ status: 502, contentType: 'application/json', body: '{"error":"Telegram did not confirm the change"}' });
        hide = writes.at(-1).hide_read_time;
      }
      return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ account_id: '5012345678', hide_read_time: hide }) });
    });
    await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
    const check = () => page.waitForFunction(() => !document.querySelector('#read-time-privacy').disabled);
    // Reading view below 900 hides the sidebar and the gear on it: back first.
    if (await page.evaluate(() => {
      const gear = document.querySelector('#btn-settings');
      return !!gear && gear.getBoundingClientRect().width === 0;
    })) {
      await page.click('#chat-back');
      await page.waitForFunction(() => !document.querySelector('#app').classList.contains('reading'));
    }
    await page.click('#btn-settings');
    await page.click('#settings-tab-privacy');
    await check();
    assert.equal(await page.$eval('#read-time-privacy', (el) => el.value), 'hide');
    assert.equal(writes.length, 0, 'opening settings must not write');
    await page.select('#read-time-privacy', 'show');
    await page.click('#settings-close');
    await page.click('#btn-settings');
    await page.click('#settings-tab-privacy');
    await check();
    assert.equal(await page.$eval('#read-time-privacy', (el) => el.value), 'hide');
    assert.equal(writes.length, 0, 'unsaved choices must not write');
    await page.select('#read-time-privacy', 'show');
    await page.click('#read-time-save');
    await page.waitForFunction(() => document.querySelector('#read-time-status').textContent.includes('Saved'));
    assert.deepEqual(writes, [{ account_id: '5012345678', hide_read_time: false }]);
    fail = true;
    await page.select('#read-time-privacy', 'hide');
    await page.click('#read-time-save');
    await page.waitForFunction(() => document.querySelector('#read-time-status').textContent.includes('Reopen Settings'));
    assert.equal(await page.$eval('#read-time-save', (el) => el.disabled), true);
    assert.equal(writes.length, 2, 'failure must not auto-retry');
    await page.click('#settings-close');
    await page.click('#btn-settings');
    await page.click('#settings-tab-privacy');
    await check();
    assert.equal(await page.$eval('#read-time-privacy', (el) => el.value), 'show');
    assert.equal(writes.length, 2);
    console.log('Exact read time: server state, explicit save, settings dismissal, and failed save passed.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
