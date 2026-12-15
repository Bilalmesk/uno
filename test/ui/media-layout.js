const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// How media looks, not just that it is there: a photo runs to the bubble edge with
// its time on the picture, a voice note has a shape, a video has a poster and a
// length, and none of them show a content type to a person.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    for (const [width, lang] of [[1280, 'en'], [1280, 'ar'], [870, 'en']]) {
      const page = await browser.newPage();
      const requests = [];
      page.on('request', (r) => requests.push(new URL(r.url())));
      await page.setViewport({ width, height: 900 });
      await page.evaluateOnNewDocument(l => localStorage.setItem('uno-lang', l), lang);
      await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
      await page.waitForSelector('.msg[data-id="411"]');
      await new Promise(r => setTimeout(r, 700));

      const photo = await page.evaluate(() => {
        const m = document.querySelector('.msg[data-id="411"]');
        const bubble = m.querySelector('.bubble');
        const img = m.querySelector('img');
        const meta = m.querySelector('.meta');
        const bb = bubble.getBoundingClientRect(), ib = img.getBoundingClientRect(), mb = meta.getBoundingClientRect();
        return {
          padLeft: Math.round(ib.left - bb.left), padRight: Math.round(bb.right - ib.right),
          strip: Math.round(bb.bottom - ib.bottom),
          metaOnImage: mb.top >= ib.top && mb.bottom <= ib.bottom,
          ratio: Math.round((ib.width / ib.height) * 100) / 100,
        };
      });
      // The bubble's own 1px border is the only thing between the picture and the
      // edge; anything more is padding that makes a photo look framed.
      assert.ok(photo.padLeft <= 1 && photo.padRight <= 1, `${lang} ${width}: the photo is inset ${photo.padLeft}/${photo.padRight}px inside the bubble`);
      assert.ok(photo.strip <= 2, `${lang} ${width}: a ${photo.strip}px strip sits under the photo`);
      assert.equal(photo.metaOnImage, true, `${lang} ${width}: the time is not on the picture`);
      assert.ok(Math.abs(photo.ratio - 1.6) < 0.05, `${lang} ${width}: aspect ratio changed to ${photo.ratio}`);

      // Nothing is drawn on the picture: the action row lives in the message
      // menu, and the button that opens it sits beside the bubble, not on it.
      const chrome = await page.evaluate(() => {
        const m = document.querySelector('.msg[data-id="411"]');
        const img = m.querySelector('img').getBoundingClientRect();
        const more = m.querySelector('.msg-more');
        const mb = more && more.getBoundingClientRect();
        const overlap = mb ? !(mb.right <= img.left || mb.left >= img.right || mb.bottom <= img.top || mb.top >= img.bottom) : null;
        return { actions: !!m.querySelector('.msg-actions'), more: !!more, overlap };
      });
      assert.equal(chrome.actions, false, `${lang} ${width}: a photo still carries the action row inside its bubble`);
      assert.equal(chrome.more, true, `${lang} ${width}: a photo has no menu button`);
      assert.equal(chrome.overlap, false, `${lang} ${width}: the menu button sits on the picture`);
      if (width === 1280) {
        // The picture is kept for a human to look at, so make sure the folder
        // exists on a bare runner before writing into it.
        require('node:fs').mkdirSync('/tmp/shots', { recursive: true });
        await (await page.$('.msg[data-id="411"]')).screenshot({ path: `/tmp/shots/photo-menu-${lang}.png` });
      }

      const voice = await page.evaluate(() => {
        const m = document.querySelector('.msg[data-id="413"]');
        return {
          bars: m.querySelectorAll('.wave i').length,
          sub: m.querySelector('.play-sub')?.textContent || '',
          subDir: getComputedStyle(m.querySelector('.play-sub')).direction,
          icoSvg: !!m.querySelector('.play-ico svg'),
        };
      });
      assert.ok(voice.bars >= 12, `${lang} ${width}: a voice note has no shape (${voice.bars} bars)`);
      assert.equal(voice.icoSvg, true, `${lang} ${width}: the voice play control is not drawn as a shape`);
      assert.ok(!/audio\//.test(voice.sub), `${lang} ${width}: a voice note shows a content type: ${voice.sub}`);
      assert.equal(voice.subDir, 'ltr', `${lang} ${width}: a size and a length must not be reordered by the Arabic layout`);

      const video = await page.evaluate(() => {
        const m = document.querySelector('.msg[data-id="412"]');
        return {
          poster: !!m.querySelector('.poster'),
          dur: m.querySelector('.poster-dur')?.textContent || '',
          sub: m.querySelector('.play-sub')?.textContent || '',
          metaDir: getComputedStyle(m.querySelector('.meta')).direction,
        };
      });
      assert.equal(video.poster, true, `${lang} ${width}: a video has no poster`);
      await page.waitForFunction(() => {
        const img = document.querySelector('.msg[data-id="412"] .poster img');
        return img && !img.hidden && img.naturalWidth > 0;
      });
      assert.ok(requests.some((url) => url.pathname === '/api/media-b64' &&
        url.searchParams.get('id') === '412' && url.searchParams.get('thumb') === '1'));
      assert.ok(!requests.some((url) => url.pathname === '/api/play'), 'showing a thumbnail must not start playback');
      // The poster must run to the bubble edge in both directions, the way a photo
      // does; in Arabic it used to keep the bubble's padding and look inset.
      const poster = await page.evaluate(() => {
        const m = document.querySelector('.msg[data-id="412"]');
        const bubble = m.querySelector('.bubble').getBoundingClientRect();
        const tile = m.querySelector('.poster').getBoundingClientRect();
        return { left: Math.round(tile.left - bubble.left), right: Math.round(bubble.right - tile.right) };
      });
      assert.ok(poster.left <= 1 && poster.right <= 1, `${lang} ${width}: the video poster is inset ${poster.left}/${poster.right}px inside the bubble`);
      // A deleted mark and the superseded prefix are interface words, so they are
      // Arabic in the Arabic interface like everything else.
      const marks = await page.evaluate(() => ({
        deleted: document.querySelector('.deleted-mark')?.textContent || '',
        superseded: document.querySelector('.superseded')?.textContent?.trim() || '',
      }));
      assert.ok(marks.deleted.length > 0, `${lang} ${width}: the deleted mark is missing`);
      if (lang === 'ar') {
        assert.ok(/[\u0600-\u06FF]/.test(marks.deleted), `ar: the deleted mark is still English: ${marks.deleted}`);
        assert.ok(/[\u0600-\u06FF]/.test(marks.superseded), `ar: the superseded prefix is still English: ${marks.superseded}`);
      }
      assert.match(video.dur, /0:02/, `${lang} ${width}: video length is not formatted as a clock`);
      assert.equal(await page.evaluate(() => mediaDuration(8045)), '2:14:05');
      assert.equal(await page.evaluate(() => {
        const m = state.messages.find((row) => row.msg_id === 412);
        return bubbleContent({ ...m, media_json: '{"duration":8045}' }).includes('data-media=');
      }), false, 'no preview request when Telegram does not advertise one');
      assert.ok(!/video\//.test(video.sub), `${lang} ${width}: a video shows a content type: ${video.sub}`);
      assert.equal(video.metaDir, 'ltr', `${lang} ${width}: a time must keep its digits first`);

      assert.equal(await page.$eval('#messages', el => el.scrollWidth <= el.clientWidth + 2), true, `${lang} ${width}: the media rows overflow sideways`);
      const caption = await page.evaluate(() => {
        document.documentElement.setAttribute('data-wide-messages', '');
        const photo = state.messages.find(m => m.msg_id === 411);
        appendMessage({ ...photo, text: 'Botanical exhibit\n' + 'أوقات الزيارة من العاشرة صباحًا إلى السادسة مساءً. '.repeat(12) });
        const bubble = document.querySelector('.msg[data-id="411"] .bubble');
        const body = bubble.querySelector('.body');
        return { w: bubble.getBoundingClientRect().width, dir: body.dir, text: body.textContent };
      });
      assert.ok(caption.w <= 385, 'a long caption should not make the portrait card fill the whole chat');
      assert.equal(caption.dir, 'auto');
      assert.match(caption.text, /أوقات الزيارة/);
      await page.close();
    }
    console.log('Media layout: photos edge to edge with the time on them, a voice shape, a video poster and length, no content types, times in order in Arabic, nothing overflowing.');
  } finally {
    await browser.close();
  }
})();
