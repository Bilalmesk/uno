const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A replay gap is a silent resync unless it could not finish. The old page
// said "Uno refreshed your chat list, but some updates could not be replayed."
// for a routine recovery; nothing is said now, and a refresh that could not
// finish says one short line about the chat list.
//
// The third outcome is the one that used to be lost: the chat list refreshed
// and the history behind it did not. That is not a failure - the list on screen
// is current - and it is not silence either, so it says which half is current.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    for (const [lang, failedText, partialText] of [
      ['en', /couldn’t refresh your chat list/, /refreshed your chat list, but some older messages may not be there/],
      ['ar', /لم يتمكن Uno من تحديث قائمة محادثاتك/, /حدّث Uno قائمة محادثاتك، لكن قد لا تكون بعض الرسائل الأقدم موجودة/],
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
          outcome: 'partial',
          text: 'raw server text must not be displayed',
        });
      });
      const partial = await page.$$eval('#toasts .toast', nodes => nodes.map(t => t.textContent));
      assert.equal(partial.length, 1, `${lang}: a chat list refreshed over failed history must say so once`);
      assert.match(partial[0], partialText, `${lang}: wrong sentence for a partial refresh`);
      assert.doesNotMatch(partial[0], /raw server text|couldn’t refresh/, `${lang}: the partial notice shows raw text or claims the chat list failed`);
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

    console.log('PASS catch-up marker: a working refresh is silent, a partial one says which half is current, a failed one says the list could not refresh, raw text never shown.');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error('FAIL catch-up marker:', err && err.message ? err.message : err);
  process.exit(1);
});
