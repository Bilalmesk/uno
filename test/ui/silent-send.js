// Sending without a sound: the composer carries the mode, it stays visibly on
// until it is turned off, and every send while it is on asks the core for a
// silent message. Without the flag the message is an ordinary one, which is
// what the second half of each language asserts.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

(async () => {
  // A real file for the attachment half, so the send goes through the same
  // review and upload path a person uses.
  const file = path.join(os.tmpdir(), 'silent-send.txt');
  fs.writeFileSync(file, 'a file sent without a sound');
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    for (const [lang, width, height] of [['en', 1100, 720], ['ar', 360, 540]]) {
      // Each language starts with a fresh profile. Reloads within a case
      // deliberately keep that profile's visibility and delivery choices.
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(6000);
      await page.setViewport({ width, height });
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.evaluateOnNewDocument((language) => {
        localStorage.setItem('uno-lang', language);
        const original = window.fetch;
        window.sent = [];
        window.uploads = [];
        window.fetch = (path, options) => {
          const url = new URL(path, location.href);
          if (url.pathname === '/api/send') window.sent.push(JSON.parse(options?.body || '{}'));
          else if (url.pathname === '/api/upload' && options?.body instanceof FormData) {
            window.uploads.push({ silent: options.body.get('silent'), caption: options.body.get('caption') });
          } else return original(path, options);
          return original(path, options);
        };
      }, lang);
      await page.goto(process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1', { waitUntil: 'networkidle2' });
      await page.waitForSelector('.msg');

      const pressed = () => page.$eval('#btn-silent', (el) => el.getAttribute('aria-checked'));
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
      if (!(await page.$eval('#attach-menu', (el) => !el.hidden))) await page.click('#btn-plus');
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
      if (!(await page.$eval('#attach-menu', (el) => !el.hidden))) await page.click('#btn-plus');
      await page.click('#btn-silent');
      assert.equal(await pressed(), 'false');
      assert.equal(await title(), silentLabel);
      await say('ordinary two');
      assert.equal((await lastSend()).silent, false, 'turning the mode off stops the flag');

      // The media path is the same promise: with the mode on, the attachment
      // that goes out is silent, and with it off it is not.
      const uploads = () => page.evaluate(() => window.uploads.slice());
      const attach = async () => {
        const before = (await uploads()).length;
        const chooser = page.waitForFileChooser();
        await page.click('#btn-attach');
        await (await chooser).accept([file]);
        await page.waitForSelector('#attachment-review[open]');
        await page.click('#attachment-send');
        await page.waitForFunction((n) => window.uploads.length > n, {}, before);
        return (await uploads()).pop();
      };
      if (!(await page.$eval('#attach-menu', (el) => !el.hidden))) await page.click('#btn-plus');
      await page.click('#btn-silent');
      assert.equal(await pressed(), 'true', 'the mode is on for the attachment half');
      const quietFile = await attach();
      assert.equal(quietFile.silent, '1', 'an attachment sent with the mode on carries the flag');
      if (!(await page.$eval('#attach-menu', (el) => !el.hidden))) await page.click('#btn-plus');
      await page.click('#btn-silent');
      assert.equal(await pressed(), 'false', 'the mode is off again for the ordinary attachment');
      const loudFile = await attach();
      assert.equal(loudFile.silent, '0', 'an attachment sent with the mode off carries no flag');

      await page.evaluate(() => {
        document.querySelector('#show-attach').click();
        document.querySelector('#show-emoji').click();
      });
      assert.equal(await page.$eval('#btn-plus', el => el.hidden), true);
      assert.equal(await page.$eval('#btn-emoji', el => el.hidden), true);
      await page.evaluate(() => document.querySelector('#silent-default').click());
      assert.equal(await pressed(), 'true');
      assert.equal(await page.$eval('#btn-plus', el => el.hidden), false, 'silent mode stays reachable');
      await page.evaluate(() => document.querySelector('#btn-silent').click());
      assert.equal(await pressed(), 'false', 'the menu overrides the default for this window');
      await page.reload({ waitUntil: 'networkidle2' });
      await page.waitForSelector('.msg');
      assert.equal(await pressed(), 'true', 'the profile default survives a reload');
      assert.equal(await page.$eval('#btn-emoji', el => el.hidden), true, 'composer preference survives reload');
      assert.ok(await page.$eval('#btn-plus .silent-badge', el => el.getBoundingClientRect().width > 0));
      assert.ok((await page.$eval('#btn-plus', el => el.getAttribute('aria-label'))).includes(sendingLabel));
      await say('quiet by default');
      assert.equal((await lastSend()).silent, true);
      await page.evaluate(() => document.querySelector('#silent-default').click());
      assert.equal(await pressed(), 'false');
      assert.equal(await page.$eval('#btn-plus', el => el.hidden), true);

      assert.deepEqual(errors, [], `no page errors in ${lang}`);
      await context.close();
    }
    console.log('Silent send: the composer mode, its label, a sticky send, a retried silent message, turning it off, and an attachment send with the mode on and off passed in English and Arabic/RTL.');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exit(1); });
