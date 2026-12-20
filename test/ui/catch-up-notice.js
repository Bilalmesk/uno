const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A replay gap is a silent resync unless it could not finish. The old page
// said "Uno refreshed your chat list, but some updates could not be replayed."
// for a routine recovery; nothing is said now, and a refresh that failed says
// one short line about the chat list.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    for (const [lang, failedText] of [
      ['en', /couldn’t refresh your chat list/],
      ['ar', /لم يتمكن Uno من تحديث قائمة محادثاتك/],
    ]) {
      const page = await browser.newPage();
      await page.setViewport({ width: 1100, height: 800 });
      await page.evaluateOnNewDocument(l => localStorage.setItem('uno-lang', l), lang);
      await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
      await page.waitForFunction(() => state.status?.state === 'ready');
      for (const outcome of ['refreshed', 'unknown']) {
        await page.evaluate(outcome => {
          document.querySelector('#toasts').replaceChildren();
          handleEvent('notice', {
            kind: 'catch-up-fallback',
            outcome,
            text: 'raw server text must not be displayed',
          });
        }, outcome);
        const quiet = await page.$$eval('#toasts .toast', nodes => nodes.map(t => t.textContent));
        assert.equal(quiet.length, 0, `${lang}: a ${outcome} refresh must say nothing, got ${JSON.stringify(quiet)}`);
      }
      await page.evaluate(() => {
        document.querySelector('#toasts').replaceChildren();
        handleEvent('notice', {
          kind: 'catch-up-fallback',
          outcome: 'failed',
          text: 'raw server text must not be displayed',
        });
      });
      const failed = await page.$$eval('#toasts .toast', nodes => nodes.map(t => t.textContent));
      assert.equal(failed.length, 1, `${lang}: a refresh that could not finish must say so once`);
      assert.match(failed[0], failedText, `${lang}: wrong sentence for a failed refresh`);
      assert.doesNotMatch(failed[0], /raw server text|replayed/, `${lang}: the notice still shows raw text or talks about replaying`);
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

    console.log('PASS catch-up marker: a working refresh is silent, a failed one says one short line, raw text never shown.');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error('FAIL catch-up marker:', err && err.message ? err.message : err);
  process.exit(1);
});
