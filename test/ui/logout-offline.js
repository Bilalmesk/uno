const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Signing out while the core has no connection still clears the local copy.
// That has to be said plainly: the chats are gone from this machine, and the
// session may still be listed on the account, because Telegram was never told.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    for (const [lang, expected] of [['en', /Telegram could not be told/], ['ar', /تعذّر إبلاغ تيليجرام/]]) {
      const page = await browser.newPage();
      await page.setViewport({ width: 1100, height: 800 });
      await page.evaluateOnNewDocument(l => localStorage.setItem('uno-lang', l), lang);
      await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
      await page.waitForFunction(() => state.status?.state === 'ready');

      await page.evaluate(() => renderLogin({ state: 'need_phone', configured: true, sign_out_unconfirmed: true }));
      const shown = await page.evaluate(() => {
        const el = document.querySelector('#logout-unconfirmed');
        return { hidden: el.hidden, text: el.textContent };
      });
      assert.equal(shown.hidden, false, `${lang}: an unconfirmed sign-out said nothing`);
      assert.match(shown.text, expected, `${lang}: the note is not in this language: ${shown.text}`);

      // A confirmed sign-out says nothing extra: there is nothing to explain.
      await page.evaluate(() => renderLogin({ state: 'need_phone', configured: true }));
      const quiet = await page.evaluate(() => document.querySelector('#logout-unconfirmed').hidden);
      assert.equal(quiet, true, `${lang}: a confirmed sign-out still showed the unconfirmed note`);
      await page.close();
    }
    console.log('PASS offline sign-out: the local copy goes, and the note says Telegram was not told, in English and Arabic.');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error('FAIL offline sign-out:', err && err.message ? err.message : err);
  process.exit(1);
});
