const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A bubble's time sits inside the bubble at its bottom, above the buttons the
// message carries. It was drawn after them, so a message with an inline
// keyboard put its clock underneath the keyboard, outside the bubble's own
// corner.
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
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg .inline-keyboard');
    const order = await page.evaluate(() => {
      const bubble = document.querySelector('.msg .inline-keyboard').closest('.bubble');
      const meta = bubble.querySelector('.meta');
      const keyboard = bubble.querySelector('.inline-keyboard');
      return {
        hasMeta: !!meta,
        metaBeforeKeyboard: !!meta && !!keyboard &&
          !!(meta.compareDocumentPosition(keyboard) & Node.DOCUMENT_POSITION_FOLLOWING),
        text: meta ? meta.textContent.trim() : '',
      };
    });
    assert.equal(order.hasMeta, true, 'a message with an inline keyboard draws its time');
    assert.ok(order.text.length > 0, 'and the time has something in it');
    assert.equal(order.metaBeforeKeyboard, true, 'the time sits above the keyboard, not under it');
    assert.deepEqual(errors, [], 'no browser script errors');
    console.log('ok  the time sits above an inline keyboard');
  } finally {
    await page.close();
    await browser.close();
  }
})();
