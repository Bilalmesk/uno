// The first pick adds Recent to the category strip. Measure all four tabs
// after that change, including both ends of the strip in RTL.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    for (const lang of ['en', 'ar']) {
      const page = await browser.newPage();
      await page.setViewport({ width: 320, height: 700 });
      await page.evaluateOnNewDocument(language => {
        localStorage.setItem('uno-lang', language);
        localStorage.removeItem('emoji-recents');
      }, lang);
      await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
      await page.waitForSelector('.msg');
      assert.equal(await page.evaluate(() => document.documentElement.lang), lang);
      await page.click('#btn-emoji');
      await page.click('#emoji-body [data-emoji]');
      await page.click('#btn-emoji');
      await page.waitForSelector('#emoji-tabs [data-emoji-tab="recent"]');
      for (const width of [320, 390, 1120]) {
        await page.setViewport({ width, height: 700 });
        const tabs = await page.$$eval('#emoji-tabs button', buttons => buttons.map(button => {
          const rect = button.getBoundingClientRect();
          const strip = button.parentElement.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
          return {
            id: button.dataset.emojiTab,
            fits: rect.left >= strip.left - 0.5 && rect.right <= strip.right + 0.5 &&
              rect.left >= 0 && rect.right <= innerWidth + 0.5 && button.scrollWidth <= button.clientWidth + 1,
            clickable: button.contains(hit),
          };
        }));
        assert.equal(tabs.length, 4);
        assert.ok(tabs.every(tab => tab.fits && tab.clickable), lang + ' ' + width + ' ' + JSON.stringify(tabs));
        await page.click('#emoji-tabs button:last-child');
        const selected = () => page.$eval('#emoji-tabs [aria-selected="true"]', el => el.dataset.emojiTab);
        assert.equal(await selected(), tabs[3].id);
        await page.click('#emoji-tabs button:first-child');
        assert.equal(await selected(), 'recent');
        await page.focus('#emoji-tabs button:first-child');
        await page.keyboard.press('End');
        assert.equal(await selected(), tabs[3].id);
        await page.keyboard.press('ArrowDown');
        assert.equal(await page.evaluate(() => document.activeElement.matches('#emoji-body [data-emoji]')), true);
        await page.keyboard.press('ArrowUp');
        assert.equal(await page.evaluate(() => document.activeElement.dataset.emojiTab), tabs[3].id);
        await page.keyboard.press('Home');
        assert.equal(await selected(), 'recent');
        console.log('ok emoji picker', lang, width);
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exit(1); });
