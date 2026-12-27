// What arrives without being asked is a setting, not a constant.
//
// The rules only bound what Uno fetches on its own, so the person they bound
// has to be able to read them and change them: the switches, the size limit
// with its current value, and the sentence that says what does not arrive by
// itself - an unknown size, a kind not switched on. A rule with no panel is the
// app deciding for him, which is the shape of this feature that is not allowed.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const DEFAULTS = { photos: true, videos: true, files: false, voice: true, limit: '10' };

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox'],
  });
  const failures = [];
  try {
    for (const [lang, width, height] of [['en', 960, 840], ['ar', 520, 840]]) {
      const page = await browser.newPage();
      await page.setViewport({ width, height });
      const posts = [];
      page.on('request', (request) => {
        if (request.method() === 'POST' && /\/api\/auto-download$/.test(new URL(request.url()).pathname)) {
          posts.push(request.postData());
        }
      });
      await page.evaluateOnNewDocument((lang) => {
        localStorage.setItem('uno-lang', lang);
      }, lang);
      await page.goto(process.argv[2] || 'http://127.0.0.1:8902/#peer=user:1', { waitUntil: 'networkidle2' });
      // Each language starts from the same rules: the second run would
      // otherwise open on the first one's saved state, and the check would be
      // of the previous language's toggle instead of the defaults.
      await page.evaluate(async (rules) => {
        await fetch('/api/auto-download', { method: 'POST', body: JSON.stringify(rules) });
      }, { photos: DEFAULTS.photos, videos: DEFAULTS.videos, files: DEFAULTS.files, voice: DEFAULTS.voice, limit_mb: Number(DEFAULTS.limit) });
      posts.length = 0; // the reset is not one of the saves under test
      // The narrow window keeps the sidebar behind a toggle, and a settings
      // panel is not a layout test: press the buttons the way the page does.
      const press = (selector) => page.evaluate((sel) => document.querySelector(sel).click(), selector);
      await press('#btn-settings');
      await page.waitForSelector('#settings', { visible: true });
      await press('#settings-tab-storage');
      await page.waitForSelector('#auto-download-photos', { visible: true });
      // The panel reads the stored rules before it can show them.
      await page.waitForFunction(() => document.querySelector('#auto-download-limit').value !== '', { timeout: 3000 });

      const shown = await page.evaluate(() => {
        const text = (id) => (document.querySelector(id)?.textContent || '').trim();
        const checked = (id) => document.querySelector(id)?.checked;
        return {
          rule: text('#auto-download-rule'),
          title: text('#auto-download-title'),
          photosLabel: text('#auto-download-photos-label'),
          limitTitle: text('#auto-download-limit-title'),
          limit: document.querySelector('#auto-download-limit').value,
          photos: checked('#auto-download-photos'),
          videos: checked('#auto-download-videos'),
          files: checked('#auto-download-files'),
          voice: checked('#auto-download-voice'),
        };
      });

      assert.equal(shown.photos, DEFAULTS.photos, `${lang}: photos start on`);
      assert.equal(shown.videos, DEFAULTS.videos, `${lang}: videos start on`);
      assert.equal(shown.files, DEFAULTS.files, `${lang}: files start off`);
      assert.equal(shown.voice, DEFAULTS.voice, `${lang}: voice notes start on`);
      assert.equal(shown.limit, DEFAULTS.limit, `${lang}: the size limit shows its current value`);

      // The sentence has to say what does not arrive by itself, in the
      // interface's own language.
      if (lang === 'en') {
        assert.match(shown.rule, /unknown size/i, 'the rule says an unknown size waits');
        assert.match(shown.rule, /kind not switched on/i, 'the rule says an unnamed kind waits');
        assert.match(shown.rule, /Thumbnails are never held back/i, 'the rule keeps the thumbnail promise');
        assert.equal(shown.title, 'Download on its own');
      } else {
        assert.equal(shown.title, 'التنزيل التلقائي', 'the title is in the interface language');
        assert.equal(shown.photosLabel, 'الصور', 'the switches are in the interface language');
        assert.equal(shown.limitTitle, 'الحد الأقصى للحجم', 'the limit label is in the interface language');
        assert.match(shown.rule, /مجهول الحجم/, 'the Arabic rule says an unknown size waits');
        assert.ok(!/unknown size/i.test(shown.rule), 'the Arabic rule is not the English sentence');
      }

      await page.screenshot({ path: `/downloads/auto-download-${lang}.png` });

      // Changing a switch saves the whole rule set, and the panel says so.
      await press('#auto-download-files');
      await page.waitForFunction(() => (document.querySelector('#auto-download-status')?.textContent || '') !== '', { timeout: 3000 });
      assert.equal(posts.length, 1, `${lang}: one save per change, got ${posts.length}`);
      const saved = JSON.parse(posts[0]);
      assert.equal(saved.files, true, `${lang}: the change saved files on`);
      assert.equal(saved.limit_mb, 10, `${lang}: the save carried the limit`);
      const status = await page.$eval('#auto-download-status', (node) => node.textContent.trim());
      assert.ok(status.length > 0, `${lang}: the panel reports the save`);

      // A limit that is not a size is refused rather than saved as one.
      await page.$eval('#auto-download-limit', (node) => {
        node.value = '0';
        node.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.equal(posts.length, 1, `${lang}: a limit of zero is not saved`);

      await page.close();
    }
  } catch (error) {
    failures.push(error.message);
  } finally {
    await browser.close();
  }
  if (failures.length) {
    for (const failure of failures) console.error(`FAIL ${failure}`);
    process.exit(1);
  }
  console.log('Auto-download: the rule, the switches and the limit are visible and changeable in English and Arabic');
})();
