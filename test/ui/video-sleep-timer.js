const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A series watched at night stops itself. The timer is minutes on the player,
// it says it is set, it pauses when it fires, and closing the player clears it
// so the next video is not stopped by a timer nobody remembers setting.
(async () => {
  const url = process.argv[2] || 'http://127.0.0.1:8908/#peer=user:1';
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--autoplay-policy=no-user-gesture-required'],
    headless: 'new', defaultViewport: { width: 1100, height: 760 },
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/playback') {
        return req.respond({ status: 200, contentType: 'application/json', body: '{"position":0,"duration":0}' });
      }
      return req.continue();
    });
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');
    await page.click('.msg[data-id="412"] .play.video');
    await page.waitForFunction(() => document.querySelector('#player').open);

    const menu = () => page.evaluate(() => {
      const el = document.querySelector('#player-sleep-menu');
      return { hidden: el.hidden, labels: [...el.querySelectorAll('button')].map((b) => b.textContent.trim()) };
    });
    const button = () => page.evaluate(() => {
      const el = document.querySelector('#player-sleep');
      return { expanded: el.getAttribute('aria-expanded'), set: el.classList.contains('is-set'),
        label: el.getAttribute('aria-label'), minutes: playerView.sleepMinutes, armed: playerView.sleepTimer !== null };
    });

    assert.equal((await menu()).hidden, true, 'the menu starts closed');
    await page.click('#player-sleep');
    const opened = await menu();
    assert.equal(opened.hidden, false, 'the button opens the menu');
    assert.deepEqual(opened.labels, ['Off', '15 minutes', '30 minutes', '45 minutes', '60 minutes']);

    // A choice arms the timer and says so on the button.
    await page.evaluate(() => [...document.querySelectorAll('#player-sleep-menu button')]
      .find((b) => b.textContent.trim() === '15 minutes').click());
    const armed = await button();
    assert.equal(armed.minutes, 15, 'the timer is set to the choice');
    assert.equal(armed.armed, true, 'and a timer is armed');
    assert.equal(armed.set, true, 'the button shows that a timer is set');
    assert.match(armed.label, /15 minutes/, `the button names it: ${armed.label}`);
    assert.equal((await menu()).hidden, true, 'and the menu closes');

    // Firing pauses the video and clears itself.
    await page.evaluate(() => playerSleepNow());
    const fired = await button();
    assert.equal(fired.armed, false, 'the timer is cleared when it fires');
    assert.equal(fired.set, false, 'and the button stops showing it');
    assert.equal(await page.evaluate(() => document.querySelector('#player-video').paused), true,
      'the video is paused by the timer');
    assert.match(await page.evaluate(() => document.querySelector('#toasts').textContent),
      /Sleep timer stopped playback/, 'and it says why it stopped');

    // Showing and hiding the chrome is not the timer's business: a pointer
    // moving over the picture used to disarm it.
    await page.click('#player-sleep');
    await page.evaluate(() => [...document.querySelectorAll('#player-sleep-menu button')]
      .find((b) => b.textContent.trim() === '15 minutes').click());
    await page.evaluate(() => { playerShowChrome(false); playerShowChrome(true); });
    assert.equal((await button()).armed, true, 'drawing the chrome does not disarm the timer');

    // The menu owns the keys while the focus is inside it: Down walks the
    // options, Escape closes the menu rather than the player, and the focus
    // comes back to the button instead of being dropped on the page.
    await page.click('#player-sleep');
    const focusNow = () => page.evaluate(() => (document.activeElement ? document.activeElement.textContent.trim() : ''));
    const started = await focusNow();
    await page.keyboard.press('ArrowDown');
    const keys = await page.evaluate(() => ({
      open: !document.querySelector('#player-sleep-menu').hidden,
      focus: document.activeElement ? document.activeElement.textContent.trim() : '',
      volume: document.querySelector('#player-video').volume,
    }));
    assert.equal(keys.open, true, 'the menu stays open on ArrowDown');
    assert.notEqual(keys.focus, started, `the focus walked the options: ${started} -> ${keys.focus}`);
    assert.equal(keys.volume, 1, 'and the volume did not move');
    await page.keyboard.press('Escape');
    const afterEsc = await page.evaluate(() => ({
      player: document.querySelector('#player').open,
      menu: !document.querySelector('#player-sleep-menu').hidden,
      focus: document.activeElement ? document.activeElement.id : '',
    }));
    assert.equal(afterEsc.menu, false, 'Escape closes the menu');
    assert.equal(afterEsc.player, true, 'and not the player');
    assert.equal(afterEsc.focus, 'player-sleep', 'with the focus back on the button');

    // Off clears an armed timer, and closing the player clears it too.
    await page.click('#player-sleep');
    await page.evaluate(() => [...document.querySelectorAll('#player-sleep-menu button')]
      .find((b) => b.textContent.trim() === '30 minutes').click());
    assert.equal((await button()).armed, true, 'a second choice arms it again');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#player').open);
    assert.equal(await page.evaluate(() => playerView.sleepTimer), null, 'closing the player clears the timer');

    assert.deepEqual(errors, []);
    console.log('Sleep timer: minutes, said on the button, pauses when it fires, and cleared by closing.');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exit(1); });
