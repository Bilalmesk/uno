const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Two things this guards, both from a real review of the login screen:
// while a saved sign-in is still on disk the core refuses to start a new
// sign-in, so the screen must say so and must not offer a live button that
// cannot work; and the Arabic screen must be Arabic, not half of it.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    for (const lang of ['en', 'ar']) {
      const page = await browser.newPage();
      await page.setViewport({ width: 1100, height: 900 });
      await page.evaluateOnNewDocument(l => localStorage.setItem('uno-lang', l), lang);
      await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
      await page.waitForFunction(() => state.status?.state === 'ready');

      await page.evaluate(() => renderLogin({
        state: 'need_phone', configured: true,
        logout_cleanup_pending: true, logout_session_cleanup_pending: true,
      }));
      const blocked = await page.evaluate(() => {
        const phone = document.querySelector('#form-phone');
        const retry = document.querySelector('#logout-cleanup-retry');
        const label = document.querySelector('#login-blocked');
        const r = retry.getBoundingClientRect();
        return {
          phoneDisabled: [...phone.querySelectorAll('input, button')].every(el => el.disabled),
          retryDisabled: retry.disabled,
          retryVisible: !!retry.getClientRects().length && r.height > 20,
          retryText: retry.textContent.trim(),
          labelHidden: label.hidden,
          labelText: label.textContent,
        };
      });
      assert.equal(blocked.phoneDisabled, true, `${lang}: the sign-in form is still usable while the sign-in is blocked`);
      assert.equal(blocked.retryDisabled, false, `${lang}: the only control that can fix this is disabled`);
      assert.equal(blocked.retryVisible, true, `${lang}: the retry is not a visible control`);
      assert.ok(blocked.retryText.length > 4, `${lang}: the retry button carries no label`);
      assert.equal(blocked.labelHidden, false, `${lang}: nothing says why signing in is blocked`);
      assert.match(blocked.labelText, lang === 'ar' ? /موقوف/ : /blocked/i,
        `${lang}: the blocked sentence does not say signing in is blocked: ${blocked.labelText}`);

      // The empty status line must not draw an empty box.
      const emptyBox = await page.evaluate(() => {
        const el = document.querySelector('#logout-cleanup-error');
        return { text: el.textContent.trim(), height: Math.round(el.getBoundingClientRect().height) };
      });
      assert.equal(emptyBox.text, '', 'the cleanup status line is not empty in this state');
      assert.equal(emptyBox.height, 0, `${lang}: an empty status line still draws a box`);

      // The whole screen, not one line: no English sentence left in Arabic.
      if (lang === 'ar') {
        const leftovers = await page.evaluate(() => {
          const out = [];
          const walker = document.createTreeWalker(document.querySelector('#login'), NodeFilter.SHOW_TEXT);
          while (walker.nextNode()) {
            const n = walker.currentNode;
            const el = n.parentElement;
            if (!el || !el.getClientRects().length) continue;
            const text = n.nodeValue.trim();
            if (!text) continue;
            const words = text.match(/[A-Za-z]{2,}/g) || [];
            if (words.length >= 3) out.push(text.slice(0, 120));
          }
          return out;
        });
        assert.deepEqual(leftovers, [], `Arabic login screen still shows English: ${JSON.stringify(leftovers)}`);
      }
      await page.close();
    }
    console.log('PASS blocked sign-in: the form is disabled, the retry is the live control and says why, and the Arabic login screen is Arabic.');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error('FAIL blocked sign-in:', err && err.message ? err.message : err);
  process.exit(1);
});
