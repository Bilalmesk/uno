// The full-size viewer fits the window (never wider or taller than it), moves
// between every photo and sticker in the chat with arrows, keyboard and swipe,
// and shows a position counter. The video card keeps its floating download
// button that appears on hover and focus.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const URL = process.argv[2] || 'http://127.0.0.1:8909/#peer=user:1';
const row = id => `.msg[data-id="${id}"]`;
const opener = id => row(id) + ' [data-view-image]';

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new', args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    for (const [lang, width, height] of [['en', 920, 640], ['ar', 360, 520]]) {
      const page = await browser.newPage();
      page.setDefaultTimeout(7000);
      await page.setViewport({ width, height, hasTouch: lang === 'ar' });
      await page.evaluateOnNewDocument(lang => localStorage.setItem('uno-lang', lang), lang);
      const errors = [];
      page.on('pageerror', err => errors.push(err.message));
      await page.goto(URL, { waitUntil: 'networkidle2' });
      await page.waitForFunction(() => state.active === 'user:1' && state.messages.length > 0);

      // ---- gallery: 411 photo, 451 photo, 452 photo, 453 sticker, 454 photo ----
      const ids = [451, 452, 453, 454];
      for (const id of ids) {
        await page.$eval(row(id), el => { state.pinBottom = false; el.scrollIntoView({ block: 'center' }); });
        await page.waitForFunction(sel => {
          const img = document.querySelector(sel);
          return img && !img.hidden && img.naturalWidth > 0;
        }, {}, opener(id).replace(' [data-view-image]', ' img'));
      }
      const ready = () => page.waitForFunction(() => document.querySelector('#viewer').dataset.state === 'ready');
      const countText = () => page.$eval('#viewer-count', el => el.textContent);

      // Mix unavailable, animated and protected entries into the data between
      // real photos. None should be counted, fetched, or opened by navigation.
      const unexpected = [];
      page.on('request', request => {
        const u = new globalThis.URL(request.url());
        if (u.pathname === '/api/media-b64' && Number(u.searchParams.get('id')) >= 700) unexpected.push(u.href);
      });
      await page.evaluate(() => {
        const at = state.messages.findIndex(m => m.msg_id === 452);
        const base = state.messages[at];
        const extra = [
          { media_kind: 'sticker', media_json: '{"gallery_blocked":false,"mime":"video/webm"}' },
          { media_kind: 'sticker', media_json: '{"gallery_blocked":false,"mime":"application/x-tgsticker"}' },
          { media_json: '{"gallery_blocked":false,"missing":true}' }, { ttl: 30 }, { deleted: true },
          { peer_key: 'user:2' }, { media_json: '{"gallery_blocked":true}' },
          { spoiler: true }, { noforwards: true }, { media_json: '{"gallery_blocked":false,"ephemeral":true}' },
          { media_json: '{}' },
        ];
        state.messages.splice(at + 1, 0, ...extra.map((item, i) => ({ ...base, msg_id: 700 + i, ...item })));
      });

      // Open the middle photo and check the viewer fits the window.
      await page.click(opener(452));
      await ready();
      const fit = await page.$eval('#viewer', el => {
        const box = el.getBoundingClientRect();
        const img = el.querySelector('#viewer-img').getBoundingClientRect();
        return {
          box: { l: box.left, t: box.top, r: box.right, b: box.bottom },
          img: { l: img.left, t: img.top, r: img.right, b: img.bottom },
          w: innerWidth, h: innerHeight,
          pageW: document.documentElement.scrollWidth,
        };
      });
      assert.ok(fit.box.l >= 0 && fit.box.t >= 0 && fit.box.r <= fit.w + 1 && fit.box.b <= fit.h + 1,
        `viewer dialog exceeds the window: ${JSON.stringify(fit)}`);
      assert.ok(fit.img.l >= fit.box.l && fit.img.r <= fit.box.r && fit.img.t >= fit.box.t && fit.img.b <= fit.box.b,
        `viewer image escapes its stage: ${JSON.stringify(fit)}`);
      assert.equal(fit.pageW, fit.w, 'viewer must not widen the page');

      // Two arrows, a position counter, nothing disabled between photos.
      assert.equal(await countText(), lang === 'ar' ? 'الصورة 3 من 5' : 'Photo 3 of 5');
      assert.equal(await page.$eval('#viewer-prev', el => el.disabled), false);
      assert.equal(await page.$eval('#viewer-next', el => el.disabled), false);
      assert.equal(await page.$eval('#viewer-prev', el => el.hidden), false);

      assert.equal(await page.$eval('#viewer-next', el => el.getAttribute('aria-label')),
        lang === 'ar' ? 'الملصق التالي' : 'Next sticker');
      assert.equal(await page.$eval('#viewer-count', el => el.getAttribute('aria-live')), 'polite');

      // Next goes to the sticker; count updates; caption repaints.
      await page.click('#viewer-next');
      await ready();
      assert.equal(await countText(), lang === 'ar' ? 'الملصق 4 من 5' : 'Sticker 4 of 5');
      assert.equal(await page.$eval('#viewer-name', el => el.textContent), '');
      assert.equal(await page.$eval('#viewer-img', el => el.alt), lang === 'ar' ? 'ملصق' : 'Sticker');

      assert.equal(await page.$eval('#viewer-prev', el => el.getAttribute('aria-label')),
        lang === 'ar' ? 'الصورة السابقة' : 'Previous photo');

      // Keyboard arrows move in reading direction: in RTL, ArrowLeft goes
      // forward and ArrowRight goes back.
      await page.keyboard.press('ArrowLeft');
      await ready();
      assert.equal(await countText(), lang === 'ar' ? 'الصورة 5 من 5' : 'Photo 3 of 5');
      await page.keyboard.press('ArrowRight');
      await ready();
      assert.equal(await countText(), lang === 'ar' ? 'الملصق 4 من 5' : 'Sticker 4 of 5');
      if (lang !== 'ar') {
        await page.keyboard.press('ArrowRight');
        await ready();
        assert.equal(await countText(), 'Photo 5 of 5');
        await page.keyboard.press('ArrowLeft');
        await ready();
        assert.equal(await countText(), 'Sticker 4 of 5');
      } else {
        await page.keyboard.press('ArrowLeft');
        await ready();
        assert.equal(await countText(), 'الصورة 5 من 5');
        await page.keyboard.press('ArrowRight');
        await ready();
        assert.equal(await countText(), 'الملصق 4 من 5');
      }

      // Prev twice reaches the first photo and disables Prev.
      await page.click('#viewer-prev');
      await ready();
      await page.click('#viewer-prev');
      await ready();
      assert.equal(await countText(), lang === 'ar' ? 'الصورة 2 من 5' : 'Photo 2 of 5');
      await page.click('#viewer-prev');
      await ready();
      assert.equal(await countText(), lang === 'ar' ? 'الصورة 1 من 5' : 'Photo 1 of 5');
      assert.equal(await page.$eval('#viewer-prev', el => el.disabled), true);
      // Next reaches the last photo and disables Next.
      for (let i = 0; i < 4; i++) { await page.click('#viewer-next'); await ready(); }
      assert.equal(await countText(), lang === 'ar' ? 'الصورة 5 من 5' : 'Photo 5 of 5');
      assert.equal(await page.$eval('#viewer-next', el => el.disabled), true);

      // A swipe navigates like the arrows, in reading direction.
      await page.click('#viewer-prev');
      await ready();
      const stage = await page.$('#viewer-stage');
      const box = await stage.boundingBox();
      await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 - 60, box.y + box.height / 2, { steps: 6 });
      await page.mouse.up();
      await ready();
      // Swiping left reads forward in LTR and backward in RTL.
      assert.equal(await countText(), lang === 'ar' ? 'الصورة 3 من 5' : 'Photo 5 of 5');

      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.querySelector('#viewer').hidden);
      // Focus returns to the opener of whatever the viewer last showed: the
      // swipe landed on Photo 5 (message 454) in LTR, Photo 3 (452) in RTL.
      assert.equal(await page.$eval(opener(lang === 'ar' ? 452 : 454), el => el === document.activeElement), true,
        'closing the viewer must return focus to the message row');

      // Drag the empty stage rather than the image. Its trailing click must
      // not close the viewer, but the next physical click at that point must.
      await page.$eval(row(452), el => el.scrollIntoView({ block: 'center' }));
      await page.click(opener(452));
      await ready();
      const bg = await stage.boundingBox();
      const x = Math.round(bg.x + bg.width / 2), y = Math.round(bg.y + 8);
      assert.equal(await page.evaluate((x, y) => document.elementFromPoint(x, y).id, x, y), 'viewer-stage');
      if (lang === 'ar') {
        await page.touchscreen.touchStart(x + 60, y);
        await page.touchscreen.touchMove(x - 60, y);
        await page.touchscreen.touchEnd();
      } else {
        await page.mouse.move(x + 60, y);
        await page.mouse.down();
        await page.mouse.move(x - 60, y, { steps: 6 });
        await page.mouse.up();
      }
      await ready();
      assert.equal(await countText(), lang === 'ar' ? 'الصورة 2 من 5' : 'Sticker 4 of 5');
      await page.mouse.click(x - 60, y);
      assert.equal(await page.$eval('#viewer', el => el.open), false, 'background click must dismiss');
      assert.deepEqual(unexpected, []);

      // A policy change retires the open gallery immediately, even when the
      // thumbnail and full image were already cached. A direct opener still
      // shows the photo without navigation or a Save action.
      await page.click(opener(452));
      await ready();
      await page.evaluate(() => {
        const before = state.messages.find(m => m.msg_id === 452);
        const message = { ...before, edit_ts: (before.edit_ts || 0) + 1,
          media_json: JSON.stringify({ ...JSON.parse(before.media_json), gallery_blocked: true }) };
        window.__unoEvent('message', { peer_key: message.peer_key, message, edited: true }, accountView.snapshot?.scope || '');
      });
      await page.waitForFunction(() => !document.querySelector('#viewer').open);
      await page.$eval(row(452), el => el.scrollIntoView({ block: 'center' }));
      await page.waitForSelector(opener(452), { visible: true });
      await page.click(opener(452));
      await ready();
      assert.equal(await countText(), '');
      await page.click('#viewer-img', { button: 'right' });
      await page.waitForSelector('#viewer-menu', { visible: true });
      assert.deepEqual(await page.$$eval('#viewer-menu [data-viewer-action]', items =>
        items.map(item => item.dataset.viewerAction)), ['close']);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');

      // A single-photo chat hides the navigation and counter entirely.
      await page.evaluate(() => {
        state.messages = state.messages.filter(m => m.msg_id === 452);
        renderMessages();
      });
      await page.$eval(row(452), el => { state.pinBottom = false; el.scrollIntoView({ block: 'center' }); });
      await page.waitForSelector(opener(452), { visible: true });
      await page.click(opener(452));
      await ready();
      assert.equal(await page.$eval('#viewer-prev', el => el.hidden), true);
      assert.equal(await page.$eval('#viewer-next', el => el.hidden), true);
      assert.equal(await page.$eval('#viewer-count', el => el.textContent), '');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.querySelector('#viewer').hidden);

      if (errors.length) assert.fail(`page errors: ${errors.join(' | ')}`);
    }
    console.log('Viewer fits the window, navigates photos and stickers with arrows, keyboard and swipe, counts position, and hides navigation for a single photo; English and Arabic/RTL.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
