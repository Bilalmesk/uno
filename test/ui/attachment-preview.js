const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const puppeteer = require('puppeteer-core');
const { overflow } = require('./overflow');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uno-attachment-preview-'));
  const image = path.join(dir, 'fixture.png');
  const text = path.join(dir, 'fixture.txt');
  const broken = path.join(dir, 'corrupt.png');
  fs.writeFileSync(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB1sAAAAASUVORK5CYII=', 'base64'));
  fs.writeFileSync(text, 'Synthetic document used only by this test.');
  fs.writeFileSync(broken, 'not an image');
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    for (const [width, height, lang, theme] of [[960, 600, 'en', 'telegram-dark'], [340, 530, 'ar', 'telegram-light']]) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      let sends = 0;
      await page.setViewport({ width, height });
      await page.setRequestInterception(true);
      page.on('request', request => {
        if (!new URL(request.url()).pathname.startsWith('/api/upload')) return request.continue();
        sends += 1;
        return request.respond({ status: 200, contentType: 'application/json', body: '{}' });
      });
      await page.evaluateOnNewDocument((language, palette) => {
        localStorage.setItem('uno-lang', language);
        // A person who chose this theme: the one-time move of the old default
        // must not rewrite it here, or the fixture measures another palette.
        localStorage.setItem('uno-theme', palette);
        localStorage.setItem('uno-theme-followed-default', '1');
        const original = URL.revokeObjectURL.bind(URL);
        window.previewReleased = [];
        URL.revokeObjectURL = url => {
          window.previewReleased.push(url);
          original(url);
        };
      }, lang, theme);
      await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
      assert.equal(await page.$eval('html', el => el.dir), lang === 'ar' ? 'rtl' : 'ltr');

      // Preview URLs come from the sanitizing helper, and that helper removes
      // HTML metacharacters from whatever object URL it is handed.
      const sanitized = await page.evaluate(() => {
        const original = URL.createObjectURL;
        try {
          URL.createObjectURL = () => 'blob:http://127.0.0.1/drop"<>\'&';
          return attachmentObjectURL({});
        } finally {
          URL.createObjectURL = original;
        }
      });
      assert.equal(sanitized, 'blob:http://127.0.0.1/drop&', 'preview object URLs lose HTML metacharacters');
      await page.evaluate(() => {
        window.previewHelperCalls = 0;
        const original = window.attachmentObjectURL;
        window.attachmentObjectURL = (file) => {
          window.previewHelperCalls += 1;
          return original(file);
        };
      });
      await page.type('#composer', 'Preserve this caption');
      async function choose(button, localFile) {
        const waiting = page.waitForFileChooser();
        // Every chooser now hangs off the plus menu.
        if (button === '#btn-attach' && !(await page.$eval('#attach-menu', el => !el.hidden))) await page.click('#btn-plus');
        await page.click(button);
        await (await waiting).accept([localFile]);
      }
      await choose('#btn-attach', image);
      await page.waitForSelector('#attachment-review[open]');
      await page.waitForFunction(() => document.querySelector('#attachment-preview img')?.naturalWidth === 1);
      assert.equal(await page.evaluate(() => window.previewHelperCalls), 1, 'the preview gets its URL through the sanitizing helper');
      const previewURL = await page.$eval('#attachment-preview img', el => el.src);
      assert.match(previewURL, /^blob:/);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'attachment-caption');
      const firstTarget = await page.$eval('#attachment-destination', el => el.textContent.trim());
      assert.ok(firstTarget);
      // The width assertion is measured rather than read off scrollWidth: this leg
      // runs in Arabic, where a clipped word leaves past the start edge, the right.
      const review = await overflow(page, '#attachment-review');
      assert.equal(review.horizontal, false, JSON.stringify(review));
      assert.equal(await page.$eval('#attachment-review', el => el.getBoundingClientRect().right <= innerWidth), true);
      await page.type('#attachment-caption', ' edited');
      const edited = await page.$eval('#attachment-caption', el => el.value);
      await page.click('#attachment-remove');
      assert.equal(await page.$eval('#attachment-send', el => el.disabled), true);
      assert.equal(await page.evaluate(url => window.previewReleased.includes(url), previewURL), true);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'attachment-choose');
      assert.ok(await page.$eval('#attachment-caption', el => el.value.includes('edited')));
      await choose('#attachment-choose', text);
      assert.equal(await page.$eval('#attachment-filename', el => el.textContent), 'fixture.txt');
      assert.equal(await page.$eval('#attachment-send', el => el.disabled), false);
      await choose('#attachment-choose', broken);
      await page.waitForSelector('#attachment-preview svg');
      assert.equal(await page.$eval('#attachment-filename', el => el.textContent), 'corrupt.png');
      await choose('#attachment-choose', image);
      await page.waitForFunction(() => document.querySelector('#attachment-preview img')?.naturalWidth === 1);
      const secondURL = await page.$eval('#attachment-preview img', el => el.src);
      assert.equal(await page.$eval('#attachment-caption', el => el.value), edited);
      assert.equal(await page.$eval('#attachment-destination', el => el.textContent.trim()), firstTarget);
      assert.equal(sends, 0);
      await page.keyboard.press('Escape');
      await page.waitForSelector('#attachment-review[open]', { hidden: true });
      assert.equal(await page.evaluate(url => window.previewReleased.includes(url), secondURL), true);
      assert.equal(await page.$eval('#composer', el => el.value), 'Preserve this caption');
      assert.equal(sends, 0);

      // A picker opened from the review cannot add to a different chat.
      await choose('#btn-attach', text);
      await page.waitForSelector('#attachment-review[open]');
      const pendingChooser = page.waitForFileChooser();
      await page.click('#attachment-choose');
      const latePicker = await pendingChooser;
      await page.evaluate(() => { void openPeer('user:2'); });
      await latePicker.accept([image]);
      await page.waitForSelector('#attachment-review[open]', { hidden: true });
      assert.equal(await page.$('#attachment-preview img'), null);
      assert.equal(sends, 0);
      await context.close();
    }
    console.log('Attachment preview, object URL cleanup, replace/remove, name/caption preservation and no automatic upload passed in dark English and narrow light Arabic.');
  } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
