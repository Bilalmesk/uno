const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// The launch screen says what is happening with a shape, not a sentence:
// "Loading your chats…" is the phrase the app is built away from. A fault is
// the exception - silence is for waiting, never for a failure.
(async () => {
  const url = process.argv[2] || 'http://127.0.0.1:8908/#peer=user:1';
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'], headless: 'new',
    defaultViewport: { width: 900, height: 620 },
  });
  try {
    const page = await browser.newPage();
    // Hold the core's answer so the splash stays on screen long enough to read.
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/state') return;
      return req.continue();
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#boot') && !document.querySelector('#boot').hidden);
    await new Promise((r) => setTimeout(r, 1200));
    const splash = await page.evaluate(() => {
      const step = document.querySelector('#boot-step');
      const shape = step?.querySelector('.waiting-shape');
      return {
        text: (step?.textContent || '').trim(),
        shape: Boolean(shape) && shape.getBoundingClientRect().width > 0,
        label: (step?.querySelector('.waiting-shape') || step)?.getAttribute('aria-label') || '',
        logo: Boolean(document.querySelector('#boot .brand-mark, #boot img, #boot svg')),
      };
    });
    assert.equal(splash.shape, true, `the splash draws a waiting shape: ${JSON.stringify(splash)}`);
    assert.equal(splash.text, '', 'and no sentence is drawn');
    assert.ok(splash.label.length > 0, 'the step is still named for a screen reader');

    // A fault is spoken: the same screen, with the core refusing to answer.
    const failing = await browser.newPage();
    await failing.setRequestInterception(true);
    failing.on('request', (req) => {
      const path = new URL(req.url()).pathname;
      if (path === '/api/state') {
        return req.respond({ status: 500, contentType: 'application/json', body: '{"error":"the core is not running"}' });
      }
      return req.continue();
    });
    await failing.goto(url, { waitUntil: 'domcontentloaded' });
    await failing.waitForFunction(() => {
      const box = document.querySelector('#boot-error');
      return box && !box.hidden && (document.querySelector('#boot-error-text')?.textContent || '').trim().length > 0;
    }, { timeout: 25000 });
    const failure = await failing.evaluate(() => document.querySelector('#boot-error-text').textContent.trim());
    assert.ok(failure.length > 0, 'a failed start says what happened');

    // A retryable failure is still a failure: the list banner has to say what
    // went wrong and offer the retry, not draw a wait over the reason.
    const refused = await browser.newPage();
    await refused.setRequestInterception(true);
    refused.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/dialogs') {
        return req.respond({ status: 500, contentType: 'application/json', body: '{"error":"the core is not running"}' });
      }
      return req.continue();
    });
    await refused.goto(url, { waitUntil: 'domcontentloaded' });
    await refused.waitForFunction(() => {
      const banner = document.querySelector('#list-banner');
      return banner && !banner.hidden && (document.querySelector('#list-banner-text')?.textContent || '').trim().length > 0;
    }, { timeout: 25000 });
    const banner = await refused.evaluate(() => {
      const box = document.querySelector('#list-banner');
      const text = document.querySelector('#list-banner-text');
      return {
        text: (text?.textContent || '').trim(),
        shape: Boolean(text?.querySelector('.waiting-shape')),
        error: box.classList.contains('error'),
        retry: !document.querySelector('#list-retry').hidden,
        label: (text?.querySelector('.waiting-shape') || text)?.getAttribute('aria-label') || '',
      };
    });
    assert.equal(banner.shape, false, `a failed load draws no wait: ${JSON.stringify(banner)}`);
    assert.ok(banner.text.length > 0, 'it says what went wrong');
    assert.equal(banner.error, true, 'and is marked as an error');
    assert.equal(banner.retry, true, 'with the way to try again');

    console.log('Boot splash: a shape while waiting, words for the fault, and a failed load that says why.');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exit(1); });
