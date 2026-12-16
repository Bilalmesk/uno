const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.goto(process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');

    await page.evaluate(() => {
      window.previewAttempts = 0;
      const send = window.fetch.bind(window);
      window.fetch = (url, init) => {
        const path = new URL(url, location.href);
        if (path.pathname === '/api/media-b64' && path.searchParams.get('id') === '901') {
          window.previewAttempts++;
          if (window.previewAttempts === 1) return Promise.resolve(Response.json({ error: 'Busy' }, { status: 503 }));
          if (window.previewAttempts === 2) return Promise.resolve(Response.json({ mime: 'image/png', data: 'ZmFrZQ==' }));
        }
        return send(url, init);
      };
      const msg = (msg_id, fields) => ({
        peer_key: 'user:1', sender_key: 'user:1', msg_id, ts: 1700000000,
        text: '', media_kind: '', ...fields,
      });
      state.messages = [
        msg(901, { media_kind: 'photo', text: 'Kept caption' }),
        msg(902, { text: ' \u200b ' }),
        msg(903, { media_kind: 'file', media_json: '{"name":"example.apk","mime":"application/vnd.android.package-archive","size":1024}' }),
        msg(904, { media_kind: 'unsupported', media_json: 'null' }),
      ];
      state.pinBottom = true;
      renderMessages();
    });

    const photo = '.msg[data-id="901"]';
    await page.waitForSelector(photo + ' [data-state="failed"]');
    let preview = await page.$eval(photo, (el) => ({
      text: el.textContent,
      visible: !el.querySelector('[data-retry-media]').hidden,
      hiddenImage: el.querySelector('img[data-media]').hidden,
    }));
    assert.match(preview.text, /Preview unavailable/);
    assert.match(preview.text, /Kept caption/);
    assert.equal(preview.visible, true);
    assert.equal(preview.hiddenImage, true);
    await page.click(photo + ' [data-retry-media]');
    await page.waitForFunction(() =>
      window.previewAttempts === 2 && document.querySelector('.msg[data-id="901"] [data-state="failed"]'));
    await page.click(photo + ' [data-retry-media]');
    await page.waitForFunction(() => document.querySelector('.msg[data-id="901"] img[data-media]')?.naturalWidth > 0);
    preview = await page.$eval(photo, (el) => ({
      fallbackHidden: el.querySelector('.inline-preview-fallback').hidden,
      visible: !el.querySelector('img[data-media]').hidden,
    }));
    assert.deepEqual(preview, { fallbackHidden: true, visible: true });
    assert.equal(await page.evaluate(() => window.previewAttempts), 3);
    // A message Telegram sent without its content names that, rather than a
    // line that tells nobody which side lost it.
    assert.match(await page.$eval('.msg[data-id="902"]', el => el.textContent), /without its content/);
    const apk = await page.$eval('.msg[data-id="903"]', el => el.textContent);
    assert.match(apk, /example\.apk/);
    assert.match(apk, /APK/);
    assert.doesNotMatch(apk, /application\//);
    // Telegram did send this one and Uno cannot draw it: the card has to say
    // that, not that Telegram withheld it.
    const unsupported = await page.$eval('.msg[data-id="904"]', el => el.textContent);
    assert.match(unsupported, /cannot show this kind of message yet/);
    assert.doesNotMatch(unsupported, /without its|without the/i);
    console.log('Transient fetch and decode failures are retryable; blank and unsupported bubbles stay readable.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
