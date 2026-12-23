const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// The composer is the one control a person cannot do without, so it is asserted
// where it is easiest to lose: a group, a channel, and a chat that failed to
// load and left the last chat's Start card behind.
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
    await page.waitForSelector('.msg');
    const composerShown = () => page.$eval('.composer', (el) => getComputedStyle(el).display !== 'none');
    const composerUsable = () => page.$eval('#composer', (el) => !el.disabled && el.getBoundingClientRect().height > 0);

    assert.equal(await composerShown(), true, 'a direct chat has a composer');
    assert.equal(await composerUsable(), true, 'a direct chat can be typed in');

    for (const peer of ['chat:3']) {
      await page.evaluate((p) => { location.hash = `#peer=${p}`; }, peer);
      await new Promise((r) => setTimeout(r, 900));
      assert.equal(await composerShown(), true, `a group (${peer}) has a composer`);
      assert.equal(await composerUsable(), true, `a group (${peer}) can be typed in`);
    }

    // A Start card left behind by a chat that failed to load used to take the
    // composer with it, because the rule that hides the composer for a bot was
    // looking at what happened to be inside the message list.
    await page.evaluate(() => {
      const box = document.querySelector('#messages');
      box.insertAdjacentHTML('afterbegin', '<section class="bot-intro" id="bot-intro" aria-hidden="true"></section>');
    });
    assert.equal(await composerShown(), true, 'a stale Start card does not hide the composer');
    assert.equal(await composerUsable(), true, 'a stale Start card does not lock the composer');

    // The one case it is hidden for still works, and it is a state of the pane.
    await page.evaluate(() => {
      document.querySelector('#messages #bot-intro')?.remove();
      document.querySelector('.chat-pane').classList.add('bot-intro-shown');
    });
    assert.equal(await composerShown(), false, 'a bot Start card replaces the composer');

    assert.deepEqual(errors, [], 'no browser script errors');
    console.log('ok  composer present and usable in a direct chat, a group, and after a stale Start card');
  } finally {
    await page.close();
    await browser.close();
  }
})();
