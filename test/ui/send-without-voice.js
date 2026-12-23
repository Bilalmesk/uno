const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Send is disabled while there is nothing to send, on every build. The
// capability for voice decides whether the mic is drawn; it was also deciding
// whether an empty composer could be submitted, so a build without voice left
// Send live over an empty field.
const url = process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1';

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: { width: 1120, height: 760 },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  try {
    // The fixture build has a microphone. This page is the other build.
    await page.setRequestInterception(true);
    page.on('request', async (request) => {
      const u = new URL(request.url());
      if (u.pathname !== '/api/state') return request.continue();
      const response = await fetch(request.url());
      const body = await response.json();
      body.caps = { ...(body.caps || {}), voice: false };
      return request.respond({
        status: 200, contentType: 'application/json', body: JSON.stringify(body),
      });
    });

    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');
    await new Promise((r) => setTimeout(r, 600));

    const send = () => page.$eval('#btn-send', (el) => ({
      disabled: el.disabled, aria: el.getAttribute('aria-disabled'), hidden: el.hidden,
    }));

    const empty = await send();
    assert.equal(empty.disabled, true, 'Send is disabled with an empty composer on a build without voice');
    assert.equal(empty.aria, 'true', 'and it says so to assistive technology');

    await page.click('#composer');
    await page.type('#composer', 'a message');
    await new Promise((r) => setTimeout(r, 200));
    const typed = await send();
    assert.equal(typed.disabled, false, 'typing enables Send');

    await page.evaluate(() => {
      const composer = document.querySelector('#composer');
      composer.value = '';
      composer.dispatchEvent(new Event('input'));
    });
    await new Promise((r) => setTimeout(r, 200));
    const cleared = await send();
    assert.equal(cleared.disabled, true, 'emptying it disables Send again');

    assert.deepEqual(errors, [], 'no browser script errors');
    console.log('ok  Send follows the composer on a build without voice');
  } finally {
    await page.close();
    await browser.close();
  }
})();
