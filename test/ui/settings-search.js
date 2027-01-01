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
  const errors = [], posts = [];
  page.on('request', req => { if (req.method() === 'POST') posts.push(new URL(req.url()).pathname); });
  page.on('pageerror', (e) => errors.push(String(e)));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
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

    const search = async (query) => {
      await page.focus('#settings-search');
      await page.keyboard.down('Control');
      await page.keyboard.press('a');
      await page.keyboard.up('Control');
      await page.keyboard.sendCharacter(query);
    };
    // One read. Focus lands synchronously when a result is activated, so a
    // wait here would only hide the case this file exists to catch - the
    // failing Arabic case was not a slow focus but a switch that was still
    // disabled, and its case now waits for the switch instead.
    const focusedTab = () => page.evaluate(() => document.activeElement.id);
    const matches = ['settings-tab-storage', 'settings-tab-privacy', 'settings-tab-advanced'];
    const visibleTabIds = () => page.$$eval('.settings-tab:not([hidden])', tabs => tabs.map(tab => tab.id));

    await search('local');
    assert.deepEqual(await visibleTabIds(), matches);
    await page.keyboard.press('Enter');
    assert.equal(await focusedTab(), matches[0]);
    await page.keyboard.press('ArrowDown');
    assert.equal(await focusedTab(), matches[1], 'Down skips filtered-out Settings tabs');
    await page.keyboard.press('End');
    assert.equal(await focusedTab(), matches[2], 'End reaches the last matching tab');
    await page.keyboard.press('Home');
    assert.equal(await focusedTab(), matches[0]);


    // Direct control search retains section navigation for broad queries but
    // reveals and focuses an unambiguous real control without changing it.
    const results = () => page.$$eval('#settings-control-results button', buttons =>
      buttons.map(button => ({ id: button.dataset.settingControl, text: button.textContent.trim() })));
    const radiusBefore = await page.$eval('#bubble-radius', n => n.value);
    const beforePosts = posts.length;
    await search('Message bubble radius');
    assert.deepEqual((await results()).map(r => r.id), ['bubble-radius'], 'exact labeled radius result');
    assert.equal(await selected(), 'Appearance');
    await page.keyboard.press('Enter');
    assert.equal(await focusedTab(), 'bubble-radius', 'Enter focuses the exact unambiguous control');
    assert.equal(await page.$eval('#bubble-radius', n => n.value), radiusBefore);
    assert.equal(await page.$eval('#bubble-radius', n => n.closest('.setting-row').dataset.settingsSearchTarget), '1');


    // An option can disappear while the query is still open. The result
    // retires in place; focus on a removed result returns to search.
    await page.focus('#settings-control-results [data-setting-control="bubble-radius"]');
    await page.evaluate(() => { $('#bubble-radius').closest('.setting-row').hidden = true; });
    await page.waitForFunction(() => !document.querySelector('#settings-control-results [data-setting-control="bubble-radius"]'));
    assert.equal(await focusedTab(), 'settings-search', 'hidden result retires and restores search focus');
    await page.evaluate(() => { $('#bubble-radius').closest('.setting-row').hidden = false; });
    await page.waitForFunction(() => !!document.querySelector('#settings-control-results [data-setting-control="bubble-radius"]'));

    // Dummy private session labels/actions and an input's value must not
    // become direct search results, even if present in the local DOM.
    const privateMatches = await page.evaluate(() => {
      const list = $('#sessions-list'), li = document.createElement('li');
      const label = document.createElement('label'), input = document.createElement('input'), button = document.createElement('button');
      label.htmlFor = input.id = 'fixture-private-session';
      label.textContent = 'DUMMY PRIVATE SESSION';
      button.id = 'fixture-private-action';
      button.textContent = 'DUMMY PRIVATE SESSION ACTION';
      li.append(label, input, button);
      list.append(li);
      const privateRows = findSettingsControls($('#settings-tab-account'), $('#settings-panel-account'), 'dummy private session').length;
      li.remove();
      const secret = $('#proxy-secret'), saved = secret.value;
      secret.value = 'DUMMY-FIELD-VALUE-ONLY';
      const privateValue = findSettingsControls($('#settings-tab-advanced'), $('#settings-panel-advanced'), 'dummy-field-value-only').length;
      secret.value = saved;
      return [privateRows, privateValue];
    });
    assert.deepEqual(privateMatches, [0,0], 'private device/session rows and input values never become direct results');

    const ghostBefore = await page.$eval('#ghost-read', n => n.checked);
    await search('Hide that I read messages');
    assert.deepEqual((await results()).map(r => r.id), ['ghost-read']);
    await page.click('#settings-control-results [data-setting-control="ghost-read"]');
    assert.equal(await focusedTab(), 'ghost-read', 'result click focuses the real switch');
    assert.equal(await page.$eval('#ghost-read', n => n.checked), ghostBefore, 'finding a switch never toggles it');
    assert.equal(posts.length, beforePosts, 'finding a control sends no setting mutation');

    // A conditional control cannot be exposed just because its label is in
    // the panel markup. The bridge-only pane remains absent as before.
    await page.evaluate(() => { $('#proxy-username-row').hidden = true; });
    await search('proxy username');
    assert.ok(!(await results()).some(r => r.id === 'proxy-username'), 'hidden proxy field not offered');
    await search('download folder');
    assert.ok(!(await results()).some(r => r.id.startsWith('download-')), 'unavailable bridge controls not offered');
    await page.focus('#settings-search');
    await page.keyboard.press('Escape');
    assert.equal((await results()).length, 0);
    assert.equal(await page.$$eval('[data-settings-search-target]', nodes => nodes.length), 0);

    // 4. Nothing matching is said in words, and the page does not pretend to
    // have a section selected.
    await page.evaluate(() => { const s = $('#settings-search'); s.value = ''; });
    await page.type('#settings-search', 'zzzz');
    assert.deepEqual(await shown(), [], 'a miss showed sections anyway');
    assert.equal(await page.$$eval('#settings [role=tabpanel]:not([hidden])', nodes => nodes.length), 0);
    assert.equal(await page.$$eval('#settings .settings-tab[aria-selected=true]', nodes => nodes.length), 0);
    assert.equal(await page.$$eval('#settings .settings-tab[tabindex="0"]', nodes => nodes.length), 0);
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
    // connection and what is cached, with the support report left where it can
    // be read before it is copied. There is no copy button here, and the case
    // below asserts that the one the panel used to promise is still absent.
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
    assert.match(advanced.hint, /read it before copying it/,
      `Advanced points at the reviewed report instead of copying it: ${advanced.hint}`);
    // There is one copy path, and it is the reviewed one on the Updates page.
    // A second button here handed over the raw endpoint reply, which a field
    // added later could ride out on.
    const copyPaths = await page.evaluate(() => ({
      advanced: !!document.querySelector('#advanced-copy'),
      reviewed: !!document.querySelector('#review-support-report') && !!document.querySelector('#copy-support-report'),
      rawOnScreen: /"schema"|"revision"/.test(document.querySelector('#settings-panel-advanced').textContent),
    }));
    assert.equal(copyPaths.advanced, false, 'Advanced grew a second copy path again');
    assert.equal(copyPaths.reviewed, true, 'the reviewed report flow is missing');
    assert.equal(copyPaths.rawOnScreen, false, 'Advanced is showing raw report text');

    // A reply that arrives after the reader left Advanced is dropped: the
    // numbers belong to the panel and the profile that asked for them.
    let releaseReport;
    const heldReport = new Promise((resolve) => { releaseReport = resolve; });
    await page.setRequestInterception(false);
    await page.setRequestInterception(true);
    page.removeAllListeners('request');
    page.on('request', async (req) => {
      const url = new URL(req.url());
      if (url.pathname === '/api/support-report') {
        await heldReport;
        req.respond({
          status: 200, contentType: 'application/json',
          body: JSON.stringify({ schema: 1, version: '9.9.9', revision: 'deadbeefcafe', platform: 'plan9', connection: 'ready', counts: { dialogs: 1, peers: 2 } }),
        });
        return;
      }
      req.continue();
    });
    await page.evaluate(() => { selectSettingsTab('settings-tab-appearance'); selectSettingsTab('settings-tab-advanced'); });
    await wait(120);
    await page.evaluate(() => selectSettingsTab('settings-tab-appearance'));
    releaseReport();
    await wait(500);
    const lateReport = await page.evaluate(() => ({
      build: document.querySelector('#advanced-build')?.textContent,
      panelHidden: document.querySelector('#settings-panel-advanced')?.hidden,
    }));
    assert.equal(lateReport.panelHidden, true, 'the reader is still on Advanced');
    // The fields are cleared on leaving and nothing may redraw them: neither the
    // late answer nor a failure notice for a panel that is no longer open.
    assert.equal(lateReport.build, '…',
      `a reply for a panel the reader left was drawn anyway: ${lateReport.build}`);

    // The reviewed report keeps only the fields it names: a field added to the
    // endpoint later cannot reach the clipboard by being unlisted.
    const reviewed = await page.evaluate(() => {
      const info = {
        schema: 1, version: '0.1.73', revision: 'x'.repeat(40), build: 'revision', platform: 'windows',
        connection: 'ready', counts: { dialogs: 3, peers: 4 },
        operations: { upload: { successes: 1, failures: 0 }, thumbnail: { successes: 2, failures: 1 } },
        extra_secret: 'SHOULD-NOT-BE-COPIED',
      };
      const text = supportReportText(info) || '';
      return { hasExtra: text.includes('SHOULD-NOT-BE-COPIED'), hasVersion: text.includes('0.1.73') };
    });
    assert.equal(reviewed.hasExtra, false, 'an unlisted field reached the reviewed report');
    assert.equal(reviewed.hasVersion, true, 'the reviewed report lost its own fields');

    // Storage's two toggle labels wrap their inputs instead of naming a
    // 'for' attribute. Both are real label associations, and should be
    // searchable in English and Arabic by label or by the stable alias.
    const implicitFailures = [];
    const searchPosts = [];
    page.on('request', req => { if (req.method() === 'POST') searchPosts.push(new URL(req.url()).pathname); });
    // A switch is disabled until the core has answered with its rules, and a
    // disabled control cannot take focus: activating its result leaves focus on
    // the row, which is correct behaviour and not what this case is about. So
    // the case waits for the switch to be enabled before it takes the checked
    // baseline and activates the result, and it fails on focus rather than on
    // how long the rules took to arrive.
    // The switches are disabled until the rules arrive, and that read has three
    // terminal states: rules loaded and the switches enabled, rules failed with
    // the panel's own line saying so, or still loading. Waiting for "enabled"
    // collapses the other two into a timeout, and a failure mode that is a
    // duration is one that gets explained away as flakiness. So the case waits
    // for a terminal state and then asserts which one it is - on the failure
    // path it fails quoting the app's own words.
    // What the page actually looks like when the switch cannot be used. On a
    // timeout this is printed, because "present but disabled" and "filtered out
    // of the panel" are the same 10 seconds and different bugs.
    const switchState = (id) => page.evaluate((sel) => {
      const el = document.querySelector(sel);
      const line = document.querySelector('#auto-download-status');
      const input = document.querySelector('#settings-search');
      return {
        exists: !!el,
        disabled: el ? !!el.disabled : null,
        hidden: el ? !!el.closest('[hidden]') : null,
        status: line ? line.textContent.trim() : '',
        query: input ? input.value : '',
      };
    }, '#' + id);
    const switchReady = async (id) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await page.waitForFunction((sel) => {
            const el = document.querySelector(sel);
            if (!el) return false;
            if (!el.disabled) return true;
            const line = document.querySelector('#auto-download-status');
            return !!line && !!line.textContent.trim();
          }, { timeout: 15000 }, '#' + id);
          break;
        } catch (err) {
          const state = await switchState(id);
          // A test may retry its own mistakes and never the app's. The retry is
          // for a page a person could not have been looking at: a search box
          // still holding text across a section boundary, which is what leaves
          // the panel narrowed and the switch out of reach. If the panel
          // reached its own terminal failure - it says so in its status line -
          // that is the bug this case exists to catch, and retrying it would
          // turn the one class of failure it was built to see into a green.
          const harnessState = !!state.query.trim();
          if (!harnessState || attempt === 1) {
            throw new Error(`the ${id} switch never became usable: ` + JSON.stringify(state));
          }
          // Clear the filter and open the tab again rather than waiting longer:
          // a longer wait makes the same failure slower and calls it fixed.
          await page.evaluate(() => {
            const input = document.querySelector('#settings-search');
            if (input) {
              input.value = '';
              input.dispatchEvent(new Event('input', { bubbles: true }));
            }
          });
          await visitStorage();
        }
      }
      const state = await switchState(id);
      assert.equal(state.disabled, false,
        `the download rules did not load, so the switch cannot take focus: "${state.status}"`);
    };
    // A real visit to the tab the switches live on, before the case: the rules
    // are read when the panel is visited, and a person reaches the switch by
    // opening that panel rather than by being talked into a state by a harness.
    const visitStorage = async () => {
      // The harness owns this box. A query left in it narrows the panel, and a
      // narrowed panel can hide the tab this function exists to open - so it is
      // cleared here rather than left to whichever case ran before. A filter
      // this file set is our mistake, not the app's.
      await page.evaluate(() => {
        const input = document.querySelector('#settings-search');
        if (input && input.value) {
          input.value = '';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
      });
      const state = await page.evaluate(() => {
        const tab = document.querySelector('#settings-tab-storage');
        const input = document.querySelector('#settings-search');
        return {
          tabExists: !!tab,
          tabHidden: tab ? !!(tab.hidden || tab.closest('[hidden]')) : null,
          laidOut: tab ? tab.getClientRects().length > 0 : false,
          query: input ? input.value : null,
        };
      });
      if (!state.laidOut) {
        // Two different bugs read the same way from a browser: a filter the
        // harness left set, and a panel the app did not draw. The message says
        // which, and carries what it looked at.
        const why = state.query ? `the search box still held "${state.query}"`
          : !state.tabExists ? 'the settings panel has no Storage tab'
            : 'the Storage tab was in the panel but not laid out';
        throw new Error(`the Storage tab could not be opened, so the switch was never reachable: ${why} ${JSON.stringify(state)}`);
      }
      await page.click('#settings-tab-storage');
      await page.waitForSelector('#auto-download-videos', { visible: true });
    };
    const implicitSearch = async lang => {
      await visitStorage();
      for (const id of ['auto-download-videos', 'auto-download-voice']) {
        await switchReady(id);
        const info = await page.$eval('#' + id, el => ({
          label: el.labels[0].textContent.trim(),
          implicit: !el.labels[0].hasAttribute('for') && el.labels[0].control === el,
          checked: el.checked,
        }));
        assert.equal(info.implicit, true);
        if (lang === 'ar') assert.match(info.label, /[\u0600-\u06ff]/);
        else assert.doesNotMatch(info.label, /[\u0600-\u06ff]/);
        for (const [query, key] of [[id.replace(/-/g, ' '), true], [info.label, false]]) {
          await search(query);
          const list = (await results()).map(r => r.id);
          if (!list.includes(id)) {
            implicitFailures.push({lang, id, query, list});
            continue;
          }
          const selector = '#settings-control-results [data-setting-control="' + id + '"]';
          if (key) {
            assert.deepEqual(list, [id], 'unique alias has one direct result');
            await page.keyboard.press('Enter');
          } else {
            const fits = await page.$eval(selector, el => {
              const r = el.getBoundingClientRect();
              return r.left >= 0 && r.right <= innerWidth && r.width > 24;
            });
            assert.equal(fits, true, 'direct result fits the viewport');
            await page.click(selector);
          }
          assert.equal(await focusedTab(), id, lang + ' finds and focuses the exact switch');
          assert.equal(await page.$eval('#' + id, el => el.checked), info.checked, 'search never toggles a switch');
        }
      }
      await page.focus('#settings-search');
      await page.keyboard.press('Escape');
    };
    await implicitSearch('en');

    // Exercise actual translated panel labels, not just the direction flag.
    await page.setViewport({ width: 390, height: 660 });
    await page.evaluate(() => { LANG = 'ar'; applyLocale(); });
    await page.waitForSelector('#settings [role=tablist][aria-orientation=horizontal]');
    await search('محلي');
    const arabicMatches = [matches[0], 'settings-tab-account', matches[1], matches[2]];
    assert.deepEqual(await visibleTabIds(), arabicMatches, 'Arabic matches the localized panel text');
    await page.keyboard.press('Enter');
    assert.equal(await focusedTab(), matches[0]);
    await page.keyboard.press('ArrowLeft');
    assert.equal(await focusedTab(), arabicMatches[1], 'RTL Left advances to the next visible tab');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await focusedTab(), matches[1], 'RTL Left skips the filtered tabs before Privacy');
    await page.keyboard.press('End');
    assert.equal(await focusedTab(), matches[2]);
    await page.focus('#settings-search');
    await page.keyboard.press('Escape');
    assert.equal((await visibleTabIds()).length, all.length);


    const arRadius = await page.$eval('label[for="bubble-radius"] strong', el => el.textContent);
    assert.match(arRadius, /[\u0600-\u06FF]/, 'radius label uses actual Arabic locale');
    await search(arRadius);
    assert.deepEqual((await results()).map(r => r.id), ['bubble-radius']);
    assert.ok(await page.$eval('#settings-control-results [data-setting-control="bubble-radius"]', el => {
      const r = el.getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && r.width > 24;
    }), 'direct Arabic result fits the compact viewport');
    assert.equal(await page.$eval('#settings-control-results', el => el.getAttribute('aria-label')), 'عناصر التحكم المطابقة');
    await page.click('#settings-control-results [data-setting-control="bubble-radius"]');
    assert.equal(await focusedTab(), 'bubble-radius', 'RTL direct result focuses real control');
    assert.equal(await page.$eval('#bubble-radius', el => el.value), radiusBefore);
    await page.focus('#settings-search');
    await page.keyboard.press('Escape');
    assert.equal((await results()).length, 0);

    await implicitSearch('ar');
    // Search names as people type them: optional Arabic vowel marks need not
    // be entered, and should not change the original label or its setting.
    const peerLabel = await page.$eval('label[for="show-peer-id"] strong', el => el.textContent);
    const peerBefore = await page.$eval('#show-peer-id', el => el.checked);
    const plainPeerLabel = 'إظهار معرف المحادثة في الملف الشخصي';
    for (const query of [plainPeerLabel, 'إظـهٰار معرف المحادثة في الملف الشخصي', 'إِظهار مُعرِّف المحادثة في الملف الشخصي']) {
      await search(query);
      const items = await results();
      assert.deepEqual(items.map(item => item.id), ['show-peer-id'], 'Arabic query: ' + query);
      assert.ok(items[0].text.includes(peerLabel), 'display the original translated label');
      await page.keyboard.press('Enter');
      assert.equal(await focusedTab(), 'show-peer-id');
      assert.equal(await page.$eval('#show-peer-id', el => el.checked), peerBefore);
    }
    for (const letter of ['آ', 'أ', 'إ']) {
      assert.equal(await page.evaluate(c => settingsSearchText(c), letter), letter);
    }

    // The marks the owner named alongside the vowel marks: maddah above, hamza
    // above and hamza below. A query carrying them finds the label, and the mark
    // is what is stripped - the letter it sat on is not, and a hamza that is a
    // letter of its own still tells two words apart, which the loop above holds.
    for (const [mark, name] of [['\u0653', 'maddah above'], ['\u0654', 'hamza above'], ['\u0655', 'hamza below']]) {
      assert.equal(await page.evaluate(m => settingsSearchText('ه' + m), mark), 'ه',
        name + ' is ignored and its letter is kept');
      await search(plainPeerLabel.replace('ه', 'ه' + mark));
      assert.deepEqual((await results()).map(item => item.id), ['show-peer-id'],
        name + ' in a query still finds the label');
    }
    // The other direction: a label that carries the marks is still found by a
    // plain query. The real labels are not changed for a test, so this is asked
    // of the normalisation itself: the plain query has to be contained in the
    // marked label, not only the other way round.
    for (const [mark, name] of [['\u0653', 'maddah above'], ['\u0654', 'hamza above'], ['\u0655', 'hamza below']]) {
      const contained = await page.evaluate(([plain, m]) => {
        const marked = plain.replace('ه', 'ه' + m);
        return settingsSearchText(marked).includes(settingsSearchText(plain));
      }, [plainPeerLabel, mark]);
      assert.equal(contained, true, 'a label carrying ' + name + ' is still found by the plain query');
    }
    await search(plainPeerLabel);
    assert.deepEqual((await results()).map(item => item.id), ['show-peer-id'],
      'the plain label still finds itself after the marks were added to the strip list');

    // NFKC composes a decomposed alef plus hamza into a single letter, so the
    // hamza letters stay distinct from the bare letter they are built from: a
    // search for the bare alef must not find the hamza one, and the composed and
    // decomposed spellings of the same letter must match each other.
    for (const [base, composed, name] of [
      ['ا', 'أ', 'alef with hamza above'],
      ['ا', 'إ', 'alef with hamza below'],
      ['و', 'ؤ', 'waw with hamza'],
      ['ي', 'ئ', 'yeh with hamza'],
    ]) {
      const decomposed = composed.normalize('NFD');
      assert.equal(await page.evaluate(c => settingsSearchText(c), decomposed),
        await page.evaluate(c => settingsSearchText(c), composed),
        'a decomposed ' + name + ' matches its composed spelling');
      assert.notEqual(await page.evaluate(c => settingsSearchText(c), composed),
        await page.evaluate(c => settingsSearchText(c), base),
        name + ' is not the bare letter: the hamza rule is unchanged');
    }
    await search('إظهار محرك المحادثة في الملف الشخصي');
    assert.deepEqual(await results(), [], 'different Arabic letters are not equivalent');

    assert.deepEqual(searchPosts, [], 'searching never sends a mutation');
    assert.deepEqual(implicitFailures, [], 'implicit label searches must offer their real controls: ' + JSON.stringify(implicitFailures));


    // Dot's reproduction, as a case rather than a story, run once per locale
    // explicitly. The rules are held, so the switch is disabled; activating its
    // result must leave focus on the highlighted row that holds that exact
    // switch, because a disabled control cannot take focus. Once the rules land,
    // the same activation focuses the switch. Neither activation may change what
    // the switch says or send anything: a switch found by a search is not a
    // switch the search is allowed to flip.
    const rules = await (await fetch(new URL('/api/auto-download', process.argv[2]))).json();
    const heldCase = async (locale) => {
      const held = await browser.newPage();
      await held.setViewport({ width: 390, height: 660 });
      let releaseRules = null;
      const heldPosts = [];
      held.on('request', (req) => { if (req.method() === 'POST') heldPosts.push(new URL(req.url()).pathname); });
      await held.setRequestInterception(true);
      held.on('request', (req) => {
        const url = new URL(req.url());
        if (url.pathname === '/api/auto-download' && !releaseRules) {
          // Hold the answer the switch is waiting for. Nothing about the page
          // changes until the release below, which is the point.
          releaseRules = () => req.continue();
          return;
        }
        req.continue();
      });
      await held.goto(process.argv[2], { waitUntil: 'domcontentloaded' });
      await held.waitForFunction(() => state.status?.state === 'ready');
      // The locale is set here rather than inherited: this page shares storage
      // with the cases above, and a held case that quietly ran in the other
      // language would be a different case wearing this one's name.
      await held.evaluate((l) => { LANG = l; applyLocale(); }, locale);
      await held.evaluate(() => openSettingsAndExtras());
      await held.waitForSelector('#settings-search', { visible: true });
      await held.focus('#settings-search');
      await held.keyboard.down('Control');
      await held.keyboard.press('a');
      await held.keyboard.up('Control');
      await held.keyboard.sendCharacter('auto download videos');
      await held.waitForFunction(() => !!document.querySelector('#settings-control-results [data-setting-control="auto-download-videos"]'));
      const rowState = () => held.evaluate(() => {
        const sw = document.querySelector('#auto-download-videos');
        const row = sw && sw.closest('.setting-row');
        const focusedRow = document.activeElement && document.activeElement.closest('.setting-row');
        return {
          checked: sw ? !!sw.checked : null,
          disabled: sw ? !!sw.disabled : null,
          highlighted: row ? row.dataset.settingsSearchTarget === '1' : null,
          holdsThisSwitch: !!(row && row.contains(sw)),
          sameRow: !!(row && focusedRow === row),
          focusId: document.activeElement ? (document.activeElement.id || document.activeElement.className || document.activeElement.tagName) : '',
        };
      });
      const before = await rowState();
      assert.equal(before.disabled, true,
        `${locale}: the switch is disabled until the rules arrive, which is the state this case needs`);
      assert.equal(before.holdsThisSwitch, true, `${locale}: the row holding this switch is the one the search found`);
      await held.keyboard.press('Enter');
      const during = await rowState();
      assert.notEqual(during.focusId, 'auto-download-videos',
        `${locale}: a disabled switch cannot take focus, so the activation must not claim it did: ${during.focusId}`);
      assert.equal(during.sameRow, true,
        `${locale}: focus stays on the highlighted row holding this switch while it is disabled (focus was on ${during.focusId})`);
      // The highlight is the row the search revealed, not any row that happens
      // to hold a control: it is set when the result is activated, and it must
      // land on the switch's own row rather than a neighbouring one.
      assert.equal(during.highlighted, true,
        `${locale}: the revealed row is the highlighted one, and it is the row holding this switch`);
      assert.equal(during.checked, before.checked, `${locale}: finding a switch does not change what it says`);
      assert.equal(releaseRules !== null, true, `${locale}: the rules request was held rather than answered`);
      releaseRules();
      await held.waitForFunction(() => {
        const el = document.querySelector('#auto-download-videos');
        return !!el && !el.disabled;
      }, { timeout: 10000 });
      // The baseline comes from the rules that were actually returned, read
      // after they landed: before the release there is nothing to compare to,
      // which is why the held state only asserts that it did not change.
      const released = await rowState();
      assert.equal(released.checked, !!rules.videos,
        `${locale}: the switch shows the rule that was returned, not a default`);
      await held.focus('#settings-search');
      await held.keyboard.press('Enter');
      const after = await rowState();
      assert.equal(after.focusId, 'auto-download-videos',
        `${locale}: once the rules have arrived the same activation focuses the switch`);
      assert.equal(after.checked, released.checked, `${locale}: activating the switch through the search does not flip it`);
      // Zero writes to the switch's own route across both activations. Opening
      // the chat posts /api/read, which is the page marking the chat read and
      // nothing to do with the switch, so the assertion is scoped to the route
      // a flipped switch would use and names everything else it saw.
      const switchWrites = heldPosts.filter((p) => p === '/api/auto-download');
      assert.deepEqual(switchWrites, [],
        `${locale}: activating the switch through a search must not write it; posts seen: ${heldPosts.join(', ') || 'none'}`);
      await held.close();
    };
    await heldCase('en');
    await heldCase('ar');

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
