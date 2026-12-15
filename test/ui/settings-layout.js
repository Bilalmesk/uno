const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    for (const [width, height, lang] of [[1024, 720, 'en'], [360, 560, 'ar']]) {
      const page = await browser.newPage();
      await page.setViewport({ width, height });
      await page.evaluateOnNewDocument(lang => localStorage.setItem('uno-lang', lang), lang);
      await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
      await page.click('#btn-settings');
      await page.waitForSelector('#settings[open]');
      assert.equal(await page.$eval('#settings', node => node.scrollWidth <= node.clientWidth), true);
      assert.equal(await page.$eval('#settings .settings-body', node => node.scrollWidth <= node.clientWidth), true);
      assert.equal(await page.$eval('html', node => node.dir), lang === 'ar' ? 'rtl' : 'ltr');
      assert.equal(await page.$eval('#settings-appearance', node => node.textContent), lang === 'ar' ? 'المظهر' : 'Appearance');
      if (lang === 'ar') {
        // Every sentence in Settings must be Arabic. Latin is allowed only for the
        // account identity, the version strings and the TMDB attribution, so a new
        // English string cannot slip in unnoticed the way the privacy block did.
        const allowed = [/@Bilalmesk/, /^\+?[\d\s]+$/, /^Uno [\d.]/, /^dev build$/, /TMDB API/, /^File not found$/];
        const latin = await page.evaluate(() => {
          const out = [];
          const walk = document.createTreeWalker(document.querySelector('#settings'), NodeFilter.SHOW_TEXT);
          while (walk.nextNode()) {
            const text = walk.currentNode.nodeValue.replace(/\s+/g, ' ').trim();
            if (text.length <= 20) continue;
            if (/[\u0600-\u06FF]/.test(text)) continue;
            if (!/[A-Za-z]{3,}/.test(text)) continue;
            out.push(text);
          }
          return out;
        });
        const unexplained = latin.filter(text => !allowed.some(r => r.test(text)));
        assert.deepEqual(unexplained, [], 'Settings still shows English in Arabic: ' + unexplained.join(' | '));
      }
      assert.equal(await page.$eval('#settings input#wide-messages', node => node.checked), false);
      const hash = new URL(page.url()).hash;
      for (const id of ['settings-privacy', 'tmdb-heading', 'settings-updates', 'settings-appearance']) {
        await page.focus(`[data-settings-target="${id}"]`);
        await page.keyboard.press('Enter');
        assert.equal(await page.evaluate(() => document.activeElement.id), id);
        assert.equal(new URL(page.url()).hash, hash);
        assert.equal(await page.$eval('#settings .settings-body', node => node.scrollWidth <= node.clientWidth), true);
      }
      if (process.env.UNO_SETTINGS_SHOTS) {
        await page.screenshot({ path: `${process.env.UNO_SETTINGS_SHOTS}/uno-settings-${lang}.png` });
      }
      await page.keyboard.press('Escape');
      await page.waitForSelector('#settings[open]', { hidden: true });
      assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-settings');
      await page.close();
    }
    console.log('Settings layout passed at desktop and compact widths, including RTL and section keyboard navigation.');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
