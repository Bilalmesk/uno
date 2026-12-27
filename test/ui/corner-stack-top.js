const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A notice behind the player is a notice nobody sees. A modal dialog is painted
// in the browser's top layer, above every z-index the page has, so the corner
// stack has to travel into the open dialog to stay visible - and come back out
// when it closes, or the next notice outside a dialog would be lost instead.
//
// The proof is pixels, not a style rule: the same corner is captured with the
// notice shown and hidden, and the two pictures must differ. A notice painted
// behind the player gives the same picture twice, which is the defect.
(async () => {
  const url = process.argv[2] || 'http://127.0.0.1:8908/#peer=user:1';
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'], headless: 'new',
    defaultViewport: { width: 1100, height: 760 },
  });

  async function noticeIsPainted(page, text) {
    const rect = await page.evaluate((notice) => {
      document.querySelectorAll('#toasts .toast').forEach((el) => el.remove());
      toast(notice);
      const el = document.querySelector('#toasts .toast');
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height),
        host: document.querySelector('#corner-stack').parentElement.id || document.querySelector('#corner-stack').parentElement.tagName };
    }, text);
    const clip = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    const shown = await page.screenshot({ clip });
    await page.evaluate(() => { document.querySelector('#toasts .toast').style.visibility = 'hidden'; });
    const hidden = await page.screenshot({ clip });
    await page.evaluate(() => { document.querySelector('#toasts .toast').style.visibility = ''; });
    return { host: rect.host, painted: !shown.equals(hidden) };
  }

  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');
    const home = await page.evaluate(() => document.querySelector('#corner-stack').parentElement.id || document.querySelector('#corner-stack').parentElement.tagName);

    // A video opens the player, which is a dialog in the top layer.
    await page.click('.msg[data-id="412"] .play.video');
    await page.waitForFunction(() => document.querySelector('#player').open);
    const inPlayer = await noticeIsPainted(page, 'Download complete');
    assert.equal(inPlayer.host, 'player', 'the corner stack moved into the open player');
    assert.equal(inPlayer.painted, true, 'a notice is painted above the open player, not behind it');

    // Closing the player puts the stack back where it came from.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#player').open);
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 60)));
    const back = await noticeIsPainted(page, 'Saved to the download folder');
    assert.equal(back.host, home, 'the corner stack went back to the page');
    assert.equal(back.painted, true, 'a notice outside a dialog is still painted');

    // The photo viewer is the same case, and it is not the player's shape.
    const inViewer = await page.evaluate(() => {
      const dialog = document.querySelector('#viewer');
      // The page keeps the viewer hidden until a photo is opened in it, and a
      // hidden dialog draws nothing even once it is modal.
      dialog.hidden = false;
      dialog.showModal();
      return dialog.open;
    });
    assert.equal(inViewer, true);
    const overViewer = await noticeIsPainted(page, 'Photo saved');
    assert.equal(overViewer.host, 'viewer', 'the stack follows the photo viewer too');
    assert.equal(overViewer.painted, true, 'and the notice is painted above it');
    await page.evaluate(() => document.querySelector('#viewer').close());
    // The stack moves back on the observer, which runs after this turn: give it
    // one so the notice is measured where it will actually be drawn.
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 60)));
    const afterViewer = await noticeIsPainted(page, 'Back in the chat');
    assert.equal(afterViewer.host, home, 'and it comes back out again');

    assert.deepEqual(errors, []);
    console.log('Corner notices: painted above the player and the viewer, and back in the page when they close.');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exit(1); });
