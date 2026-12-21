const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Folder icons (#415). Every custom folder is drawn with something: the icon
// set here, then the emoticon Telegram synced, then a plain folder. The choice
// is local, per profile, and tied to the folder it was made for - and nothing
// here ever writes to the Telegram filter.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    defaultViewport: { width: 1120, height: 820 },
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const page = await browser.newPage();
  if (process.env.UNO_FOLDER_COMPACT_AR === '1') {
    await page.setViewport({ width: 430, height: 560 });
    await page.evaluateOnNewDocument(() => localStorage.setItem('uno-lang', 'ar'));
  }
  try {
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    const writes = [];
    const dialog = (key, title, order) => ({
      peer: { key, title, kind: 'user' },
      dialog: { peer_key: key, order_ts: order, folder: 0, unread: 0 },
    });
    const dialogs = [dialog('user:1', 'One', 100), dialog('user:2', 'Two', 90)];
    let filters = [
      { id: 12, title: 'Home', emoticon: '🏠', contacts: true },
      { id: 0 },
      { id: 40, title: 'Shared', include: ['user:1'] },
      // A flag is not an Extended_Pictographic, so it is not drawn as text: the
      // folder has to fall back rather than vanish.
      { id: 15, title: 'Morocco', emoticon: '🇲🇦', contacts: true },
    ];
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
    await page.goto(process.argv[2] || 'http://127.0.0.1:8901/', { waitUntil: 'networkidle2' });
    await page.waitForSelector('#folders [data-folder="telegram:40"]');

    const icon = (tab) => page.evaluate((id) => {
      const chip = document.querySelector(`#folders [data-folder="${id}"]`);
      const glyph = chip?.querySelector('.folder-icon');
      if (!glyph) return null;
      return { svg: glyph.dataset.folderIcon || '', emoji: glyph.textContent || '' };
    }, tab);

    // 1. Every custom folder is drawn, with or without a synced emoticon.
    assert.deepEqual(await icon('telegram:12'), { svg: '', emoji: '🏠' }, 'a synced emoticon is drawn as itself');
    assert.deepEqual(await icon('telegram:40'), { svg: 'folder', emoji: '' }, 'a folder with nothing gets a plain folder');
    assert.deepEqual(await icon('telegram:15'), { svg: 'folder', emoji: '' }, 'a flag falls back to the plain folder');
    assert.deepEqual(await icon('all'), { svg: 'all', emoji: '' }, 'the built-in tabs keep their own glyphs');

    // 2. The picker is offered for a Telegram folder and writes only here.
    await page.evaluate(() => {
      const chip = document.querySelector('#folders [data-folder="telegram:40"]');
      chip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 }));
    });
    await page.waitForSelector('#folder-menu:not([hidden])');
    const actions = await page.$$eval('#folder-menu [data-folder-action]', (els) => els.map((el) => el.dataset.folderAction));
    assert.ok(actions.includes('icon'), `the menu offers the icon picker: ${JSON.stringify(actions)}`);
    assert.equal(actions[actions.length - 1], 'settings', 'settings stays last so the keyboard path does not move');
    await page.click('#folder-menu [data-folder-action="icon"]');
    await page.waitForSelector('#folder-icon[open]');
    const grid = await page.$$eval('#folder-icon-grid [data-icon]', (els) => els.map((el) => el.dataset.icon));
    assert.equal(grid.length, 10, `the palette is the whole set: ${JSON.stringify(grid)}`);

    // 3. Choosing an icon draws it on the chip and survives a reload.
    const focusedIcon = () => page.evaluate(() => document.activeElement.dataset.icon || '');
    for (const [key, name] of [['Space', 'bell'], ['Enter', 'star']]) {
      await page.focus(`#folder-icon-grid [data-icon="${name}"]`);
      await page.keyboard.press(key);
      assert.equal(await focusedIcon(), name, `${key} keeps focus on the activated option`);
    }
    assert.deepEqual(await icon('telegram:40'), { svg: 'star', emoji: '' }, 'the chosen icon is drawn');
    const pressed = await page.$eval('#folder-icon-grid [data-icon="star"]', (el) => el.getAttribute('aria-pressed'));
    assert.equal(pressed, 'true', 'the choice is announced, not only coloured');
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('#folders [data-folder="telegram:40"]');
    assert.deepEqual(await icon('telegram:40'), { svg: 'star', emoji: '' }, 'the choice is still there after a reload');

    // 4. "Use Telegram icon" gives the folder back to Telegram's own icon.
    await page.evaluate(() => {
      const chip = document.querySelector('#folders [data-folder="telegram:12"]');
      chip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 }));
    });
    await page.waitForSelector('#folder-menu:not([hidden])');
    await page.click('#folder-menu [data-folder-action="icon"]');
    await page.waitForSelector('#folder-icon[open]');
    assert.equal(await page.$eval('#folder-icon-telegram', (el) => el.disabled), true,
      'there is nothing to undo for a folder that has no local icon');
    await page.click('#folder-icon-grid [data-icon="bell"]');
    assert.deepEqual(await icon('telegram:12'), { svg: 'bell', emoji: '' }, 'a synced emoticon can be overridden');
    await page.focus('#folder-icon-telegram');
    await page.keyboard.press('Enter');
    assert.equal(await focusedIcon(), grid[0], 'disabling the active action returns focus to the choices');
    assert.deepEqual(await icon('telegram:12'), { svg: '', emoji: '🏠' }, 'and given back to Telegram');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#folder-icon').open);

    // 5. A folder id that comes back with a different title is a different
    // folder: the icon chosen for the old one does not apply to it.
    filters = [{ id: 0 }, { id: 40, title: 'Recreated', include: ['user:1'] }];
    await page.evaluate(() => handleEvent('folders', null));
    await page.waitForFunction(() => document.querySelector('[data-folder="telegram:40"]')?.title === 'Recreated');
    assert.deepEqual(await icon('telegram:40'), { svg: 'folder', emoji: '' },
      'a reused folder id does not inherit the old folder\'s icon');

    // 6. Reset clears every icon this profile set, and only then is it enabled.
    filters = [{ id: 12, title: 'Home', emoticon: '🏠', contacts: true }, { id: 0 }, { id: 40, title: 'Shared', include: ['user:1'] }];
    await page.evaluate(() => handleEvent('folders', null));
    await page.waitForFunction(() => document.querySelector('[data-folder="telegram:40"]')?.title === 'Shared');
    await page.evaluate(() => {
      const chip = document.querySelector('#folders [data-folder="telegram:12"]');
      chip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 }));
    });
    await page.waitForSelector('#folder-menu:not([hidden])');
    await page.click('#folder-menu [data-folder-action="icon"]');
    await page.waitForSelector('#folder-icon[open]');
    await page.click('#folder-icon-grid [data-icon="heart"]');
    assert.deepEqual(await icon('telegram:12'), { svg: 'heart', emoji: '' }, 'a second folder can be set too');
    await page.focus('#folder-icon-reset');
    await page.keyboard.press('Enter');
    assert.equal(await focusedIcon(), grid[0], 'disabling the active action returns focus to the choices');
    assert.deepEqual(await icon('telegram:12'), { svg: '', emoji: '🏠' }, 'reset gives every folder back its own icon');
    assert.deepEqual(await icon('telegram:40'), { svg: 'folder', emoji: '' }, 'including the one with no emoticon');
    assert.equal(await page.$eval('#folder-icon-reset', (el) => el.disabled), true, 'and there is nothing left to reset');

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
    await page.close();
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
