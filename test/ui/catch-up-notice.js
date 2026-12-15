const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A replay gap is shown as a toast, not a dialog. The wording distinguishes
// a confirmed chat-list refresh from a failed or unavailable outcome.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    for (const [lang, expected] of [
      ['en', {refreshed: /refreshed your chat list/, failed: /couldn’t finish refreshing/, unknown: /out of date/}],
      ['ar', {refreshed: /حدّث Uno/, failed: /لم يتمكن Uno/, unknown: /غير محدّثة/}],
    ]) {
      const page = await browser.newPage();
      await page.setViewport({ width: 1100, height: 800 });
      await page.evaluateOnNewDocument(l => localStorage.setItem('uno-lang', l), lang);
      await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
      await page.waitForFunction(() => state.status?.state === 'ready');
      for (const outcome of Object.keys(expected)) {
        await page.evaluate(outcome => {
          document.querySelector('#toasts').replaceChildren();
          handleEvent('notice', {
            kind: 'catch-up-fallback',
            outcome,
            text: 'raw server text must not be displayed',
          });
        }, outcome);
        const toasts = await page.$$eval('#toasts .toast', nodes => nodes.map(t => t.textContent));
        assert.equal(toasts.length, 1, `${lang}: expected one notice for ${outcome}`);
        assert.match(toasts[0], expected[outcome], `${lang}: incorrect notice for ${outcome}`);
        assert.doesNotMatch(toasts[0], /raw server text/);
      }
      await page.close();
    }

    // Any other notice still shows its own text: the special case is only the
    // catch-up fallback.
    const page = await browser.newPage();
    await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
    await page.waitForFunction(() => state.status?.state === 'ready');
    await page.evaluate(() => handleEvent('notice', { text: 'Could not refresh chats: timeout' }));
    const plain = await page.evaluate(() => [...document.querySelectorAll('#toasts .toast')].map(t => t.textContent));
    assert.ok(plain.some(t => /Could not refresh chats/.test(t)), 'an ordinary notice lost its own text');

    console.log('PASS catch-up marker: success, failure and unknown status translated without showing raw text.');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error('FAIL catch-up marker:', err && err.message ? err.message : err);
  process.exit(1);
});
