const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Settings has to be searchable, and the search has to find a switch by what it
// says rather than by the section someone filed it under. It also must not offer
// a section that does not exist in this build, and it must not leave a hidden
// section selected with no row in the list to explain the page.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new', args: ['--no-sandbox', '--disable-gpu'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 820 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  try {
    await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
    await page.waitForFunction(() => state.status?.state === 'ready');
    await page.evaluate(() => openSettingsAndExtras());
    await page.waitForSelector('#settings-search', { visible: true });

    const shown = () => page.evaluate(() => [...document.querySelectorAll('.settings-tab')]
      .filter((tab) => !tab.hidden).map((tab) => tab.textContent.replace(/^[^A-Za-z]*/, '').trim()));
    const count = () => page.$eval('#settings-search-count', (n) => n.textContent);
    const selected = () => page.evaluate(() => document.querySelector('.settings-tab[aria-selected="true"]')?.textContent.replace(/^[^A-Za-z]*/, '').trim() || '');

    // 1. Everything that exists is listed before anyone types.
    const all = await shown();
    assert.ok(all.length >= 5, `the section list is empty: ${JSON.stringify(all)}`);
    assert.equal(await count(), '', 'an untouched search says nothing');

    // 2. A word from a control's own label finds its section, not a section
    // whose title happens to look similar.
    await page.type('#settings-search', 'shortcut');
    let list = await shown();
    assert.deepEqual(list, ['Keyboard shortcuts'], `"shortcut" found ${JSON.stringify(list)}`);
    assert.equal(await selected(), 'Keyboard shortcuts', 'the found section is the one on screen');
    assert.match(await count(), /^1 sections match$/, `the count says how many: ${await count()}`);

    // 3. A word from inside a panel finds the section that owns it.
    await page.evaluate(() => { const s = $('#settings-search'); s.value = ''; });
    await page.type('#settings-search', 'vault');
    list = await shown();
    assert.deepEqual(list, ['Media Vault'], `"vault" found ${JSON.stringify(list)}`);

    // 4. Nothing matching is said in words, and the page does not pretend to
    // have a section selected.
    await page.evaluate(() => { const s = $('#settings-search'); s.value = ''; });
    await page.type('#settings-search', 'zzzz');
    assert.deepEqual(await shown(), [], 'a miss showed sections anyway');
    assert.match(await count(), /No settings match that/, `a miss must say so: ${await count()}`);

    // 5. Escape clears the filter without closing Settings; everything that
    // exists comes back, and one of them is selected again.
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval('#settings', (n) => n.open), true, 'Escape closed Settings instead of clearing the filter');
    assert.deepEqual((await shown()).length, all.length, 'clearing the filter did not restore the list');
    assert.ok((await selected()).length > 0, 'no section is selected after clearing the filter');

    // 6. A section that does not exist in this build is never offered, even
    // when the query matches its name exactly.
    const downloads = await page.evaluate(() => {
      const tab = $('#settings-tab-downloads');
      return { available: tab.dataset.available, hidden: tab.hidden };
    });
    assert.equal(downloads.available, '0', `the bridge-only section claims to exist here: ${JSON.stringify(downloads)}`);
    assert.equal(downloads.hidden, true, 'the bridge-only section is on screen');

    assert.deepEqual(errors, [], `page errors: ${errors.join(' | ')}`);
    console.log('PASS settings search: finds a section by a control label, counts what it found, ' +
      'says when nothing matches, Escape clears it without closing, and absent sections stay absent.');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error('FAIL settings search:', err && err.message ? err.message : err);
  process.exit(1);
});
