const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const b = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    args: ['--no-sandbox'], headless: true,
  });
  const errors = [];
  try {
    for (const [locale, opener] of [['en', '#btn-settings'], ['ar', '#btn-me']]) {
      const p = await b.newPage();
      p.on('pageerror', e => errors.push(e.message));
      await p.evaluateOnNewDocument(locale => localStorage.setItem('uno-lang', locale), locale);
      await p.goto(process.argv[2], {waitUntil:'networkidle2'});
      await p.waitForSelector('.msg[data-id="402"]');
      await p.evaluate(() => startEdit(402));
      await p.type('#composer', ' Unsent audit draft.');
      const draft = await p.$eval('#composer', el => el.value);
      assert.match(draft, /Unsent audit draft/);
      // Reading view below 900 hides the sidebar, and the gear lives on it. The
      // path is back to the list first; without it focus() lands nowhere and the
      // Enter below would reach the composer and send the draft.
      if (await p.evaluate(() => {
        const gear = document.querySelector('#btn-settings');
        return !!gear && gear.getBoundingClientRect().width === 0;
      })) {
        await p.click('#chat-back');
        await p.waitForFunction(() => !document.querySelector('#app').classList.contains('reading'));
      }
      await p.focus(opener);
      await p.keyboard.press('Enter');
      await p.$eval('#tmdb-credential', el => { el.value = 'unsaved synthetic token'; });
      await p.keyboard.press('Escape');
      assert.equal(await p.$eval('#tmdb-credential', el => el.value), '', 'clear an unsaved TMDB credential');
      assert.equal(await p.$eval('#composer', el => el.value), draft, 'closing Settings must not cancel the underlying edit');
      assert.equal(await p.$eval('#edit-bar', el => el.hidden), false);
      assert.equal(await p.$eval(opener, el => el === document.activeElement), true, 'restore focus to Settings launcher');

      await p.keyboard.press('Enter');
      assert.equal(await p.$eval('#settings', el => el.matches(':modal')), true);
      assert.equal(await p.$eval('#settings-close', el => el === document.activeElement), true);
      assert.equal(await p.$eval('html', el => el.dir), locale === 'ar' ? 'rtl' : 'ltr');
      for (let i = 0; i < 6; i++) {
        await p.keyboard.press('Tab');
        assert.equal(await p.evaluate(() => document.querySelector('#settings').contains(document.activeElement)), true);
      }
      await p.keyboard.down('Control');
      await p.keyboard.press('k');
      await p.keyboard.up('Control');
      assert.equal(await p.$eval('#overlay', el => el.hidden), true, 'search shortcut stays in the modal');
      await p.click('#settings-close');
      assert.equal(await p.$eval('#settings', el => el.open), false);
      assert.equal(await p.$eval(opener, el => el === document.activeElement), true);
      assert.equal(await p.$eval('#composer', el => el.value), draft);
      await p.focus('#composer');
      await p.keyboard.press('Escape');
      assert.equal(await p.$eval('#edit-bar', el => el.hidden), true, 'Escape still cancels when focused in the editor');
      await p.close();
    }
    assert.deepEqual(errors, []);
    console.log('Settings keyboard, focus restoration and draft preservation passed in English and Arabic.');
  } finally { await b.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
