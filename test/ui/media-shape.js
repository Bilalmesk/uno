const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// One shape for a photo in every state it can be in: on its way, here, failed,
// or gone from this device. The bubble used to change size with the state -
// a card for the missing file, a strip for the portrait - so the list moved
// under the reader when a picture arrived or was found to be gone.
//
// Three things are asserted, and each one is a way the old behaviour came back:
//   - the same photo, present and missing, occupies the same box;
//   - the box is there before the bytes are and does not change when they land;
//   - a missing photo says so in words, offers the one retry that can work,
//     and that retry really does ask the core again.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    defaultViewport: { width: 1100, height: 900 },
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const TARGET = process.argv[2] || 'http://127.0.0.1:8965/#peer=user:1';
  const page = await browser.newPage();
  const size = (r) => (r ? { w: r.w, h: r.h } : r);
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  // Count every media request by id, and hold the portrait's bytes back so the
  // loading state can be measured instead of guessed at.
  const asked = {};
  const held = [];
  let releasePortrait;
  const portraitHeld = new Promise((resolve) => { releasePortrait = resolve; });
  let releaseUnknown;
  const unknownHeld = new Promise((resolve) => { releaseUnknown = resolve; });
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.origin === new URL(TARGET).origin && url.pathname === '/api/messages' &&
        url.searchParams.get('peer') === 'user:1' && !url.searchParams.get('before')) {
      // Inject synthetic missing/invalid metadata without changing the shared
      // fixture or the media response, which serves a non-4:3 test image.
      fetch(url).then((res) => res.json()).then((body) => {
        const sample = body.messages.find((m) => m.msg_id === 473);
        if (sample) {
          body.messages.unshift(
            { ...sample, msg_id: 480, text: '', media_json: JSON.stringify({ kind: 'photo', w: 'Infinity', h: 200 }) },
            { ...sample, msg_id: 479, text: 'صورة بدون أبعاد • Channel Preview ' + 'اختبار التفاف التعليق Mixed العربية '.repeat(7),
              media_json: JSON.stringify({ kind: 'photo', missing: true }) },
          );
        }
        return req.respond({ contentType: 'application/json', body: JSON.stringify(body) });
      }).catch(() => req.abort().catch(() => {}));
      return;
    }
    if (url.pathname !== '/api/media-b64') return req.continue();
    const id = url.searchParams.get('id');
    asked[id] = (asked[id] || 0) + 1;
    if (id === '470' || id === '480') {
      held.push(req);
      (id === '470' ? portraitHeld : unknownHeld).then(() => req.continue().catch(() => {}));
      return;
    }
    req.continue().catch(() => {});
  });
  try {
    await page.goto(TARGET, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { visible: true });
    await page.click('#chatlist .row[data-peer="user:1"]');
    await page.waitForSelector('#messages .msg', { visible: true });
    const box = (id) => page.evaluate((i) => {
      const msg = document.querySelector(`#messages .msg[data-id="${i}"]`);
      if (!msg) return null;
      const shot = msg.querySelector('.shot');
      const card = msg.querySelector('.inline-preview');
      const fallback = msg.querySelector('.inline-preview-fallback');
      const rect = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
      };
      return {
        id: i,
        shot: rect(shot),
        fallback: rect(fallback),
        state: card ? card.dataset.state : null,
        shaped: card ? card.classList.contains('shaped') : false,
        text: (msg.textContent || '').trim(),
        retry: (() => {
          const b = msg.querySelector('[data-retry-media]');
          return b ? !b.hidden : false;
        })(),
        fit: msg.querySelector('img[data-media]') ? getComputedStyle(msg.querySelector('img[data-media]')).objectFit : null,
        pictureShown: (() => {
          const img = msg.querySelector('img[data-media]');
          return Boolean(img && !img.hidden && img.naturalWidth > 0);
        })(),
      };
    }, id);

    // 1. The portrait's box exists before a byte of it arrives, and the state
    //    fills that same box rather than a card of its own size.
    await page.evaluate(() => document.querySelector('#messages .msg[data-id="470"]')?.scrollIntoView({ block: 'center' }));
    await page.waitForFunction(() => {
      const card = document.querySelector('.msg[data-id="470"] .inline-preview');
      return card && card.dataset.state === 'loading';
    }, { timeout: 15000 });
    const loading = await box('470');
    assert.equal(loading.shaped, true, 'a photo with declared dimensions is shaped: ' + JSON.stringify(loading));
    assert.ok(loading.shot && loading.shot.w > 300, 'the box has its width while loading: ' + JSON.stringify(loading.shot));
    assert.ok(loading.shot.h > 500, 'the box has the height the aspect asks for while loading: ' + JSON.stringify(loading.shot));
    assert.ok(loading.fallback, 'the loading state draws something inside the box');
    assert.ok(Math.abs(loading.fallback.h - loading.shot.h) <= 2 && Math.abs(loading.fallback.w - loading.shot.w) <= 2,
      'the loading state fills the box instead of sizing it: shot ' + JSON.stringify(loading.shot) + ' fallback ' + JSON.stringify(loading.fallback));
    assert.equal(loading.pictureShown, false, 'nothing is drawn as the picture before its bytes arrive');

    releasePortrait();
    await page.waitForFunction(() => {
      const card = document.querySelector('.msg[data-id="470"] .inline-preview');
      return card && card.dataset.state === 'ready';
    }, { timeout: 20000 });
    const landed = await box('470');
    assert.equal(landed.pictureShown, true, 'the picture is drawn once its bytes arrive');
    // Size, not position: the list scrolls, the box must not resize.
    assert.deepEqual(size(landed.shot), size(loading.shot),
      'the box does not resize when the picture lands: loading ' + JSON.stringify(loading.shot) + ' landed ' + JSON.stringify(landed.shot));

    // 2. The same photo present and missing is the same box. 472 is complete,
    //    473 is the same declared size with its file gone.
    // Ask for each one and wait for the state it should settle in, rather than
    // sleeping: the media pipe is one request at a time and a fixed wait would
    // read the queue's position, not the interface.
    for (const id of ['472', '473']) {
      await page.evaluate((i) => document.querySelector(`#messages .msg[data-id="${i}"]`)?.scrollIntoView({ block: 'center' }), id);
      await page.waitForFunction((i) => Boolean(document.querySelector(`.msg[data-id="${i}"]`)), { timeout: 20000 }, id);
    }
    // The complete one is waited for; the missing one is not waited on for a
    // state, so that a build which draws it as a card fails the assertion
    // below with what it drew instead of timing out saying nothing.
    await page.waitForFunction(() => {
      const card = document.querySelector('.msg[data-id="472"] .inline-preview');
      return card && card.dataset.state === 'ready';
    }, { timeout: 20000 });
    const present = await box('472');
    const gone = await box('473');
    assert.equal(present.state, 'ready', 'the complete photo loads: ' + JSON.stringify(present));
    assert.equal(gone.state, 'missing', 'the photo with no file says so instead of loading: ' + JSON.stringify(gone));
    assert.equal(gone.shaped, true, 'a missing photo keeps its shape: ' + JSON.stringify(gone));
    assert.deepEqual(size(gone.shot), size(present.shot),
      'a missing photo occupies the box its complete twin does: present ' + JSON.stringify(present.shot) + ' missing ' + JSON.stringify(gone.shot));

    // 3. The missing state is said in words, offers a retry, and asks nobody
    //    until that retry is pressed.
    assert.match(gone.text, /not on this device/i, 'the missing photo names the state in words: ' + gone.text);
    assert.equal(gone.retry, true, 'the missing photo offers the retry: ' + JSON.stringify(gone));
    // The retry must not sit on the time: a button over text makes both
    // unreadable, and the time is overlaid in that corner.
    const clash = await page.evaluate(() => {
      const msg = document.querySelector('.msg[data-id="473"]');
      const b = msg.querySelector('[data-retry-media]').getBoundingClientRect();
      const t = msg.querySelector('.shot-time')?.getBoundingClientRect();
      if (!t) return null;
      const overlap = Math.max(0, Math.min(b.right, t.right) - Math.max(b.left, t.left)) *
        Math.max(0, Math.min(b.bottom, t.bottom) - Math.max(b.top, t.top));
      return { overlap: Math.round(overlap), button: [Math.round(b.left), Math.round(b.top)], time: [Math.round(t.left), Math.round(t.top)] };
    });
    assert.ok(clash && clash.overlap === 0, 'the retry does not cover the time: ' + JSON.stringify(clash));
    assert.equal(gone.pictureShown, false, 'a missing photo draws no picture');
    assert.equal(asked['473'] || 0, 0, 'a missing photo asks the core for nothing until it is asked to');

    // The retry does go and ask again - the core can refetch the message from
    // Telegram - and when the file comes back it fills the box that was already
    // there instead of resizing it. The fixture answers every id it is asked
    // for, so this is the case where the refetch works.
    await page.evaluate(() => document.querySelector('#messages .msg[data-id="473"] [data-retry-media]').click());
    await page.waitForFunction(() => {
      const card = document.querySelector('.msg[data-id="473"] .inline-preview');
      return card && card.dataset.state === 'ready';
    }, { timeout: 20000 });
    const retried = await box('473');
    assert.equal(asked['473'], 1, 'the retry asked the core exactly once: ' + asked['473']);
    assert.equal(retried.pictureShown, true, 'the retry brings the picture back: ' + JSON.stringify(retried));
    assert.deepEqual(size(retried.shot), size(gone.shot),
      'the picture the retry fetched fills the box that was already there: before ' + JSON.stringify(gone.shot) + ' after ' + JSON.stringify(retried.shot));

    // Exercise the cold missing and invalid-metadata paths in a narrow RTL
    // layout, including a long mixed-language caption and a non-4:3 bitmap.
    await page.setViewport({ width: 390, height: 720 });
    await page.evaluate(() => { document.documentElement.dir = 'rtl'; });
    const missingUnknown = await box('479');
    const invalidUnknown = await box('480');
    for (const photo of [missingUnknown, invalidUnknown]) {
      assert.ok(photo?.shaped && photo.shot?.w > 100 && photo.shot.w <= 390 &&
        Math.abs(photo.shot.w / photo.shot.h - 4 / 3) < 0.02,
      'unknown dimensions reserve a bounded 4:3 frame: ' + JSON.stringify(photo));
    }
    assert.equal(missingUnknown.state, 'missing');
    assert.match(missingUnknown.text, /Channel Preview.*Mixed/s);
    assert.equal(missingUnknown.retry, true);
    assert.equal(asked['479'] || 0, 0, 'a missing dimensionless photo does not fetch itself');
    await page.evaluate(() => document.querySelector('.msg[data-id="480"]').scrollIntoView({ block: 'center' }));
    await page.waitForFunction(() => document.querySelector('.msg[data-id="480"] .inline-preview').dataset.state === 'loading');
    releaseUnknown();
    await page.waitForFunction(() => document.querySelector('.msg[data-id="480"] .inline-preview').dataset.state === 'ready');
    const decodedUnknown = await box('480');
    assert.equal(decodedUnknown.pictureShown, true);
    assert.equal(decodedUnknown.fit, 'contain', 'a guessed frame shows the whole bitmap');
    assert.deepEqual(size(decodedUnknown.shot), size(invalidUnknown.shot), 'the guessed frame is stable on decode');

    // Nothing is clipped in any state.
    const overflow = await page.evaluate(() => Array.from(document.querySelectorAll('#messages .msg')).map((m) => {
      const bubble = m.querySelector('.bubble');
      return { id: m.dataset.id, over: bubble ? bubble.scrollWidth - bubble.clientWidth : 0 };
    }).filter((r) => r.over > 0));
    assert.deepEqual(overflow, [], 'no bubble clips its content: ' + JSON.stringify(overflow));
    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    console.log('PASS media-shape: one box for a photo loading, present, failed or gone, and a missing photo names itself and retries for real');
  } finally {
    for (const req of held) req.continue().catch(() => {});
    await browser.close();
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
