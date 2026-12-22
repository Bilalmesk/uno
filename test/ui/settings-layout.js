const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const { overflow } = require('./overflow');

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
            // Reading view below 900 hides the sidebar and the gear on it: back first.
      if (await page.evaluate(() => {
        const gear = document.querySelector('#btn-settings');
        return !!gear && gear.getBoundingClientRect().width === 0;
      })) {
        await page.click('#chat-back');
        await page.waitForFunction(() => !document.querySelector('#app').classList.contains('reading'));
      }
      await page.click('#btn-settings');
      await page.waitForSelector('#settings[open]');
      // Measured, not scrollWidth: in Arabic the overflow leaves past the box's
      // start edge, which is the right, and scrollWidth does not grow for that.
      const settings = await overflow(page, '#settings');
      assert.equal(settings.horizontal, false, JSON.stringify(settings));
      const body = await overflow(page, '#settings .settings-body');
      assert.equal(body.horizontal, false, JSON.stringify(body));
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
      const stateOf = () => page.evaluate(() => ({
        visible: [...document.querySelectorAll('#settings [role="tabpanel"]:not([hidden])')].map(panel => panel.id),
        selected: [...document.querySelectorAll('#settings [role="tab"][aria-selected="true"]')].map(tab => tab.id),
        tabbable: [...document.querySelectorAll('#settings [role="tab"][tabindex="0"]')].map(tab => tab.id),
      }));
      const expectTab = async (key) => {
        assert.deepEqual(await stateOf(), {
          visible: ['settings-panel-' + key], selected: ['settings-tab-' + key], tabbable: ['settings-tab-' + key],
        });
        assert.equal(new URL(page.url()).hash, hash);
        const body = await overflow(page, '#settings .settings-body');
        assert.equal(body.horizontal, false, JSON.stringify(body));
      };
      assert.equal(await page.$eval('#btn-settings', el => el.textContent.trim()), lang === 'ar' ? 'الإعدادات' : 'Settings');
      assert.equal(await page.$eval('#settings [role="tablist"]', el => el.getAttribute('aria-orientation')), width < 620 ? 'horizontal' : 'vertical');
      await expectTab('appearance');
      await page.focus('#settings-tab-appearance');
      await page.keyboard.press(lang === 'ar' ? 'ArrowLeft' : 'ArrowDown');
      // Storage sits between Appearance and Account in the strip, so one step
      // from Appearance lands on Storage. The order below is the strip's own,
      // and a section inserted anywhere shows up here as a failing step rather
      // than as a silent reordering.
      await expectTab('storage');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'settings-tab-storage');
      // The strip ends on Keyboard shortcuts now, so End lands there and the
      // wrap-around comes back to it.
      await page.keyboard.press('End');
      await expectTab('shortcuts');
      await page.keyboard.press(lang === 'ar' ? 'ArrowLeft' : 'ArrowDown');
      await expectTab('appearance');
      await page.keyboard.press(lang === 'ar' ? 'ArrowRight' : 'ArrowUp');
      await expectTab('shortcuts');
      await page.keyboard.press('Home');
      await expectTab('appearance');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'settings-panel-appearance');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'theme');
      for (const key of ['privacy', 'vault', 'updates', 'appearance']) {
        await page.click('#settings-tab-' + key);
        await expectTab(key);
      }
      await page.click('#settings-tab-vault');
      await page.type('#tmdb-credential', 'synthetic test credential');
      await page.click('#settings-tab-appearance');
      assert.equal(await page.$eval('#tmdb-credential', el => el.getClientRects().length), 0);
      await page.click('#settings-tab-vault');
      assert.equal(await page.$eval('#tmdb-credential', el => el.value), 'synthetic test credential');
      await page.click('#settings-tab-appearance');
      if (process.env.UNO_SETTINGS_SHOTS) {
        await page.screenshot({ path: `${process.env.UNO_SETTINGS_SHOTS}/uno-settings-${lang}.png` });
      }
      await page.keyboard.press('Escape');
      await page.waitForSelector('#settings[open]', { hidden: true });
      assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-settings');
      assert.equal(await page.$eval('#tmdb-credential', el => el.value), '');
      await page.close();
    }
    for (const [lang, theme, start] of [['en', 'telegram-light', 1024], ['ar', 'telegram-dark', 550]]) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      await page.setViewport({ width: start, height: 700 });
      await page.evaluateOnNewDocument((lang, theme) => {
        localStorage.setItem('uno-lang', lang);
        // Chosen, not defaulted, so the one-time move of the old default stays out of it.
        localStorage.setItem('uno-theme', theme);
        localStorage.setItem('uno-theme-followed-default', '1');
      }, lang, theme);
      await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
            // Reading view below 900 hides the sidebar and the gear on it: back first.
      if (await page.evaluate(() => {
        const gear = document.querySelector('#btn-settings');
        return !!gear && gear.getBoundingClientRect().width === 0;
      })) {
        await page.click('#chat-back');
        await page.waitForFunction(() => !document.querySelector('#app').classList.contains('reading'));
      }
      await page.click('#btn-settings');
      await page.click('#settings-tab-vault');
      await page.type('#tmdb-credential', 'synthetic resize draft');
      const route = new URL(page.url()).hash;
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'tmdb-credential');
      await page.setViewport({ width: 360, height: 560 });
      await page.waitForFunction(() => {
        const nav = document.querySelector('#settings [role="tablist"]');
        const selected = nav.querySelector('[aria-selected="true"]');
        // Below 540px the tablist is display:contents, so its own box is
        // zero-sized and the box that actually clips the strip is its parent.
        // Measure against whichever of the two has a box: comparing a tab with
        // a zero-sized box fails for every layout, visible or not.
        const box = nav.getBoundingClientRect().width > 0 ? nav : nav.parentElement;
        const n = box.getBoundingClientRect(), s = selected.getBoundingClientRect();
        return s.left >= n.left + 3 && s.right <= n.right - 3;
      }, { timeout: 3000 });
      assert.deepEqual(await page.evaluate(() => ({
        active: document.activeElement.id,
        panel: document.querySelector('#settings [role="tabpanel"]:not([hidden])').id,
        tab: document.querySelector('#settings [role="tab"][aria-selected="true"]').id,
        draft: document.querySelector('#tmdb-credential').value,
      })), {
        active: 'tmdb-credential', panel: 'settings-panel-vault', tab: 'settings-tab-vault', draft: 'synthetic resize draft',
      });
      assert.equal(new URL(page.url()).hash, route);
      await page.focus('#settings-tab-vault');
      await page.keyboard.press(lang === 'ar' ? 'ArrowLeft' : 'ArrowRight');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'settings-tab-updates');
      assert.equal(await page.$eval('#settings-panel-updates', el => el.hidden), false);
      await page.keyboard.press('Escape');
      // The browser's own focus restore for a closed <dialog> lands on a later
      // frame, and this flow resizes the window while Settings is open, which
      // re-renders the sidebar. Wait for the focus rather than reading it in the
      // same tick: what matters is that it arrives at the control that opened it.
      await page.waitForFunction(() => ['btn-settings', 'chat-back'].includes(document.activeElement.id), { timeout: 2000 });
      // The rule: closing Settings returns focus to the control that opened it,
      // and when that control is not on screen - the sidebar is hidden here,
      // because this flow resized into reading view with the dialog open - to the
      // defined replacement, which is the way back to the list.
      const focus = await page.evaluate(() => ({
        active: document.activeElement.id,
        gearShown: document.getElementById('btn-settings').getBoundingClientRect().width > 0,
      }));
      assert.equal(focus.active, focus.gearShown ? 'btn-settings' : 'chat-back',
        'closing Settings returns focus to its opener, or to the defined replacement');
      await context.close();
    }
    console.log('Settings layout passed at desktop and compact widths, including RTL, section navigation, and visible selected tabs after resize.');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
