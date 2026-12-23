const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Folder icons (#415). Every folder in the rail has a visible glyph. Semantic
// glyphs come from the rules; automatic marks are stable, not necessarily unique.
//
// The folders Telegram supplies - Unread, Personal, Bots, Groups, Channels -
// arrive as ordinary filters with no emoticon, which is why every one of them
// used to be drawn as the same plain folder: a rail of identical rows says
// nothing about what any of them holds. Their meaning is read from the filter's
// own switches, not from its title, which is whatever language the folder was
// activated in. A folder whose rules name no meaning still gets a mark of its
// own from the palette, stable across other folders' changes; a folder a
// person has set by hand keeps that drawing, remembered per folder and per
// profile, and "Use Telegram icon" gives it back. Nothing here ever writes to
// the Telegram filter.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    defaultViewport: { width: 1120, height: 820 },
    args: ['--no-sandbox', '--disable-gpu'],
  });

  const dialog = (key, title, order) => ({
    peer: { key, title, kind: 'user' },
    dialog: { peer_key: key, order_ts: order, folder: 0, unread: 0 },
  });
  const dialogs = [dialog('user:1', 'One', 100), dialog('user:2', 'Two', 90)];

  // What Telegram sends for an account with its recommended folders activated,
  // beside custom folders of its own. "شخصي" is Telegram's Personal folder with the
  // title the account activated it under: the icon has to come from the rules,
  // because the title says nothing in a language the app reads.
  const filtersFor = () => ([
    { id: 12, title: 'Home', emoticon: '🏠', contacts: true },
    { id: 0 },
    { id: 41, title: 'Unread', exclude_read: true },
    { id: 42, title: 'شخصي', contacts: true },
    { id: 43, title: 'Bots', bots: true },
    { id: 44, title: 'Groups', groups: true },
    { id: 45, title: 'Channels', broadcasts: true },
    // Custom folders, including two IDs that collide in the current palette.
    // Each still has a visible glyph and remains independently actionable.
    { id: 40, title: 'Shared', include: ['user:1'] },
    { id: 47, title: 'Family', include: ['user:2'] },
    { id: 56, title: 'Neighbors', include: ['user:1'] },
    // A flag is not an Extended_Pictographic, so it is not drawn as text: the
    // folder falls back to what it means rather than vanishing.
    { id: 15, title: 'Morocco', emoticon: '🇲🇦', contacts: true },
    // A new folder with no rules at all.
    { id: 46, title: 'New folder' },
  ]);

  // The icon a folder is drawn with, as the page drew it: the key of the path
  // set, or the emoticon it was given as text.
  const iconOf = (page, id) => page.evaluate((tab) => {
    const chip = document.querySelector(`#folders [data-folder="${tab}"]`);
    const glyph = chip?.querySelector('.folder-icon');
    if (!glyph) return null;
    const svg = glyph.querySelector('path');
    return {
      svg: glyph.dataset.folderIcon || '',
      emoji: glyph.textContent || '',
      path: svg ? svg.getAttribute('d') : '',
      drawn: glyph.getBoundingClientRect().width > 0 && getComputedStyle(glyph).display !== 'none',
    };
  }, id);

  try {
    // 1. Every folder in the rail, at both widths and in both languages.
    for (const [lang, width] of [['en', 1120], ['ar', 1120], ['en', 430], ['ar', 430]]) {
      const name = `${lang} ${width}`;
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));
      let filters = filtersFor();
      await page.setViewport({ width, height: width < 900 ? 560 : 820 });
      await page.evaluateOnNewDocument((code) => localStorage.setItem('uno-lang', code), lang);
      await page.setRequestInterception(true);
      page.on('request', (req) => {
        if (new URL(req.url()).pathname !== '/api/dialogs') return req.continue();
        return req.respond({
          contentType: 'application/json',
          body: JSON.stringify({ dialogs, chat_folders: { filters } }),
        });
      });
      await page.goto(process.argv[2] || 'http://127.0.0.1:8947/', { waitUntil: 'networkidle2' });
      await page.waitForSelector('#folders [data-folder="telegram:40"]');
      assert.deepEqual(errors, [], `${name} raised no page error: ${errors.join(' | ')}`);

      // The folders Telegram supplies are told apart by what they are.
      assert.equal((await iconOf(page, 'telegram:41')).svg, 'unread', `${name}: Unread`);
      assert.equal((await iconOf(page, 'telegram:42')).svg, 'person', `${name}: Personal, titled in Arabic`);
      assert.equal((await iconOf(page, 'telegram:43')).svg, 'bot', `${name}: Bots`);
      assert.equal((await iconOf(page, 'telegram:44')).svg, 'groups', `${name}: Groups`);
      assert.equal((await iconOf(page, 'telegram:45')).svg, 'channels', `${name}: Channels`);
      // A synced emoticon still wins over the meaning, and a flag that cannot
      // be drawn falls through to it instead of leaving the row blank.
      assert.equal((await iconOf(page, 'telegram:12')).emoji, '🏠', `${name}: a synced emoticon is drawn as itself`);
      assert.equal((await iconOf(page, 'telegram:15')).svg, 'person', `${name}: a flag falls through to the meaning`);
      // Every custom folder is marked, including colliding defaults.
      const shared = await iconOf(page, 'telegram:40');
      const family = await iconOf(page, 'telegram:47');
      assert.ok(shared.svg && family.svg, `${name}: a folder with no meaning is still drawn: ${JSON.stringify([shared, family])}`);
      const neighbors = await iconOf(page, 'telegram:56');
      assert.ok(neighbors.svg && neighbors.drawn, `${name}: a colliding default is also drawn`);
      // A new folder is a plain folder, and it is never blank.
      assert.equal((await iconOf(page, 'telegram:46')).svg, 'folder', `${name}: a new folder`);
      // The app's own tabs keep their own glyphs.
      assert.equal((await iconOf(page, 'all')).svg, 'all', `${name}: All`);
      assert.equal((await iconOf(page, 'archive')).svg, 'archive', `${name}: Archive`);

      // Every icon is a real drawing, not an empty path: a missing key would
      // leave a chip with a box and no picture.
      const drawn = await page.$$eval('#folders .chip', (chips) => chips.map((chip) => {
        const glyph = chip.querySelector('.folder-icon');
        if (!glyph) return { name: '', tab: chip.dataset.folder };
        const box = glyph.getBoundingClientRect();
        const path = glyph.querySelector('path');
        return {
          tab: chip.dataset.folder,
          name: glyph.dataset.folderIcon || glyph.textContent,
          path: path ? path.getAttribute('d') : '',
          width: Math.round(box.width),
          display: getComputedStyle(glyph).display,
        };
      }));
      assert.ok(drawn.length >= 10, `${name}: every chip has an icon: ${drawn.length}`);
      for (const glyph of drawn) {
        assert.ok(glyph.name, `${name}: an icon has a name: ${JSON.stringify(glyph)}`);
        assert.ok(glyph.width > 0 && glyph.display !== 'none', `${name}: the icon is painted: ${JSON.stringify(glyph)}`);
        if (!/\p{Extended_Pictographic}/u.test(glyph.name)) {
          assert.ok(glyph.path && glyph.path.length > 8, `${name}: ${glyph.name} has a drawing`);
        }
      }

      // The marks the rail draws are all offered in the picker, so nothing on
      // screen is an icon a person cannot also choose.
      await page.evaluate(() => {
        const chip = document.querySelector('#folders [data-folder="telegram:43"]');
        chip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 }));
      });
      await page.waitForSelector('#folder-menu:not([hidden])');
      await page.click('#folder-menu [data-folder-action="icon"]');
      await page.waitForSelector('#folder-icon[open]');
      const offered = await page.$$eval('#folder-icon-grid [data-icon]', (els) => els.map((el) => el.dataset.icon));
      const onRail = [...new Set(drawn.filter((glyph) => glyph.tab.startsWith('telegram:'))
        .map((glyph) => glyph.name))].filter((key) => !/\p{Extended_Pictographic}/u.test(key));
      for (const key of onRail) assert.ok(offered.includes(key), `${name}: the picker offers ${key}: ${JSON.stringify(offered)}`);
      assert.equal(new Set(offered).size, offered.length, `${name}: the palette has no repeats`);
      // The picker opens on the folder's own drawing, marked as the drawing
      // rather than as a choice.
      assert.equal(await page.$eval('#folder-icon-grid [data-icon="bot"]', (el) => el.dataset.default), 'true',
        `${name}: the folder's own icon is marked in the picker`);
      assert.equal(await page.$eval('#folder-icon-grid [data-icon="bot"]', (el) => el.getAttribute('aria-pressed')), 'false',
        `${name}: and it is not reported as a choice`);
      await page.keyboard.press('Escape');

      // The name and the icon still sit on one axis in both directions: the
      // icon leads the row in the interface's direction. The compact rail draws
      // the icon alone, so there the icon is what the row is.
      const sides = await page.evaluate(() => {
        const chip = document.querySelector('#folders [data-folder="telegram:43"]');
        const label = chip.querySelector('.folder-label');
        const glyph = chip.querySelector('.folder-icon');
        return {
          label: Math.round(label.getBoundingClientRect().left),
          glyph: Math.round(glyph.getBoundingClientRect().left),
          labelShown: getComputedStyle(label).display !== 'none',
          glyphShown: getComputedStyle(glyph).display !== 'none',
          rtl: getComputedStyle(document.documentElement).direction === 'rtl',
        };
      });
      assert.equal(sides.rtl, lang === 'ar', `${name}: the interface direction is the one asked for`);
      assert.equal(sides.glyphShown, true, `${name}: the icon is drawn at this width: ${JSON.stringify(sides)}`);
      if (width >= 900) {
        assert.equal(sides.glyph < sides.label, lang === 'en', `${name}: the icon leads the row: ${JSON.stringify(sides)}`);
      } else {
        assert.equal(sides.labelShown, false, `${name}: the compact rail draws the icon alone: ${JSON.stringify(sides)}`);
      }
      assert.deepEqual(errors, [], `${name} still raised no page error`);

      await context.close();
    }

    // 2. The picker, on one page: a choice is remembered, and it is the folder's
    // to keep.
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    const writes = [];
    let filters = filtersFor();
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const path = new URL(req.url()).pathname;
      if (req.method() !== 'GET' && !path.startsWith('/api/read') && !path.startsWith('/api/draft')) writes.push(`${req.method()} ${path}`);
      if (path !== '/api/dialogs') return req.continue();
      return req.respond({
        contentType: 'application/json',
        body: JSON.stringify({ dialogs, chat_folders: { filters } }),
      });
    });
    await page.goto(process.argv[2] || 'http://127.0.0.1:8947/', { waitUntil: 'networkidle2' });
    await page.waitForSelector('#folders [data-folder="telegram:40"]');

    const openPicker = async (id) => {
      await page.evaluate((tab) => {
        const chip = document.querySelector(`#folders [data-folder="${tab}"]`);
        chip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 }));
      }, id);
      await page.waitForSelector('#folder-menu:not([hidden])');
      await page.click('#folder-menu [data-folder-action="icon"]');
      await page.waitForSelector('#folder-icon[open]');
    };

    // An unrelated choice must not reshuffle automatic marks, even if it
    // uses the exact icon of a neighboring folder. Reload and rename that
    // untouched folder as well: neither changes its ID or its meaning.
    const initialFamily = (await iconOf(page, 'telegram:47')).svg;
    const initialNeighbors = (await iconOf(page, 'telegram:56')).svg;
    assert.ok(initialNeighbors, 'the second custom folder also has a mark');
    assert.ok(initialFamily, 'the untouched folder has an automatic mark');
    await openPicker('telegram:43');
    await page.click(`#folder-icon-grid [data-icon="${initialFamily}"]`);
    assert.equal((await iconOf(page, 'telegram:43')).svg, initialFamily, 'the chosen mark is applied');
    assert.equal((await iconOf(page, 'telegram:47')).svg, initialFamily, 'another choice cannot reshuffle a default');
    assert.equal((await iconOf(page, 'telegram:56')).svg, initialNeighbors, 'another choice cannot reshuffle the second default');
    await page.keyboard.press('Escape');
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('#folders [data-folder="telegram:47"]');
    assert.equal((await iconOf(page, 'telegram:47')).svg, initialFamily, 'the default survives reload');
    filters = filtersFor().map(folder => folder.id === 47 ? { ...folder, title: 'العائلة Family links' } : folder);
    await page.evaluate(() => handleEvent('folders', null));
    await page.waitForFunction(() => document.querySelector('[data-folder="telegram:47"]')?.title === 'العائلة Family links');
    assert.equal((await iconOf(page, 'telegram:47')).svg, initialFamily, 'renaming without changing rules retains its mark');
    assert.equal((await iconOf(page, 'telegram:56')).svg, initialNeighbors, 'renaming a neighboring folder keeps this mark');
    await openPicker('telegram:43');
    await page.click('#folder-icon-telegram');
    assert.equal((await iconOf(page, 'telegram:43')).svg, 'bot', 'semantic icon returns on reset');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#folder-icon').open);
    filters = filtersFor();
    await page.evaluate(() => handleEvent('folders', null));
    await page.waitForFunction(() => document.querySelector('[data-folder="telegram:47"]')?.title === 'Family');

    await openPicker('telegram:40');
    const grid = await page.$$eval('#folder-icon-grid [data-icon]', (els) => els.map((el) => el.dataset.icon));
    for (const meaning of ['unread', 'person', 'people', 'bot', 'groups', 'channels']) {
      assert.ok(grid.includes(meaning), `the palette offers ${meaning}: ${JSON.stringify(grid)}`);
    }
    const actions = await page.$$eval('#folder-menu [data-folder-action]', (els) => els.map((el) => el.dataset.folderAction));
    assert.equal(actions[actions.length - 1], 'settings', 'settings stays last so the keyboard path does not move');

    // 3. Choosing an icon draws it on the chip and survives a reload.
    const focusedIcon = () => page.evaluate(() => document.activeElement.dataset.icon || '');
    for (const [key, iconName] of [['Space', 'bell'], ['Enter', 'star']]) {
      await page.focus(`#folder-icon-grid [data-icon="${iconName}"]`);
      await page.keyboard.press(key);
      assert.equal(await focusedIcon(), iconName, `${key} keeps focus on the activated option`);
    }
    assert.equal((await iconOf(page, 'telegram:40')).svg, 'star', 'the chosen icon is drawn');
    assert.equal(await page.$eval('#folder-icon-grid [data-icon="star"]', (el) => el.getAttribute('aria-pressed')), 'true',
      'the choice is announced, not only coloured');
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('#folders [data-folder="telegram:40"]');
    assert.equal((await iconOf(page, 'telegram:40')).svg, 'star', 'the choice is still there after a reload');

    // 4. "Use Telegram icon" gives the folder back what it means, not a plain
    // folder: a Bots folder returns to the robot.
    await openPicker('telegram:43');
    assert.equal(await page.$eval('#folder-icon-telegram', (el) => el.disabled), true,
      'there is nothing to undo for a folder that has no local icon');
    await page.click('#folder-icon-grid [data-icon="heart"]');
    assert.equal((await iconOf(page, 'telegram:43')).svg, 'heart', 'a meaning can be overridden');
    await page.focus('#folder-icon-telegram');
    await page.keyboard.press('Enter');
    assert.equal(await focusedIcon(), grid[0], 'disabling the active action returns focus to the choices');
    assert.equal((await iconOf(page, 'telegram:43')).svg, 'bot', 'and given back to what the folder means');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#folder-icon').open);

    // 5. A folder id that comes back with a different title is a different
    // folder: the icon chosen for the old one does not apply to it.
    filters = [{ id: 0 }, { id: 40, title: 'Recreated', include: ['user:1'] }];
    await page.evaluate(() => handleEvent('folders', null));
    await page.waitForFunction(() => document.querySelector('[data-folder="telegram:40"]')?.title === 'Recreated');
    const recreated = await iconOf(page, 'telegram:40');
    assert.ok(recreated.svg && recreated.svg !== 'star', `a reused folder id does not inherit the old folder's icon: ${JSON.stringify(recreated)}`);

    // 6. Reset clears every icon this profile set, and only then is it enabled.
    // What each folder draws without a choice is what it has to go back to.
    filters = filtersFor();
    await page.evaluate(() => handleEvent('folders', null));
    await page.waitForFunction(() => document.querySelector('[data-folder="telegram:40"]')?.title === 'Shared');
    await openPicker('telegram:41');
    await page.click('#folder-icon-grid [data-icon="gift"]');
    assert.equal((await iconOf(page, 'telegram:41')).svg, 'gift', 'a second folder can be set too');
    await page.focus('#folder-icon-reset');
    await page.keyboard.press('Enter');
    assert.equal(await focusedIcon(), grid[0], 'disabling the active action returns focus to the choices');
    assert.equal((await iconOf(page, 'telegram:41')).svg, 'unread', 'reset gives a folder back what it means');
    assert.equal((await iconOf(page, 'telegram:43')).svg, 'bot', 'including the one that was set by hand earlier');
    assert.equal((await iconOf(page, 'telegram:44')).svg, 'groups', 'and the ones that were never set');
    const shared = await iconOf(page, 'telegram:40');
    assert.ok(shared.svg && shared.svg !== 'star' && shared.svg !== 'gift',
      `a folder of the account's own goes back to its mark: ${JSON.stringify(shared)}`);
    assert.equal(await page.$eval('#folder-icon-reset', (el) => el.disabled), true, 'and there is nothing left to reset');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#folder-icon').open);

    // 7. Nothing in any of this talked to Telegram.
    assert.deepEqual(writes, [], `no write reached the core: ${JSON.stringify(writes)}`);

    // 8. A long name and its unread badge still read beside the icon.
    filters = [{ id: 0 }, { id: 40, title: 'مجلد طويل الاسم لاختبار المساحة', include: ['user:1'] }];
    await page.evaluate(() => handleEvent('folders', null));
    await page.waitForFunction(() => document.querySelector('[data-folder="telegram:40"]')?.title.startsWith('مجلد'));
    const chip = await page.evaluate(() => {
      const el = document.querySelector('#folders [data-folder="telegram:40"]');
      const label = el.querySelector('.folder-label');
      const glyph = el.querySelector('.folder-icon');
      return { label: label.textContent, dir: label.dir, glyph: !!glyph,
        glyphWidth: glyph.getBoundingClientRect().width, labelWidth: label.getBoundingClientRect().width };
    });
    assert.equal(chip.glyph, true, 'the long-named folder is still drawn with an icon');
    assert.equal(chip.dir, 'auto', 'the name keeps its own direction');
    assert.ok(chip.labelWidth > 0, `the label is laid out: ${JSON.stringify(chip)}`);

    assert.deepEqual(errors, [], `no page errors: ${errors.join(' | ')}`);
    console.log('folder-icons: ok');
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
