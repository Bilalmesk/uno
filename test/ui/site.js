/* Run against a static server serving docs/: node test/ui/site.js http://127.0.0.1:8666 */
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const base = process.argv[2] || 'http://127.0.0.1:8666';
const api = 'https://api.github.com/repos/Bilalmesk/uno/releases/latest';
const body = '<b>Plain text, not markup</b>';
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    args: ['--no-sandbox'], headless: true,
  });
  try {
    for (const [width, height] of [[1440, 900], [360, 800]]) {
      const page = await browser.newPage();
      const failures = [];
      page.on('pageerror', e => failures.push(e.message));
      page.on('response', r => { if (r.url().startsWith(base) && r.status() >= 400) failures.push(r.url() + ': ' + r.status()); });
      await page.setViewport({ width, height });
      await page.setRequestInterception(true);
      page.on('request', req => {
        if (req.url() !== api) return req.continue();
        if (width === 360) return req.abort();
        return req.respond({
          status: 200, contentType: 'application/json',
          headers: { 'Access-Control-Allow-Origin': '*' },
          body: JSON.stringify({ tag_name:'v9.8.7', published_at:'2026-01-02', body, html_url:'https://example.invalid' }),
        });
      });
      await page.goto(base, { waitUntil: 'networkidle0' });
      assert.equal(await page.$('.cast'), null, 'portraits belong in the demo instead of a cast section');
      assert.match(await page.$eval('#walkthrough .section-title', el => el.textContent), /fictional sample chats and illustrated profile pictures/);
      assert.doesNotMatch(await page.$eval('#walkthrough', el => el.textContent), /Meet the demo contacts/);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.equal(await page.$eval('.hero-shot img', el => el.naturalWidth), 1440);
      for (const [view, image] of [['vault', 'vault'], ['arabic', 'arabic'], ['profile', 'profile'], ['chats', 'chat']]) {
        const sel = '[data-preview="' + view + '"]';
        await page.focus(sel);
        await page.keyboard.press('Enter');
        await page.waitForFunction(asset => {
          const image = document.querySelector('#tour-image');
          return image.currentSrc.endsWith('/demo-' + asset + '.webp') && image.complete && image.naturalWidth > 0;
        }, {}, image);
        assert.equal(await page.$eval(sel, el => el.getAttribute('aria-pressed')), 'true');
        assert.equal(await page.$$eval('[aria-pressed="true"]', el => el.length), 1);
      }
      await page.click('#faq summary');
      assert.equal(await page.$eval('#faq details', el => el.open), true);
      if (width === 1440) {
        assert.match(await page.$eval('#release-version', el => el.textContent), /v9\.8\.7/);
        assert.equal(await page.$eval('#release-text', el => el.textContent), body);
        assert.equal(await page.$eval('#release-text', el => el.childElementCount), 0);
        assert.equal(await page.$eval('[data-release-link]', el => el.href), 'https://github.com/Bilalmesk/uno/releases/tag/v9.8.7');
      } else {
        assert.equal(await page.$eval('[data-release-link]', el => el.href), 'https://github.com/Bilalmesk/uno/releases/latest');
        assert.equal(await page.$eval('#release-notes', el => el.hidden), true);
      }
      assert.deepEqual(failures, []);
      await page.close();
      console.log('Site preview passed at ' + width + 'px');
    }
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
