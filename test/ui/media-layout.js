const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const { overflow } = require('./overflow');

// How media looks, not just that it is there: a photo runs to the bubble edge with
// its time on the picture, a voice note has a shape, a video has a poster and a
// length, and none of them show a content type to a person.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    for (const [width, lang] of [[1280, 'en'], [1280, 'ar'], [870, 'en'], [390, 'ar']]) {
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
        const play = m.querySelector('.play.video');
        const icon = m.querySelector('.play-ico');
        const center = icon.getBoundingClientRect();
        const duration = m.querySelector('.poster-dur').getBoundingClientRect();
        const stamp = m.querySelector('.meta').getBoundingClientRect();
        const dist = document.documentElement.dir === 'rtl' ? tile.right - duration.right : duration.left - tile.left;
        const timeDist = document.documentElement.dir === 'rtl' ? stamp.left - bubble.left : bubble.right - stamp.right;
        return {
          left: Math.round(tile.left - bubble.left), right: Math.round(bubble.right - tile.right),
          durationAtTop: Math.abs(duration.top - tile.top - 8) <= 1 && Math.abs(dist - 8) <= 1,
          durationCount: m.querySelectorAll('.poster-dur').length,
          titleCount: play.querySelectorAll('.play-title').length,
          timeCount: m.querySelectorAll('.meta').length,
          timeInFooter: stamp.top >= tile.bottom && stamp.bottom <= bubble.bottom && timeDist >= 8 && timeDist <= 13,
          controlCentered: Math.abs(center.left + center.width / 2 - tile.left - tile.width / 2) <= 1
            && Math.abs(center.top + center.height / 2 - tile.top - tile.height / 2) <= 1,
          controlName: play.getAttribute('aria-label'),
          describedBy: document.getElementById(play.getAttribute('aria-describedby'))?.textContent,
          controlColor: getComputedStyle(icon).color, controlBackground: getComputedStyle(icon).backgroundColor,
        };
      });
      assert.ok(poster.left <= 1 && poster.right <= 1, `${lang} ${width}: the video poster is inset ${poster.left}/${poster.right}px inside the bubble`);
      assert.equal(poster.durationAtTop, true, `${lang} ${width}: video details do not follow the top leading edge`);
      assert.equal(poster.durationCount, 1);
      assert.equal(poster.titleCount, 0, 'the generic title repeats the visible play control');
      assert.equal(poster.timeCount, 1);
      assert.equal(poster.timeInFooter, true, `${lang} ${width}: timestamp sits outside its own footer`);
      assert.equal(poster.controlCentered, true);
      assert.equal(poster.controlName, lang === 'ar' ? 'تشغيل الفيديو' : 'Play video');
      assert.match(poster.describedBy, /^0:02 · 18(?:\.\d+)? ?KB$/i);
      assert.equal(poster.controlColor, 'rgb(255, 255, 255)');
      assert.match(poster.controlBackground, /^rgba\(12, 16, 23,/);

      const videoCard = '.msg[data-id="412"] .play.video';
      if (width === 390) {
        let playAttempts = 0;
        await page.setRequestInterception(true);
        page.on('request', (r) => {
          if (new URL(r.url()).pathname !== '/api/play') return r.continue();
          ++playAttempts;
          return r.respond({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Media unavailable' }) });
        });
        // A video opens in the player window, so that is where its failure and
        // its retry live: one sentence, in the interface's language, and the
        // button that asks again.
        await page.focus(videoCard);
        await page.keyboard.press('Enter');
        await page.waitForSelector('#player[open]', { visible: true });
        await page.waitForFunction(() => document.querySelector('#player-error-text').textContent === 'تعذّر تشغيل الفيديو. حاول مجددًا.');
        assert.equal(await page.$eval(videoCard, (el) => el.getAttribute('aria-disabled')), null);
        await Promise.all([
          page.waitForResponse((response) => new URL(response.url()).pathname === '/api/play'),
          page.click('#player-retry'),
        ]);
        await page.waitForFunction(() => document.querySelector('#player-error-text').textContent === 'تعذّر تشغيل الفيديو. حاول مجددًا.');
        assert.equal(playAttempts, 2, 'the video can retry from the player after the first request fails');
        await page.click('#player-close');
        await page.waitForFunction(() => !document.querySelector('#player').open);
      }

      const videoCaption = await page.evaluate(() => {
        const m = state.messages.find((row) => row.msg_id === 412);
        appendMessage({ ...m, text: 'جولة في المدينة‏\nCity walk' });
        const row = document.querySelector('.msg[data-id="412"]');
        const art = row.querySelector('.poster').getBoundingClientRect();
        const caption = row.querySelector('.body');
        const bounds = caption.getBoundingClientRect();
        return { text: caption.textContent, dir: caption.dir, between: art.bottom <= bounds.top && bounds.bottom <= row.querySelector('.meta').getBoundingClientRect().top };
      });
      assert.ok(videoCaption.between, 'video caption sits between the preview and timestamp');
      assert.equal(videoCaption.dir, 'auto');
      assert.match(videoCaption.text, /City walk/);

      // A deleted mark and the superseded prefix are interface words, so they are
      // Arabic in the Arabic interface like everything else.
      const marks = await page.evaluate(() => {
        const mark = document.querySelector('.deleted-mark');
        return {
          deleted: mark?.getAttribute('aria-label') || '',
          deletedText: mark?.textContent?.trim() || '',
          deletedIcon: !!mark?.querySelector('svg'),
          superseded: document.querySelector('.superseded')?.textContent?.trim() || '',
        };
      });
      assert.ok(marks.deleted.length > 0, `${lang} ${width}: the deleted mark has no name`);
      assert.ok(marks.deletedIcon, `${lang} ${width}: the deleted mark draws no icon`);
      assert.equal(marks.deletedText, '', `${lang} ${width}: the deleted mark still shows a word`);
      if (lang === 'ar') {
        assert.ok(/[\u0600-\u06FF]/.test(marks.deleted), `ar: the deleted mark is still English: ${marks.deleted}`);
        assert.ok(/[\u0600-\u06FF]/.test(marks.superseded), `ar: the superseded prefix is still English: ${marks.superseded}`);
      }
      assert.match(video.dur, /0:02/, `${lang} ${width}: video length is not formatted as a clock`);
      assert.equal(await page.evaluate(() => mediaDuration(8045)), '2:14:05');
      // The playback probe's report carries what the window says about a mouse,
      // which is the only place that answer is real. Every key has to be there,
      // or the log line the launch gate prints says nothing usable.
      const note = await page.evaluate(() => windowMediaNote());
      for (const key of ['hover=', 'hoverNone=', 'coarse=', 'fine=']) {
        assert.ok(note.includes(key), `${lang} ${width}: the probe note is missing ${key}: ${note}`);
      }
      assert.match(note, /^ \(window hover=(yes|no) hoverNone=(yes|no) coarse=(yes|no) fine=(yes|no)\)$/, `${lang} ${width}: the probe note reads ${note}`);
      assert.equal(await page.evaluate(() => {
        const m = state.messages.find((row) => row.msg_id === 412);
        return bubbleContent({ ...m, media_json: '{"duration":8045}' }).html.includes('data-media=');
      }), false, 'no preview request when Telegram does not advertise one');
      assert.ok(!/video\//.test(video.sub), `${lang} ${width}: a video shows a content type: ${video.sub}`);
      assert.equal(video.metaDir, 'ltr', `${lang} ${width}: a time must keep its digits first`);

      assert.ok(await page.$eval('.msg[data-id="412"] .bubble', (el) => {
        const row = el.getBoundingClientRect();
        const chat = document.querySelector('#messages').getBoundingClientRect();
        return row.left >= chat.left && row.right <= chat.right;
      }), `${lang} ${width}: the video card overflows sideways`);
      if (width !== 390) {
        const rows = await overflow(page, '#messages', 2);
        assert.equal(rows.horizontal, false, `${lang} ${width}: the media rows overflow sideways: ${JSON.stringify(rows)}`);
      }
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

    // The row-anchored :has() optimization must preserve the exact visual
    // conditions from the old selectors. Exercise the real renderer with
    // dummy narrow rows, not stand-in HTML or a new relational selector.
    for (const [width, lang] of [[320, 'en'], [320, 'ar'], [390, 'en'], [390, 'ar']]) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      await page.setViewport({ width, height: 780 });
      await page.evaluateOnNewDocument(l => localStorage.setItem('uno-lang', l), lang);
      await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
      await page.waitForSelector('.msg[data-id="411"]');
      const rows = await page.evaluate(() => {
        const peer = 'user:1', ts = 1700000000;
        const m = (id, kind, info, text = '', reply = 0) => ({
          msg_id: id, peer_key: peer, sender_key: peer, ts: ts + id, text,
          media_kind: kind, media_json: JSON.stringify(info), reply_to: reply,
          entities: '', noforwards: 'allowed', out: false,
        });
        state.messages = [
          m(20001, 'voice', { duration: 22, size: 12345 }),
          m(20002, 'audio', { duration: 100, size: 23456, name: 'A long sample audio check title.flac' }),
          m(20003, 'poll', { poll: { question: 'Which remarkably long synthetic test question should we use?',
            answers: [{ option: 'AQ==', text: 'First choice' }, { option: 'Ag==', text: 'Second choice' }] } }),
          m(20004, '', {}, 'Reply to test item', 20001),
          m(20005, 'geo', { location: { lat: 22 } }),
          m(20006, 'contact', {}),
          m(20007, 'poll', {}),
          m(20008, 'unsupported', {}),
          m(20009, '', {}),
          m(20010, 'contact', { contact: { name: 'Dummy contact', phone: '+10000000000' } }),
          m(20011, 'geo', { location: { lat: 0, long: 0 } }),
          m(20012, 'file', { missing: true }),
          m(20013, '', {}, 'Ordinary plain message'),
        ];
        state.pinBottom = true;
        renderMessages(0);
        return [...document.querySelectorAll('#messages .msg')].map(row => {
          const bubble = row.querySelector('.bubble');
          const wide = !!bubble.querySelector(':scope > :is(.audio-surface,.quote,.poll-card)');
          const card = !!bubble.querySelector(':scope > :is(.missing-media,.service-card)');
          const r = getComputedStyle(row), b = getComputedStyle(bubble);
          return { id: Number(row.dataset.id), wide, card,
            rowWide: row.classList.contains('has-wide'),
            bubbleWide: bubble.classList.contains('has-wide') || bubble.classList.contains('has-quote'),
            cardMarker: bubble.classList.contains('has-card'),
            max: r.maxInlineSize, min: b.minInlineSize };
        });
      });
      assert.equal(rows.length, 13);
      for (const row of rows) {
        assert.equal(row.rowWide, row.wide, `${width}/${lang} #${row.id}: row width marker matches drawn content`);
        assert.equal(row.bubbleWide, row.wide, `${width}/${lang} #${row.id}: bubble width marker matches drawn content`);
        assert.equal(row.cardMarker, row.card, `${width}/${lang} #${row.id}: card marker matches drawn fallback`);
        assert.equal(row.max, row.wide ? '100%' : '92%', `${width}/${lang} #${row.id}: actual narrow row maximum`);
        if (row.wide) assert.equal(row.min, '0px', `${width}/${lang} #${row.id}: actual bubble can shrink`);
      }
      assert.deepEqual(rows.filter(row => row.wide).map(row => row.id), [20001, 20002, 20003, 20004]);
      assert.deepEqual(rows.filter(row => row.card).map(row => row.id), [20005, 20006, 20007, 20008, 20009, 20012]);
      console.log(`PASS ${width}/${lang}: exact audio/poll/quote width and fallback card markers (13 rows)`);
      await context.close();
    }
    console.log('PASS media layout: photos edge to edge with the time on them, a voice shape, a video poster and length, no content types, times in order in Arabic, nothing overflowing.');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error('FAIL media layout:', err && err.message ? err.message : err);
  process.exit(1);
});
