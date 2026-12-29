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
        // Chosen, not defaulted, so the one-time move of the old default stays out of it.
        localStorage.setItem('uno-theme', theme);
        localStorage.setItem('uno-theme-followed-default', '1');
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
        if (url.searchParams.has('thumb')) {
          thumbs.push(id);
          if ([909, 910, 912, 913].includes(id)) { held.set(id, req); return; }
          if (id === 901) assert.equal(url.searchParams.get('rev'), 'photo-901');
          if (id === 908 && thumbs.filter(x => x === id).length === 1) return req.respond(json(tiny));
          return req.continue();
        }
        assert.equal(req.method(), 'GET');
        assert.equal(url.searchParams.get('peer'), 'user:1');
        full.push(id);
        if (id === 901) assert.equal(url.searchParams.get('rev'), 'photo-901');
        if (id === 905) return req.respond(busy);
        if (id === 901 && full.filter(x => x === id).length === 1) { held.set(id, req); return; }
        if (id === 903 || id === 906) { held.set(id, req); return; }
        if (id === 904) return req.continue(); // The stock stub returns a different 320px-wide valid PNG.
        return req.respond(json(tiny));
      });
      // Allow cold app startup its own budget. Keep viewer waits at seven seconds.
      await page.goto(url, { waitUntil: 'networkidle2', timeout: 30000 });
      await page.waitForFunction(() => state.active === 'user:1' && state.messages.length > 0);
      // Ensure the compact caption actually overflows even with a narrow Arabic font.
      const caption = lang === 'ar' ? 'هذه صورة للاختبار وتبقى عبارتها قابلة للقراءة. '.repeat(24) :
        'A longer caption stays readable in the viewer; the status never replaces it. '.repeat(5);
      await page.evaluate(caption => {
        const message = (msg_id, text, extra = {}) => ({
          sender_key: 'user:1', peer_key: 'user:1', msg_id, ts: 1700000000 + msg_id,
          text, media_kind: 'photo', media_json: '{"w":320,"h":200}', ...extra,
        });
        state.messages = [message(901, caption, { photo_revision: 'photo-901' }), message(903, 'A pending image'),
          message(904, 'The second image'), message(905, 'TTL', { ttl: 20 }), message(906, 'Removed image'),
          message(907, 'Closed while queued')];
        state.hasMore = false;
        state.pinBottom = true;
        renderMessages();
      }, caption);
      const scrollReady = async id => {
        const source = row(id) + ' img[data-media]';
        await page.waitForSelector(row(id) + ' .inline-preview');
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
      const thumb = await page.$eval(firstPhoto, el => el.getAttribute('src'));
      const previewBefore = await page.$eval('#viewer-img', el => ({
        src: el.getAttribute('src'), hidden: el.hidden, width: el.offsetWidth, height: el.offsetHeight,
      }));
      assert.equal(previewBefore.src, thumb, 'the exact visible thumbnail paints before the original');
      assert.equal(previewBefore.hidden, false);
      assert.equal(await page.evaluate(() => viewerMenuModel()?.actions.includes('save')), false);
      const pendingDeadline = Date.now() + 3000;
      while (!held.has(901) && Date.now() < pendingDeadline) await new Promise(resolve => setTimeout(resolve, 20));
      assert.ok(held.has(901), 'the original was held at the network');
      await held.get(901).respond(busy);
      held.delete(901);
      await page.waitForFunction(() => document.querySelector('#viewer').dataset.state === 'failed')
        .catch(async err => {
          assert.fail(`Full image failure left the viewer blank: ${JSON.stringify({ full,
            status: await page.$eval('#viewer', el => ({ image: el.querySelector('img').getAttribute('src'),
              retry: !!el.querySelector('#viewer-retry'), visible: !el.hidden })) })}; ${err.message}`);
        });
      assert.equal(await page.$eval('#viewer-img', el => !el.hidden && el.getAttribute('src')), thumb);
      assert.equal(await page.evaluate(() => viewerMenuModel()?.actions.includes('save')), false);
      assert.equal(await page.$eval('#viewer-status', el => el.textContent), lang === 'ar'
        ? 'الصورة بالحجم الكامل غير متاحة' : 'Full image unavailable');
      // The wait's name must not outlive the wait: a status still called
      // "Loading full image…" over a picture that has failed is what a screen
      // reader announces, and it contradicts the sentence on the screen.
      const failedStatus = await page.$eval('#viewer-status', el => ({
        label: el.getAttribute('aria-label') || '',
        shapeLabel: (el.querySelector('.waiting-shape') || { getAttribute: () => '' }).getAttribute('aria-label') || '',
        role: el.getAttribute('role') || '',
        shape: Boolean(el.querySelector('.waiting-shape')),
      }));
      assert.equal(failedStatus.label, '', `the failed status carries no loading name: ${JSON.stringify(failedStatus)}`);
      assert.equal(failedStatus.shapeLabel, '', 'and no loading shape is left behind');
      assert.equal(failedStatus.shape, false, 'the shape is gone with the wait');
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
      await page.waitForFunction(() => document.querySelector('#viewer-img').naturalWidth === 1);
      const originalAfter = await page.$eval('#viewer-img', el => ({
        src: el.getAttribute('src'), width: el.offsetWidth, height: el.offsetHeight,
      }));
      assert.equal(originalAfter.src, 'data:image/png;base64,' + tiny.data, 'the decoded original replaces the thumbnail');
      assert.deepEqual([originalAfter.width, originalAfter.height], [previewBefore.width, previewBefore.height]);
      assert.equal(await page.evaluate(() => viewerMenuModel()?.actions.includes('save')), true);
      assert.deepEqual(full, [901, 901]);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'viewer-close');
      await page.keyboard.press('Escape');
      assert.equal(await page.$eval(opener(901), el => el === document.activeElement), true);

      await scrollReady(903);
      await page.focus(opener(903));
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelector('#viewer').dataset.state === 'loading');
      // A wait is a shape, not a sentence: the words stay for screen readers.
      const waiting = await page.$eval('#viewer-status', el => ({
        shape: Boolean(el.querySelector('.waiting-shape')),
        label: (el.querySelector('.waiting-shape') || el).getAttribute('aria-label') || '',
        text: el.textContent.trim(),
        status: el.getAttribute('role') || '',
      }));
      assert.equal(waiting.shape, true, 'the viewer shows a waiting shape, not words: ' + JSON.stringify(waiting));
      assert.equal(waiting.text, '', 'and no sentence is drawn');
      assert.equal(waiting.label, lang === 'ar' ? 'جارٍ تحميل الصورة بالحجم الكامل…' : 'Loading full image…',
        'the sentence is still there for a screen reader');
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
      // In both cases two actual requests hold the slots, with a thumbnail
      // waiting before the user opens the viewer. Only the viewer's lifetime differs.
      const requestFor = (...ids) => page.waitForRequest(req => {
        const url = new URL(req.url());
        return url.pathname === '/api/media-b64' && ids.includes(Number(url.searchParams.get('id')));
      });
      for (const close of [true, false]) {
        const first = close ? 912 : 909;
        const queued = first + 2;
        await page.waitForFunction(() => mediaRequests === 0);
        const started = Promise.all([requestFor(first), requestFor(first + 1)]);
        await page.evaluate(start => {
          for (const id of [start, start + 1, start + 2]) {
            void mediaSrc(viewerMediaPath('user:1', id, true), false, null, chatMenuScope());
          }
        }, first);
        await started;
        await page.click(opener(907));
        await page.waitForFunction(() => mediaQueue.some(entry => entry.path.endsWith('&id=907')));
        assert.equal(await page.evaluate(() => mediaRequests), 2);
        assert.equal(full.includes(907) || thumbs.includes(queued), false);
        if (close) await page.keyboard.press('Escape');
        const next = requestFor(907, queued);
        await held.get(first).respond(json(tiny));
        assert.equal(new URL((await next).url()).searchParams.get('id'), String(close ? queued : 907),
          'only an open photo precedes the queued thumbnail');
        await held.get(first + 1).respond(json(tiny));
        await page.waitForFunction(() => mediaRequests === 0);
        assert.equal(thumbs.filter(id => id === queued).length, 1, 'the queued thumbnail still runs once');
        if (close) {
          assert.equal(await page.evaluate(() => ![...mediaCache.keys()].some(p => p.endsWith('&id=907'))), true);
          assert.deepEqual(full, [901, 901, 903, 904, 905, 906], 'a closed viewer does not dispatch queued full image GETs');
        } else {
          await page.waitForFunction(() => document.querySelector('#viewer').dataset.state === 'ready');
          assert.equal(full.filter(id => id === 907).length, 1);
          await page.keyboard.press('Escape');
        }
      }
      const isolated = await page.evaluate(async () => {
        const path = viewerMediaPath('user:1', 908, true, 'rev-908');
        const previous = accountView.snapshot;
        const scope = chatMenuScope();
        const before = await mediaSrc(path, false, null, scope);
        accountView.snapshot = { ...previous, scope: scope + '-other-photo-fixture' };
        try {
          const after = await mediaSrc(path, false, null, chatMenuScope());
          return Boolean(before && after && before !== after);
        } finally { accountView.snapshot = previous; }
      });
      assert.equal(isolated, true, 'identical paths fetch their own bytes in a different profile scope');
      assert.equal(thumbs.filter(x => x === 908).length, 2);
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log('Full image retry, keyboard/focus, compact RTL, TTL, and stale response rejection passed.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
