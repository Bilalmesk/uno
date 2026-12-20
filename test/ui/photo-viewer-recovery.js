const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const tiny = { mime: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB1sAAAAASUVORK5CYII=' };
const busy = { status: 503, contentType: 'application/json', body: '{"error":"Synthetic pipe failure"}' };
const json = data => ({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
const row = id => `.msg[data-id="${id}"]`;
const opener = id => row(id) + ' [data-view-image]';
const url = process.argv[2] || 'http://127.0.0.1:8907/#peer=user:1';

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new', args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    for (const [lang, theme, width, height] of [['en', 'telegram-light', 920, 640], ['ar', 'telegram-dark', 350, 520]]) {
      const page = await browser.newPage();
      page.setDefaultTimeout(7000);
      await page.setViewport({ width, height });
      await page.evaluateOnNewDocument((lang, theme) => {
        localStorage.setItem('uno-lang', lang);
        localStorage.setItem('uno-theme', theme);
      }, lang, theme);
      const full = [];
      const thumbs = [];
      const errors = [];
      const held = new Map();
      page.on('pageerror', err => errors.push(err.message));
      await page.setRequestInterception(true);
      page.on('request', req => {
        const url = new URL(req.url());
        const id = Number(url.searchParams.get('id'));
        if (url.pathname !== '/api/media-b64' || id < 901) return req.continue();
        if (url.searchParams.has('thumb')) { thumbs.push(id); return req.continue(); }
        assert.equal(req.method(), 'GET');
        assert.equal(url.searchParams.get('peer'), 'user:1');
        full.push(id);
        if ((id === 901 && full.filter(x => x === id).length === 1) || id === 905) return req.respond(busy);
        if (id === 903 || id === 906 || id === 908) { held.set(id, req); return; }
        if (id === 904) return req.continue(); // The stock stub returns a different 320px-wide valid PNG.
        return req.respond(json(tiny));
      });
      await page.goto(url, { waitUntil: 'networkidle2' });
      await page.waitForFunction(() => state.active === 'user:1' && state.messages.length > 0);
      // Ensure the compact caption actually overflows even with a narrow Arabic font.
      const caption = lang === 'ar' ? 'هذه صورة للاختبار وتبقى عبارتها قابلة للقراءة. '.repeat(24) :
        'A longer caption stays readable in the viewer; the status never replaces it. '.repeat(5);
      await page.evaluate(caption => {
        const message = (msg_id, text, extra = {}) => ({
          sender_key: 'user:1', peer_key: 'user:1', msg_id, ts: 1700000000 + msg_id,
          text, media_kind: 'photo', media_json: '{"w":320,"h":200}', ...extra,
        });
        state.messages = [message(901, caption), message(903, 'A pending image'),
          message(904, 'The second image'), message(905, 'TTL', { ttl: 20 }), message(906, 'Removed image'),
          message(907, 'Closed while queued'), message(908, 'A held original')];
        state.hasMore = false;
        state.pinBottom = true;
        renderMessages();
      }, caption);
      const scrollReady = async id => {
        const source = row(id) + ' img[data-media]';
        await page.$eval(row(id) + ' .inline-preview', el => {
          state.pinBottom = false;
          el.scrollIntoView({ block: 'center' });
        });
        await page.waitForFunction(sel => document.querySelector(sel)?.naturalWidth > 0, {}, source)
          .catch(async (err) => {
            throw new Error(`${lang} thumbnail ${id}: ${JSON.stringify({ thumbs, errors, info: await page.$eval(source, el =>
              ({ state: el.closest('.inline-preview').dataset.state, rect: el.getBoundingClientRect().toJSON(),
                history: document.querySelector('#messages').getBoundingClientRect().toJSON() })).catch(() => null) })}`,
              { cause: err });
          });
        return source;
      };
      const firstPhoto = await scrollReady(901);
      assert.deepEqual(full, [], 'loading thumbnails must not prefetch original photos');
      await page.click(firstPhoto);
      await page.waitForFunction(() => !document.querySelector('#viewer').hidden);
      // This fails on released Uno: the same 503 leaves the overlay blank, with no way to retry.
      await page.waitForFunction(() => document.querySelector('#viewer').dataset.state === 'failed')
        .catch(async err => {
          assert.fail(`Full image failure left the viewer blank: ${JSON.stringify({ full,
            status: await page.$eval('#viewer', el => ({ image: el.querySelector('img').getAttribute('src'),
              retry: !!el.querySelector('#viewer-retry'), visible: !el.hidden })) })}; ${err.message}`);
        });
      // A failed original does not take the picture away again. The preview the
      // chat already decoded stays on screen and the label and the retry sit
      // over it, instead of a blank frame where the photo was.
      const failedImage = await page.$eval('#viewer-img', el =>
        ({ hidden: el.hidden, src: el.getAttribute('src') || '' }));
      assert.equal(failedImage.hidden, false, 'a failed original must not blank the photo that is already on screen');
      assert.ok(failedImage.src.startsWith('data:image/'), 'the preview must stay up: ' + JSON.stringify(failedImage));
      assert.equal(await page.$eval('#viewer-status', el => el.textContent), lang === 'ar'
        ? 'الصورة بالحجم الكامل غير متاحة' : 'Full image unavailable');
      assert.equal(await page.$eval('#viewer-name', el => el.textContent), caption);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'viewer-close');
      const geometry = await page.$eval('#viewer', el => {
        const caption = el.querySelector('#viewer-name');
        const button = el.querySelector('#viewer-retry');
        return {
          caption: caption.getBoundingClientRect().toJSON(),
          retry: button.getBoundingClientRect().toJSON(),
          direction: getComputedStyle(el).direction, width: innerWidth, height: innerHeight,
          rootWidth: document.documentElement.scrollWidth,
          captionScroll: caption.scrollHeight, captionClient: caption.clientHeight,
        };
      });
      assert.equal(geometry.direction, lang === 'ar' ? 'rtl' : 'ltr');
      for (const item of ['caption', 'retry']) {
        const r = geometry[item];
        assert.ok(r.left >= 0 && r.right <= geometry.width && r.top >= 0 &&
          r.bottom <= geometry.height && r.height > 0, item + ' is outside the viewport: ' + JSON.stringify(r));
      }
      if (lang === 'ar') {
        assert.ok(geometry.captionScroll > geometry.captionClient,
          'compact RTL caption must scroll: ' + JSON.stringify(geometry));
      }
      assert.equal(geometry.rootWidth, geometry.width, 'viewer must not widen the page');
      await page.$eval('#viewer-retry', el => el.click());
      assert.deepEqual(full, [901], 'untrusted or automatic retries must not fire');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'viewer-retry');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelector('#viewer').dataset.state === 'ready');
      assert.deepEqual(full, [901, 901]);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'viewer-close');
      await page.keyboard.press('Escape');
      assert.equal(await page.$eval(opener(901), el => el === document.activeElement), true);

      await scrollReady(903);
      await page.focus(opener(903));
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelector('#viewer').dataset.state === 'loading');
      // The photo opens on the preview it already has, and nothing says
      // "loading" while that preview is up: the label is held back.
      const pendingImage = await page.$eval('#viewer-img', el =>
        ({ hidden: el.hidden, src: el.getAttribute('src') || '' }));
      assert.equal(pendingImage.hidden, false, 'the photo must open on the preview instead of a blank frame');
      assert.ok(pendingImage.src.startsWith('data:image/'), 'the open photo is the decoded preview: ' + JSON.stringify(pendingImage));
      assert.equal(await page.$eval('#viewer-status', el => el.textContent), '',
        'a preview on screen needs no loading label');
      await page.keyboard.press('Escape');
      assert.equal(await page.$eval(opener(903), el => el === document.activeElement), true);
      await scrollReady(904);
      await page.focus(opener(904));
      await page.keyboard.press('Space');
      await page.waitForFunction(() => document.querySelector('#viewer-img').naturalWidth === 320);
      assert.ok(held.has(903), 'the older full response was truly pending');
      await held.get(903).respond(json(tiny));
      held.delete(903);
      await page.waitForFunction(() => [...mediaCache.entries()].some(([p, entry]) =>
        p.endsWith('&id=903') && entry.until === Infinity));
      assert.equal(await page.$eval('#viewer-img', el => el.naturalWidth), 320, 'late bytes cannot replace the current image');
      assert.equal(await page.$eval('#viewer-name', el => el.textContent), 'The second image');
      await page.keyboard.press('Escape');

      // Click the middle of the X, not just the padding around the icon.
      await page.click(opener(904));
      await page.waitForFunction(() => document.querySelector('#viewer').dataset.state === 'ready');
      await page.click('#viewer-close');
      assert.equal(await page.$eval('#viewer', el => el.hidden && !el.open), true, 'clicking the X closes the viewer');
      assert.equal(await page.$eval(opener(904), el => el === document.activeElement), true);

      await scrollReady(905);
      await page.click(opener(905));
      await page.waitForFunction(() => document.querySelector('#viewer').dataset.state === 'failed');
      assert.equal(await page.$eval('#viewer-retry', el => el.hidden), true, 'retry does not widen TTL access');
      await page.keyboard.press('Escape');

      await scrollReady(906);
      await page.click(opener(906));
      await page.waitForFunction(() => document.querySelector('#viewer').dataset.state === 'loading');
      await page.evaluate(() => handleEvent('message_gone', { peer_key: 'user:1', msg_id: 906 }));
      await page.waitForFunction(() => document.querySelector('#viewer').hidden);
      assert.ok(held.has(906));
      await held.get(906).respond(json(tiny));
      held.delete(906);
      await page.waitForFunction(() => [...mediaCache.entries()].some(([p, entry]) =>
        p.endsWith('&id=906') && entry.until === Infinity));
      assert.equal(await page.$eval('#viewer-img', el => el.hidden && !el.getAttribute('src')), true);
      await scrollReady(907);
      // Hold two media slots so this full-size GET cannot be issued yet.
      await page.waitForFunction(() => mediaRequests === 0);
      await page.evaluate(() => { mediaRequests = 2; });
      await page.click(opener(907));
      await page.waitForFunction(() => mediaQueue.some(entry => entry.path.endsWith('&id=907')));
      await page.keyboard.press('Escape');
      await page.evaluate(() => { mediaRequests = 0; drainMediaQueue(); });
      assert.equal(await page.evaluate(() => ![...mediaCache.keys()].some(p => p.endsWith('&id=907'))), true);
      assert.deepEqual(full, [901, 901, 903, 904, 905, 906], 'a closed viewer does not dispatch queued full image GETs');
      // A held original: the preview is what the person sees, and the sharper
      // copy replaces it in place when the bytes arrive - no blank frame, no
      // second click, no change of what is open.
      await scrollReady(908);
      await page.click(opener(908));
      await page.waitForFunction(() => document.querySelector('#viewer').dataset.state === 'loading');
      assert.ok(held.has(908), 'the original was truly pending');
      assert.equal(await page.$eval('#viewer-img', el => el.naturalWidth), 320,
        'the preview is on screen while the original is still on its way');
      await held.get(908).respond(json(tiny));
      held.delete(908);
      await page.waitForFunction(() => document.querySelector('#viewer').dataset.state === 'ready');
      assert.equal(await page.$eval('#viewer-img', el => el.naturalWidth), 1,
        'the original must replace the preview in place');
      assert.equal(await page.$eval('#viewer-status', el => el.textContent), '');
      assert.equal(await page.$eval('#viewer-name', el => el.textContent), 'A held original');
      await page.keyboard.press('Escape');
      assert.deepEqual(full, [901, 901, 903, 904, 905, 906, 908], 'no original is fetched that was not opened');
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log('Full image retry, keyboard/focus, compact RTL, TTL, and stale response rejection passed.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
