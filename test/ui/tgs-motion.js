const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A .tgs sticker must actually move. A renderer that paints one frame and
// sits there is the same user-visible failure as the plain character, only
// prettier, so this harness watches the canvas over time and then proves the
// frame loop stops when the sticker is scrolled out of view.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1040, height: 700 });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto((process.argv[2] || 'http://127.0.0.1:8918/'), { waitUntil: 'networkidle2' });
    await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { visible: true });
    await page.click('#chatlist .row[data-peer="user:1"]');
    const canvas = await page.waitForSelector('.sticker-canvas', { visible: true });
    // The card only loads when it comes near the screen, so bring it there.
    await page.$eval('.inline-sticker-tgs', el => el.scrollIntoView({ block: 'center' }));
    await page.waitForFunction(() => document.querySelector('.inline-sticker-tgs')?.dataset.state === 'ready', { timeout: 10000 });
    assert.ok(canvas, 'the sticker drew on a canvas');

    const pixels = () => page.$eval('.sticker-canvas', el => {
      const ctx = el.getContext('2d');
      const data = ctx.getImageData(0, 0, el.width, el.height).data;
      let hash = 0;
      let opaque = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] > 8) opaque++;
        hash = (hash * 31 + data[i] + data[i + 1] * 3 + data[i + 2] * 7 + data[i + 3]) % 2147483647;
      }
      return { hash, opaque };
    });
    const first = await pixels();
    assert.ok(first.opaque > 0, 'the sticker canvas has pixels on it');
    await new Promise(r => setTimeout(r, 400));
    const second = await pixels();
    assert.notEqual(second.hash, first.hash, 'the drawn frame advances over time');

    // Scrolled out of view, it stops: the frame loop must not keep painting a
    // sticker nobody can see.
    await page.evaluate(() => {
      const row = document.querySelector('.inline-sticker-tgs');
      const spacer = document.createElement('div');
      spacer.style.height = '4000px';
      row.parentElement.insertBefore(spacer, row);
    });
    try {
      await page.waitForFunction(() => stickerTicker === null, { timeout: 3000 });
    } catch {
      throw new Error('the sticker loop did not stop when the card left the viewport');
    }
    const hiddenFirst = await pixels();
    await new Promise(r => setTimeout(r, 400));
    const hiddenSecond = await pixels();
    assert.equal(hiddenSecond.hash, hiddenFirst.hash, 'a sticker out of view does not keep animating');

    // And it comes back to life when it is visible again.
    await page.evaluate(() => {
      const spacer = document.querySelector('#messages div[style*="4000px"]');
      if (spacer) spacer.remove();
      document.querySelector('.inline-sticker-tgs')?.scrollIntoView({ block: 'center' });
    });
    try {
      await page.waitForFunction(() => stickerTicker !== null, { timeout: 3000 });
    } catch {
      throw new Error('the sticker loop did not start again when the card came back into view');
    }
    const backFirst = await pixels();
    await new Promise(r => setTimeout(r, 400));
    const backSecond = await pixels();
    assert.notEqual(backSecond.hash, backFirst.hash, 'a sticker that returns to view animates again');

    assert.deepEqual(errors, [], 'no page errors');
    console.log('Sticker motion: frames advance over time, stop out of view, resume in view.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
