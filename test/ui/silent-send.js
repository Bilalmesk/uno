// Sending without a sound: the composer carries the mode, it stays visibly on
// until it is turned off, and every send while it is on asks the core for a
// silent message. Without the flag the message is an ordinary one, which is
// what the second half of each language asserts.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    for (const [lang, width, height] of [['en', 1100, 720], ['ar', 360, 540]]) {
      const page = await browser.newPage();
      page.setDefaultTimeout(6000);
      await page.setViewport({ width, height });
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.evaluateOnNewDocument((language) => {
        localStorage.setItem('uno-lang', language);
        const original = window.fetch;
        window.sent = [];
        window.fetch = (path, options) => {
          const url = new URL(path, location.href);
          if (url.pathname !== '/api/send') return original(path, options);
          window.sent.push(JSON.parse(options?.body || '{}'));
          return original(path, options);
        };
      }, lang);
      await page.goto(process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1', { waitUntil: 'networkidle2' });
      await page.waitForSelector('.msg');

      const pressed = () => page.$eval('#btn-silent', (el) => el.getAttribute('aria-pressed'));
      const title = () => page.$eval('#btn-silent', (el) => el.getAttribute('title'));
      const sends = () => page.evaluate(() => window.sent.length);
      const lastSend = () => page.evaluate(() => window.sent[window.sent.length - 1] || null);
      const say = async (text) => {
        const before = await sends();
        await page.click('#composer');
        await page.type('#composer', text);
        await page.click('#btn-send');
        await page.waitForFunction((n) => window.sent.length > n, {}, before);
      };

      const silentLabel = lang === 'ar' ? 'أرسل دون صوت' : 'Send without sound';
      const sendingLabel = lang === 'ar' ? 'يُرسل دون صوت' : 'Sending without sound';

      // The mode starts off, so an ordinary message says nothing about it.
      assert.equal(await pressed(), 'false', 'the silent mode starts off');
      assert.equal(await title(), silentLabel);
      await say('ordinary one');
      assert.equal((await lastSend()).silent, false, 'a message sent with the mode off is not silent');

      // Turned on, it stays on and every send carries the flag.
      await page.click('#btn-silent');
      assert.equal(await pressed(), 'true', 'the button shows the mode is on');
      assert.equal(await title(), sendingLabel, 'the label says what the next send will do');
      await say('quiet one');
      assert.equal((await lastSend()).silent, true, 'a silent send asks the core for a silent message');
      await say('quiet two');
      assert.equal((await lastSend()).silent, true, 'the mode survives a send instead of resetting quietly');

      // A retry of a silent message is still silent, and an ordinary one is not.
      await page.evaluate(() => {
        state.messages.push({
          peer_key: state.active, msg_id: -1, sender_key: '', ts: 1700000000, text: 'retry me',
          out: true, silent: true, media_kind: '', media_json: '', failed: true,
        });
        renderMessages();
      });
      const beforeRetry = await sends();
      await page.evaluate(() => retrySend(-1));
      await page.waitForFunction((n) => window.sent.length > n, {}, beforeRetry);
      assert.equal((await lastSend()).silent, true, 'a retried silent message stays silent');

      // Off again, and the flag goes with it.
      await page.click('#btn-silent');
      assert.equal(await pressed(), 'false');
      assert.equal(await title(), silentLabel);
      await say('ordinary two');
      assert.equal((await lastSend()).silent, false, 'turning the mode off stops the flag');

      assert.deepEqual(errors, [], `no page errors in ${lang}`);
    }
    console.log('Silent send: the composer mode, its label, a sticky send, a retried silent message and turning it off passed in English and Arabic/RTL.');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exit(1); });
