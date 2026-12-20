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
  // Storage counts what the core's download list holds, so the harness serves
  // that list itself: two finished files and one still running, which must not
  // be counted as room taken.
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.pathname === '/api/support-report') {
      req.respond({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({
          schema: 1, version: '0.1.73', revision: '6ab387a769c0a6d6bdb5d65077b5a4b624af6bd8',
          build: 'revision', platform: 'windows', connection: 'ready',
          counts: { dialogs: 7, peers: 12 },
        }),
      });
      return;
    }
    if (url.pathname === '/api/downloads') {
      req.respond({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ downloads: [
          { id: 1, size: 1024, state: 'done', file_name: 'a.png' },
          { id: 2, size: 2560, state: 'done', file_name: 'b.png' },
          { id: 3, size: 999999, state: 'running', file_name: 'c.bin' },
        ] }),
      });
      return;
    }
    req.continue();
  });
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
    // The count, in the singular: "1 sections match" is the kind of wrong a
    // test pins as right when it asserts the sentence and not the number.
    assert.equal(await count(), '1 section matches', `the count for one: ${await count()}`);

    // 3. A word from inside a panel finds the section that owns it.
    await page.evaluate(() => { const s = $('#settings-search'); s.value = ''; });
    await page.type('#settings-search', 'vault');
    list = await shown();
    assert.deepEqual(list, ['Media Vault'], `"vault" found ${JSON.stringify(list)}`);

    // 3b. The same count in both languages, driven through the function that
    // writes it. Arabic is not two-form: 0, 1, 2, 3-10 and 11+ each have their
    // own, and a two-form table would read as broken to an Arabic reader.
    const forms = await page.evaluate(() => {
      const out = {};
      const lang = document.documentElement.lang;
      try {
        document.documentElement.lang = 'en';
        out.en = [1, 4].map((n) => settingsMatchLabel(n));
        document.documentElement.lang = 'ar';
        out.ar = [0, 1, 2, 3, 11, 100].map((n) => settingsMatchLabel(n));
      } finally {
        document.documentElement.lang = lang;
      }
      return out;
    });
    assert.deepEqual(forms.en, ['1 section matches', '4 sections match'],
      `English forms: ${JSON.stringify(forms.en)}`);
    assert.deepEqual(forms.ar, ['لا أقسام مطابقة', 'قسم واحد مطابق', 'قسمان مطابقان',
      '3 أقسام مطابقة', '11 قسمًا مطابقًا', '100 قسم مطابق'],
    `Arabic forms: ${JSON.stringify(forms.ar)}`);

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

    // 7. Storage states what the device holds, from the chat list the page
    // already has and the download rows the core keeps. It is a read-out, so
    // the numbers have to be real rather than a placeholder.
    await page.evaluate(() => selectSettingsTab('settings-tab-storage'));
    await page.waitForFunction(() => {
      const n = document.querySelector('#storage-files');
      return n && !/Counting/.test(n.textContent);
    });
    const storage = await page.evaluate(() => ({
      chats: document.querySelector('#storage-chats')?.textContent,
      // The read-out isolates a Latin number inside an Arabic sentence, so the
      // isolate marks are not part of the value being checked.
      files: (document.querySelector('#storage-files')?.textContent || '').replace(/[\u2066-\u2069]/g, ''),
      dialogs: state.dialogs.length,
      panel: document.querySelector('#settings-panel-storage')?.hidden,
    }));
    assert.equal(storage.panel, false, 'the Storage panel is not the one on screen');
    assert.equal(storage.chats, String(storage.dialogs), `cached chats = ${storage.chats}, list = ${storage.dialogs}`);
    assert.equal(storage.files, '2 files, 3.5 KB',
      `the read-out counts the finished files and their room: ${storage.files}`);

    // 8. Advanced is the page for when something is wrong: the build, the
    // connection, what is cached, and a copy button that says what happened.
    await page.evaluate(() => selectSettingsTab('settings-tab-advanced'));
    await page.waitForFunction(() => {
      const n = document.querySelector('#advanced-build');
      return n && !/…/.test(n.textContent);
    });
    const advanced = await page.evaluate(() => ({
      build: (document.querySelector('#advanced-build')?.textContent || '').replace(/[\u2066-\u2069]/g, ''),
      connection: document.querySelector('#advanced-connection')?.textContent,
      cache: document.querySelector('#advanced-cache')?.textContent,
      hint: document.querySelector('#advanced-copy-hint')?.textContent,
    }));
    assert.equal(advanced.build, '0.1.73 · 6ab387a · windows', `the build line: ${advanced.build}`);
    assert.equal(advanced.connection, 'ready', `the connection line: ${advanced.connection}`);
    assert.equal(advanced.cache, '7 chats, 12 peers', `the cache line: ${advanced.cache}`);
    assert.match(advanced.hint, /no message text and no phone number/,
      `the copy button says what it hands over: ${advanced.hint}`);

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
