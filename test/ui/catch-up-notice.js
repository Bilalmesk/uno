const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// When Uno is away too long, the replay is impossible and the only honest
// answer is a reload. That must be said: a gap that is silently pretended away
// is a client that loses messages without ever telling anyone. The marker is a
// toast, not a dialog, and it is in the interface's language.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    for (const [lang, expected] of [['en', /reloaded/], ['ar', /محادثاتك/]]) {
      const page = await browser.newPage();
      await page.setViewport({ width: 1100, height: 800 });
      await page.evaluateOnNewDocument(l => localStorage.setItem('uno-lang', l), lang);
      await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
      await page.waitForFunction(() => state.status?.state === 'ready');
      await page.evaluate(() => handleEvent('notice', {
        kind: 'catch-up-fallback',
        text: 'server side text that must not be shown raw',
      }));
      const toasts = await page.evaluate(() => [...document.querySelectorAll('#toasts .toast')].map(t => t.textContent));
      assert.equal(toasts.length, 1, `${lang}: a long gap showed ${toasts.length} markers, want one`);
      assert.match(toasts[0], expected, `${lang}: the marker is not in this language: ${toasts[0]}`);
      assert.equal(/server side text/.test(toasts[0]), false,
        `${lang}: the raw server sentence was shown instead of the translated one`);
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

    console.log('PASS catch-up marker: a long gap says the chats were reloaded, in English and Arabic, without a dialog.');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error('FAIL catch-up marker:', err && err.message ? err.message : err);
  process.exit(1);
});
