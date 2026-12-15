const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const b = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const page = await b.newPage();
  let current = '0.1.50';
  const requested = [];
  try {
    await page.setRequestInterception(true);
    page.on('request', async (request) => {
      const p = new URL(request.url()).pathname;
      let body;
      if (p === '/api/about') body = { name: 'Uno', version: current };
      else if (p === '/api/updates/latest') {
        requested.push('latest');
        body = current === '0.1.50'
          ? { current, available: { version: '0.1.51', notes: '<img src=example> New layout', url: 'https://example.invalid/' } }
          : { current };
      } else if (p === '/api/updates/current') {
        requested.push('installed');
        body = { version: current, notes: 'Installed release changelog' };
      } else return request.continue();
      await request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    });
    await page.evaluateOnNewDocument(() => {
      window.updateTestOpened = '';
      window.open = (url) => { window.updateTestOpened = url; return null; };
    });
    await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
    await page.waitForSelector('#update-notice', { visible: true });
    assert.equal(await page.evaluate(() => window.updateTestOpened), '', 'no automatic opening of the browser');
    await page.click('#update-notice-open');
    await page.waitForSelector('#update-details[open]');
    assert.equal(await page.$eval('#update-details-notes', el => el.textContent), '<img src=example> New layout');
    assert.equal(await page.$('#update-details-notes img'), null);
    await page.click('#update-release-page');
    assert.equal(await page.evaluate(() => window.updateTestOpened), 'https://github.com/Bilalmesk/uno/releases/tag/v0.1.51');
    await page.keyboard.press('Escape');
    await page.click('#update-dismiss');
    await page.reload({ waitUntil: 'networkidle2' });
    assert.ok(await page.$eval('#update-notice', el => el.hidden));
    assert.deepEqual(requested, ['latest']);

    current = '0.1.51';
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForFunction(() => document.querySelector('#update-notice-title').textContent.includes('Uno was updated'));
    await page.click('#update-notice-open');
    await page.waitForFunction(() => document.querySelector('#update-details-notes').textContent === 'Installed release changelog');
    await page.keyboard.press('Escape');
    await page.reload({ waitUntil: 'networkidle2' });
    assert.ok(await page.$eval('#update-notice', el => el.hidden));
    assert.ok(requested.includes('installed'));
        // The daily check has an off switch, and it is on until someone turns it off.
    await page.click('#btn-settings');
    await page.click('#settings-tab-updates');
    await page.waitForSelector('#update-auto', { visible: true });
    const auto = () => page.$eval('#update-auto', (el) => el.checked);
    assert.equal(await auto(), true, 'the daily check is on by default');
    await page.click('#update-auto');
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(await auto(), false);
    assert.equal(await page.evaluate(() => localStorage.getItem('uno-release-auto')), '0');
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');
    await page.click('#btn-settings');
    await page.click('#settings-tab-updates');
    await page.waitForSelector('#update-auto', { visible: true });
    assert.equal(await auto(), false, 'turning the daily check off must survive a reload');
    await page.click('#update-auto');
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(await page.evaluate(() => localStorage.getItem('uno-release-auto')), '1');
console.log('Update notice: checks once, safe release link, plain-text notes, dismiss and installed-version changelog passed.');
  } finally { await b.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
