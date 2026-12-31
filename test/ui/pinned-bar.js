// A chat can pin more than one message, and the bar steps through them: the
// label names the position, the preview is that pin, and pressing step lands
// the reader on it. A chat with one pin keeps the single banner it always had.
//
//   node test/ui/pinned-bar.js http://127.0.0.1:8968/#peer=channel:901
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: { width: 1280, height: 900 },
  });
  const page = await browser.newPage();
  const url = process.argv[2];
  const base = url.split('#')[0];
  try {
    const open = async (peer, lang = 'en') => {
      await page.goto(`${base}#peer=${peer}`, { waitUntil: 'networkidle2' });
      await page.evaluate((l) => localStorage.setItem('uno-lang', l), lang);
      await page.reload({ waitUntil: 'networkidle2' });
      await page.waitForFunction(() => (document.querySelector('#chat-title')?.textContent || '').trim() !== '');
    };
    const read = () => page.evaluate(() => {
      const bar = document.querySelector('#pinned-bar');
      const shown = (sel) => document.querySelector(sel);
      return {
        hidden: bar.hidden,
        label: (shown('#pinned-label')?.textContent || '').trim(),
        preview: (shown('#pinned-preview')?.textContent || '').trim(),
        id: bar.dataset.id || '',
        position: bar.dataset.position || '',
        count: bar.dataset.count || '',
        prev: !shown('#pinned-prev').hidden,
        next: !shown('#pinned-next').hidden,
        steppable: !shown('#pinned-prev').hidden && !shown('#pinned-next').hidden,
      };
    });

    const checkLayout = async language => {
      const bar = await page.$('#pinned-bar');
      const layout = await bar.evaluate(el => {
        const rect = selector => el.querySelector(selector).getBoundingClientRect();
        const preview = rect('#pinned-preview');
        const label = rect('#pinned-label');
        return {
          twoLines: preview.top >= label.bottom,
          fits: el.scrollWidth <= el.clientWidth && preview.width > 60,
          dir: getComputedStyle(el).direction,
          described: el.querySelector('#pinned-jump').getAttribute('aria-describedby'),
          steps: [...el.querySelectorAll('.pinned-step')].every(b => b.title && b.offsetWidth >= 28),
        };
      });
      assert.deepEqual(layout, { twoLines: true, fits: true, dir: language === 'ar' ? 'rtl' : 'ltr',
        described: 'pinned-label pinned-preview', steps: true });
      if (process.env.UNO_PIN_SHOTS) await bar.screenshot({path: 'pin-' + language + '.png'});
    };

    // Three pins: the bar starts on the newest, names the position, and offers
    // both steps.
    await open('channel:901');
    await page.waitForFunction(() => document.querySelector('#pinned-bar').dataset.count === '3');
    const asksBefore = await page.evaluate(async () =>
      ((await (await fetch('/api/_stats')).json()).pin_asks || []).length);
    let v = await read();
    assert.equal(v.hidden, false, 'a chat with pins shows the bar');
    assert.equal(v.label, 'Pinned message #1 of 3', 'the newest pin shows position and total');
    assert.equal(v.preview, 'the newest thing we pinned', 'the preview is that pin');
    assert.equal(v.id, '900', 'the bar is on the newest pin');
    assert.equal(v.steppable, true, 'a chat with more than one pin offers both steps');
    await checkLayout('en');
    assert.deepEqual(await page.evaluate(() => [
      pinnedPreview({ text: ' hello\n world ' }),
      pinnedPreview({ media_kind: 'video' }),
      pinnedPreview({ text: 'secret', entities: '[{"t":"spoiler"}]' }),
      pinnedPreview({ text: 'secret', hidden: true }),
      pinnedPreview({ text: 'secret', deleted: true }),
    ]), ['hello world', 'Video', 'Preview unavailable', 'Preview unavailable', 'Preview unavailable']);

    // Stepping forward moves the label, the preview and the reader together.
    await page.click('#pinned-next');
    await page.waitForFunction(() => document.querySelector('#pinned-bar').dataset.id === '700');
    v = await read();
    assert.equal(v.label, 'Pinned message #2 of 3', 'the second pin is named by position');
    assert.equal(v.preview, 'the second thing we pinned', 'the preview follows the position');
    // The landing is the same highlight a pinned jump has always used: the row
    // is in the window and marked as the one that was jumped to.
    const landed = await page.evaluate(() => {
      const row = document.querySelector('#messages .msg[data-id="700"]');
      return { found: !!row, linked: !!row && row.classList.contains('linked') };
    });
    assert.equal(landed.found, true, 'the pin is in the window');
    assert.equal(landed.linked, true, 'stepping marks the pin it landed on');

    // Forward again to the oldest, then forward once more wraps to the newest.
    await page.click('#pinned-next');
    await page.waitForFunction(() => document.querySelector('#pinned-bar').dataset.id === '400');
    v = await read();
    assert.equal(v.label, 'Pinned message #3 of 3', 'the third pin is named by position');
    await page.click('#pinned-next');
    await page.waitForFunction(() => document.querySelector('#pinned-bar').dataset.id === '900');
    v = await read();
    assert.equal(v.label, 'Pinned message #1 of 3', 'wrapping back reaches the newest again');

    // Backward from the newest wraps to the oldest.
    await page.click('#pinned-prev');
    await page.waitForFunction(() => document.querySelector('#pinned-bar').dataset.id === '400');
    v = await read();
    assert.equal(v.label, 'Pinned message #3 of 3', 'stepping back wraps to the last pin');

    // Stepping does not ask again: the list is read once when the bar appears.
    const asksAfter = await page.evaluate(async () =>
      ((await (await fetch('/api/_stats')).json()).pin_asks || []).length);
    assert.equal(asksAfter, asksBefore, 'stepping does not re-read the list');

    // One pin: the banner keeps its old shape and offers no steps.
    await open('user:1');
    await page.waitForFunction(() => document.querySelector('#pinned-bar').dataset.id === '412');
    v = await read();
    assert.equal(v.label, 'Pinned', 'a single pin is named plainly');
    assert.equal(v.steppable, false, 'a chat with one pin offers no steps');
    assert.equal(v.count, '1', 'the count says one');

    // A pin that changes while the page is open: the banner follows Telegram's
    // own word rather than the list it read earlier.
    await open('channel:901');
    await page.waitForFunction(() => document.querySelector('#pinned-bar').dataset.count === '3');
    const followed = await page.evaluate(async () => {
      const before = document.querySelector('#pinned-bar').dataset.id;
      // A held list reply, then the event that changes the newest pin.
      const original = api;
      let release;
      const held = new Promise((resolve) => { release = resolve; });
      api = async (path, options) => {
        if (path.startsWith('/api/pins')) { await held; }
        return original(path, options);
      };
      invalidatePins();
      renderPinnedBar();
      // The chat gains a pin, and Telegram says so. The re-read sees the new
      // list; the reply held from before the change is the old one.
      await fetch('/test/pin-change', { method: 'POST' });
      applyDialogMeta({ peer_key: 'channel:901', pinned_message: 950 });
      await new Promise((r) => setTimeout(r, 200));
      release();
      await new Promise((r) => setTimeout(r, 500));
      api = original;
      return { before, after: document.querySelector('#pinned-bar').dataset.id, count: document.querySelector('#pinned-bar').dataset.count };
    });
    assert.equal(followed.before, '900', 'the bar started on the pin the list gave');
    assert.equal(followed.after, '950', 'a pin change moves the bar even when the old list arrives late');
    assert.equal(followed.count, '4', 'the bar is stepping through the list as it is now');

    // A list the core could not finish reading says so, and does not claim to
    // be the whole of it.
    await open('channel:902');
    await page.waitForFunction(() => document.querySelector('#pinned-bar').dataset.complete === 'false');
    v = await read();
    assert.equal(v.label, 'Pinned message #1 of 7', 'a partial list names the total it could not reach');
    assert.equal(await page.evaluate(() => document.querySelector('#pinned-bar').dataset.complete), 'false', 'and says it is not complete');

    // Arabic: the position label reads in Arabic. The fixture goes back to
    // three pins first, so this case does not depend on the one before it.
    await page.evaluate(() => fetch('/test/pin-change?reset=1', { method: 'POST' }));
    await open('channel:901', 'ar');
    await page.waitForFunction(() => document.querySelector('#pinned-bar').dataset.count === '3');
    await page.click('#pinned-next');
    await page.waitForFunction(() => document.querySelector('#pinned-bar').dataset.id === '700');
    v = await read();
    assert.match(v.label, /[\u0600-\u06FF]/, 'the position label reads in Arabic');
    assert.match(v.label, /2/, 'and still carries the position');
    await page.setViewport({ width: 360, height: 580 });
    await page.waitForSelector('#pinned-bar', { visible: true });
    await checkLayout('ar');

    console.log('ok pinned-bar');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
