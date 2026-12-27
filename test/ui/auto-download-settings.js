// What arrives without being asked is a setting, not a constant.
//
// The rules only bound what Uno fetches on its own, so the person they bound
// has to be able to read them and change them: the switches, the size limit
// with its current value, and the sentence that says what does not arrive by
// itself - an unknown size, a kind not switched on. A rule with no panel is the
// app deciding for him, which is the shape of this feature that is not allowed.
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

// Where the two pictures go when someone wants them. The runner has no
// /downloads, and a harness that fails because a screenshot directory is
// missing is a harness testing the machine it runs on.
const SHOTS = process.env.UI_SHOTS || os.tmpdir();

const DEFAULTS = { photos: true, videos: true, files: false, voice: true, limit: '10' };
// Only the kinds whose switch changes what the client does. Photos are fetched
// inline as previews and files are fetched on a click, so a switch for either
// would be decoration - and a dead switch reads as the app lying.
const SWITCHES = ['videos', 'voice'];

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
      await page.waitForSelector('#auto-download-videos', { visible: true });
      // The panel reads the stored rules before it can show them.
      await page.waitForFunction(() => document.querySelector('#auto-download-limit').value !== '', { timeout: 3000 });

      const shown = await page.evaluate(() => {
        const text = (id) => (document.querySelector(id)?.textContent || '').trim();
        const checked = (id) => document.querySelector(id)?.checked;
        return {
          rule: text('#auto-download-rule'),
          title: text('#auto-download-title'),
          videosLabel: text('#auto-download-videos-label'),
          limitTitle: text('#auto-download-limit-title'),
          limit: document.querySelector('#auto-download-limit').value,
          videos: checked('#auto-download-videos'),
          voice: checked('#auto-download-voice'),
          switches: [...document.querySelectorAll('.auto-download-switches input')].map((node) => node.id),
        };
      });

      assert.equal(shown.videos, DEFAULTS.videos, `${lang}: videos start on`);
      assert.equal(shown.voice, DEFAULTS.voice, `${lang}: voice notes start on`);
      assert.deepEqual(shown.switches.sort(), ['auto-download-videos', 'auto-download-voice'],
        `${lang}: only the switches that change what the client does are shown`);
      assert.equal(shown.limit, DEFAULTS.limit, `${lang}: the size limit shows its current value`);

      // The sentence has to say what does not arrive by itself, in the
      // interface's own language.
      if (lang === 'en') {
        assert.match(shown.rule, /Photos and files always wait for a click/i, 'the rule says what never arrives on its own');
        assert.match(shown.rule, /unknown size/i, 'the rule says an unknown size waits');
        assert.match(shown.rule, /Thumbnails are never held back/i, 'the rule keeps the thumbnail promise');
        assert.equal(shown.title, 'Download on its own');
      } else {
        assert.equal(shown.title, 'التنزيل التلقائي', 'the title is in the interface language');
        assert.equal(shown.videosLabel, 'الفيديوهات', 'the switches are in the interface language');
        assert.equal(shown.limitTitle, 'الحد الأقصى للحجم', 'the limit label is in the interface language');
        assert.match(shown.rule, /الصور والملفات تنتظر/, 'the Arabic rule says what never arrives on its own');
        assert.match(shown.rule, /مجهول الحجم/, 'the Arabic rule says an unknown size waits');
        assert.ok(!/unknown size/i.test(shown.rule), 'the Arabic rule is not the English sentence');
      }

      await page.screenshot({ path: path.join(SHOTS, `auto-download-${lang}.png`) });

      // Changing a switch saves the whole rule set, and the panel says so.
      await press('#auto-download-voice');
      await page.waitForFunction(() => (document.querySelector('#auto-download-status')?.textContent || '') !== '', { timeout: 3000 });
      assert.equal(posts.length, 1, `${lang}: one save per change, got ${posts.length}`);
      const saved = JSON.parse(posts[0]);
      assert.equal(saved.voice, false, `${lang}: the change saved voice notes off`);
      // The kinds with no switch are written back as the core reported them,
      // not as off by a panel that cannot see them.
      assert.equal(saved.photos, true, `${lang}: photos were not turned off by a switch that does not exist`);
      assert.equal(saved.files, false, `${lang}: files were not turned on by a switch that does not exist`);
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

      // A read that has not answered yet leaves nothing to change: the
      // controls are disabled, and a press cannot send a rule set the panel
      // has not read.
      await page.evaluate(async () => {
        await fetch('/api/debug/auto-download', { method: 'POST', body: JSON.stringify({ hold_get_ms: 1200, fail_get: false, post_delays: [] }) });
        await fetch('/api/auto-download', { method: 'POST', body: JSON.stringify({ photos: true, videos: true, files: false, voice: true, limit_mb: 29 }) });
      });
      posts.length = 0;
      await press('#settings-tab-appearance');
      await press('#settings-tab-storage');
      await new Promise((resolve) => setTimeout(resolve, 250));
      const whileLoading = await page.evaluate(() => ({
        disabled: document.querySelector('#auto-download-videos').disabled,
        limitDisabled: document.querySelector('#auto-download-limit').disabled,
      }));
      assert.equal(whileLoading.disabled, true, `${lang}: a switch is disabled until the rules are read`);
      assert.equal(whileLoading.limitDisabled, true, `${lang}: the limit is disabled until the rules are read`);
      await press('#auto-download-videos');
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.equal(posts.length, 0, `${lang}: a press while loading sends nothing`);
      await page.waitForFunction(() => document.querySelector('#auto-download-videos').disabled === false, { timeout: 5000 });
      assert.equal(await page.$eval('#auto-download-limit', (node) => node.value), '29', `${lang}: the rules that arrive are the ones shown`);

      // A read that fails leaves nothing to change either: no fallback save,
      // and the panel says why.
      await page.evaluate(async () => {
        await fetch('/api/debug/auto-download', { method: 'POST', body: JSON.stringify({ hold_get_ms: 0, fail_get: true }) });
      });
      posts.length = 0;
      await press('#settings-tab-appearance');
      await press('#settings-tab-storage');
      await new Promise((resolve) => setTimeout(resolve, 600));
      const afterFailure = await page.evaluate(() => ({
        disabled: document.querySelector('#auto-download-videos').disabled,
        status: (document.querySelector('#auto-download-status').textContent || '').trim(),
      }));
      assert.equal(afterFailure.disabled, true, `${lang}: a failed read leaves the controls disabled`);
      assert.ok(afterFailure.status.length > 0, `${lang}: a failed read says so`);
      await press('#auto-download-videos');
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.equal(posts.length, 0, `${lang}: a failed read never falls back to a save`);
      await page.evaluate(async () => {
        await fetch('/api/debug/auto-download', { method: 'POST', body: JSON.stringify({ fail_get: false }) });
      });

      // Two quick toggles: the later one wins, whatever order the answers
      // arrive in, and the panel ends on what was chosen last.
      await page.evaluate(async () => {
        await fetch('/api/debug/auto-download', { method: 'POST', body: JSON.stringify({ post_delays: [900, 50] }) });
        await fetch('/api/auto-download', { method: 'POST', body: JSON.stringify({ photos: true, videos: true, files: false, voice: true, limit_mb: 12 }) });
      });
      posts.length = 0;
      await press('#settings-tab-appearance');
      await press('#settings-tab-storage');
      await page.waitForFunction(() => document.querySelector('#auto-download-videos').disabled === false, { timeout: 5000 });
      await press('#auto-download-voice'); // off
      await press('#auto-download-voice'); // and straight back on
      await new Promise((resolve) => setTimeout(resolve, 1600));
      const finalVoice = await page.$eval('#auto-download-voice', (node) => node.checked);
      assert.equal(finalVoice, true, `${lang}: the last choice is the one left on screen`);
      const stored = await page.evaluate(async () => (await fetch('/api/auto-download')).json());
      assert.equal(stored.voice, true, `${lang}: the last choice is the one the core holds`);

      // The first write commits late, not just responds late. A fresh visit
      // must wait for that write and its queued explicit change before GET.
      await page.evaluate(async () => {
        await fetch('/api/debug/auto-download', { method: 'POST', body: JSON.stringify({ post_delays: [], fail_get: false, hold_get_ms: 0 }) });
        await fetch('/api/auto-download', { method: 'POST', body: JSON.stringify({ photos: false, videos: true, files: true, voice: true, limit_mb: 29 }) });
        await fetch('/api/debug/auto-download', { method: 'POST', body: JSON.stringify({ post_delays: [1400, 50, 50] }) });
      });
      posts.length = 0;
      await press('#settings-tab-appearance');
      await press('#settings-tab-storage');
      await page.waitForFunction(() => document.querySelector('#auto-download-videos').disabled === false);
      await press('#auto-download-voice');
      await page.waitForFunction(() => document.querySelector('#auto-download-voice').checked === false);
      await page.$eval('#auto-download-limit', node => { node.value = '31'; node.dispatchEvent(new Event('change', { bubbles: true })); });
      for (let attempt = 0; !posts.length && attempt < 40; attempt++) await new Promise(resolve => setTimeout(resolve, 25));
      assert.equal(posts.length, 1, `${lang}: one write in flight, newer explicit limit queued`);
      await press('#settings-tab-appearance');
      await press('#settings-tab-storage');
      await new Promise(resolve => setTimeout(resolve, 200));
      assert.equal(await page.$eval('#auto-download-videos', node => node.disabled), true, `${lang}: reopened visit waits for prior write drain`);
      await press('#auto-download-videos');
      assert.equal(posts.length, 1, `${lang}: no stale full-set save during reopening`);
      await page.waitForFunction(() => document.querySelector('#auto-download-videos').disabled === false, { timeout: 6000 });
      assert.equal(posts.length, 2, `${lang}: accepted earlier queued intent settled before fresh read`);
      assert.equal(await page.$eval('#auto-download-voice', node => node.checked), false, `${lang}: fresh read includes previous accepted voice change`);
      assert.equal(await page.$eval('#auto-download-limit', node => node.value), '31', `${lang}: queued explicit limit survives leaving`);
      await press('#auto-download-videos');
      await page.waitForFunction(lang => document.querySelector('#auto-download-status').textContent === (lang === 'ar' ? 'تم الحفظ' : 'Saved'), {}, lang);
      const expected = { photos: false, videos: false, files: true, voice: false, limit_mb: 31 };
      assert.deepEqual(await page.evaluate(async () => (await fetch('/api/auto-download')).json()), expected, `${lang}: latest stored choices plus unseen kinds`);
      await press('#settings-tab-appearance');
      await press('#settings-tab-storage');
      await page.waitForFunction(() => document.querySelector('#auto-download-videos').disabled === false);
      assert.equal(await page.$eval('#auto-download-videos', node => node.checked), false, `${lang}: latest video choice survives reread`);
      assert.equal(await page.$eval('#auto-download-voice', node => node.checked), false, `${lang}: latest voice choice survives reread`);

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
