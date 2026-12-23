const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    defaultViewport: { width: 1040, height: 770 },
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    const url = process.argv[2] || 'http://127.0.0.1:8901/';
    const menu = '#folder-menu';
    const open = menu + ' [data-folder-action="open"]';
    const layout = menu + ' [data-folder-action="settings"]';
    const chip = id => `#folders [data-folder="${id}"]`;
    const active = () => page.$eval('#folders [aria-pressed="true"]', el => el.dataset.folder);
    const contextKey = async () => {
      await page.keyboard.down("Shift");
      await page.keyboard.press("F10");
      await page.keyboard.up("Shift");
    };
    const focused = () => page.evaluate(() =>
      document.activeElement.dataset.folderAction || document.activeElement.dataset.folder || document.activeElement.id);
    const writes = [];
    const errors = [];
    const dialogs = [
      { peer: { key: 'user:30', kind: 'user', title: 'Lina' },
        dialog: { peer_key: 'user:30', order_ts: 2, folder: 0, unread: 3 } },
      { peer: { key: 'chat:20', kind: 'chat', title: 'Group' },
        dialog: { peer_key: 'chat:20', order_ts: 1, folder: 0, unread: 0 } },
    ];
    let filters = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setRequestInterception(true);
    page.on('request', req => {
      const path = new URL(req.url()).pathname;
      if (/^\/api\/(?:read|dialog\/action)$/.test(path)) writes.push(path);
      if (path !== '/api/dialogs') return req.continue();
      return req.respond({ contentType: 'application/json', body: JSON.stringify({
        dialogs, chat_folders: { filters },
      }) });
    });
    await page.evaluateOnNewDocument(() => {
      if (!localStorage.getItem('uno-theme')) localStorage.setItem('uno-theme', 'telegram-light');
    });
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForSelector(chip('groups'), { visible: true });
    await page.evaluate(() => {
      document.addEventListener('contextmenu', event => {
        window.lastContext = { trusted: event.isTrusted, prevented: event.defaultPrevented };
      });
    });

    await page.click(chip('groups'), { button: 'right' });
    assert.deepEqual(await page.evaluate(() => window.lastContext), { trusted: true, prevented: true });
    assert.equal(await active(), 'all', 'opening a context menu does not apply the filter');
    assert.equal(await focused(), 'open');
    assert.equal(await page.$eval(chip('groups'), el => el.getAttribute('aria-expanded')), 'true');
    await page.$eval(open, el => el.click());
    assert.equal(await active(), 'all', 'synthetic action activation must do nothing');
    await page.keyboard.press('End');
    assert.equal(await focused(), 'settings');
    await page.keyboard.press('ArrowDown');
    assert.equal(await focused(), 'open');
    await page.keyboard.press('Escape');
    assert.equal(await focused(), 'groups');
    assert.equal(await page.$eval(menu, el => el.hidden), true);

    await contextKey();
    assert.equal(await focused(), 'open');
    await page.keyboard.press('Enter');
    assert.equal(await active(), 'groups');
    assert.equal(await focused(), 'groups');
    assert.deepEqual(await page.$$eval('#chatlist .row', els => els.map(el => el.dataset.peer)), ['chat:20']);

    await contextKey();
    assert.equal(await page.$(open), null, 'an already active folder does not offer a redundant Open action');
    await page.keyboard.press('Enter');
    assert.equal(await page.$eval('#settings', el => el.open), true);
    // The position switch went with the strip; the sidebar's width is its own
    // control, so Folder layout settings now lands on the dialog's close button.
    assert.equal(await focused(), 'settings-close');
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval('#folders', el => el.parentElement.id), 'sidebar',
      'the folder list is still in the sidebar after a settings round trip');
    assert.equal(await active(), 'groups');
    assert.equal(await focused(), 'groups');

    const search = '.search-field input';
    await page.click(chip('all'), { button: 'right' });
    await page.click(search, { button: 'right' });
    // A text field is a field, and the engine's menus are off, so the app answers
    // it with its own field menu: Paste on what the page knows, and Cut or Copy
    // only when something in the field is selected.
    assert.deepEqual(await page.evaluate(() => window.lastContext), { trusted: true, prevented: true });
    assert.equal(await page.$eval(menu, el => el.hidden), true, 'the folder menu is not the field menu');
    await page.waitForSelector('#surface-menu [data-surface-action="paste"]', {visible:true});
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#surface-menu').hidden);

    // A folder refresh can rebuild every button while the settings dialog
    // is open. Closing must return to the replacement of the invoking chip.
    filters = [{ id: 0 }, { id: 9, title: 'Projects', groups: true }, { id: 10, title: 'Team', groups: true }];
    const refreshFolders = () => page.evaluate(() => handleEvent('folders', null));
    await refreshFolders();
    await page.waitForSelector(chip('telegram:9'), { visible: true });
    await page.focus(chip('telegram:9'));
    await contextKey();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    assert.equal(await focused(), 'settings-close');
    filters[1].title = 'Renamed projects';
    filters.splice(1, 0, ...Array.from({ length: 16 }, (_, i) => ({
      id: 50 + i, title: 'Extra folder ' + i, groups: true,
    })));
    await refreshFolders();
    await page.waitForFunction(sel => document.querySelector(sel)?.title === 'Renamed projects', {}, chip('telegram:9'));
    assert.equal(await focused(), 'settings-close', 'refreshing folders leaves the open modal in control of focus');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#settings[open]', { hidden: true });
    assert.equal(await focused(), 'telegram:9', 'Escape restores the replacement button for the renamed folder');
    assert.equal(await active(), 'all', 'restoring focus does not apply the folder');
    // Allow the modal's close and rail resize observers to settle. A resize
    // must not scroll us back to the separately selected All filter.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.waitForFunction(sel => {
      const el = document.querySelector(sel);
      const strip = el.parentElement.getBoundingClientRect();
      const button = el.getBoundingClientRect();
      return button.top >= strip.top - 1 && button.bottom <= strip.bottom + 1;
    }, { timeout: 3000 }, chip('telegram:9'));

    const title = 'البيت <img>';
    filters = [{ id: 0 }, { id: 9, title, groups: true }, { id: 10, title: 'Team', groups: true }];
    await page.evaluate(() => {
      localStorage.setItem('uno-lang', 'ar');
      localStorage.setItem('uno-theme', 'telegram-dark');
      // Chosen, not defaulted, so the one-time move of the old default stays out of it.
      localStorage.setItem('uno-theme-followed-default', '1');
    });
    await page.setViewport({ width: 340, height: 490 });
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector(chip('telegram:9'), { visible: true });
    // page.click scrolls the strip to reach the chip and then clicks where the
    // chip used to be, so a chip a few pixels past the window edge opens no menu
    // at all - and the assertion below then measures a menu that is not there
    // rather than one in the wrong place. Measure the chip if this fails.
    await page.click(chip('telegram:9'), { button: 'right' });
    assert.equal(await page.$eval('#folder-menu-title', el => el.textContent), title);
    assert.equal(await page.$('#folder-menu img'), null, 'folder labels stay text');
    assert.equal(await page.$eval(open, el => el.textContent.trim()), 'فتح المجلد');
    assert.equal(await page.$eval(layout, el => el.textContent.trim()), 'إعدادات موضع المجلدات…');
    assert.equal(await page.$eval(menu, el => {
      const rect = el.getBoundingClientRect();
      return getComputedStyle(el).direction === 'rtl' && rect.left >= 8 && rect.top >= 8 &&
        rect.right <= innerWidth - 8 && rect.bottom <= innerHeight - 8;
    }), true, 'compact RTL menu stays in the viewport');
    filters = filters.filter(f => f.id !== 9);
    await page.evaluate(() => handleEvent('folders', null));
    await page.waitForFunction(sel => document.querySelector(sel).hidden, {}, menu);
    assert.equal(await active(), 'all');
    assert.equal(await focused(), 'all', 'removing the invoking chip restores focus to the active folder');
    await page.click(chip('telegram:10'));
    filters.push({ id: 9, title, groups: true });
    await refreshFolders();
    await page.waitForSelector(chip('telegram:9'), { visible: true });
    await page.click(chip('telegram:9'), { button: 'right' });
    await page.click(layout);
    filters = filters.filter(f => f.id !== 9);
    await refreshFolders();
    await page.waitForSelector(chip('telegram:9'), { hidden: true });
    await page.click('#settings-close');
    assert.equal(await focused(), 'telegram:10', 'Close returns to the active folder if the opener no longer exists');
    assert.equal(await active(), 'telegram:10', 'returning to the active folder does not change the filter');

    await page.click(chip('telegram:10'), { button: 'right' });
    await page.click(layout);
    // Simulate a different account reusing the same folder ID before the
    // document reload and replacing the previous account's folder buttons.
    filters = [{ id: 0 }, { id: 10, title: 'Other account', groups: true }];
    await page.evaluate(() => { state.status.self.id += 1; });
    await refreshFolders();
    await page.waitForFunction(sel => document.querySelector(sel)?.title === 'Other account', {}, chip('telegram:10'));
    await page.click('#settings-close');
    assert.notEqual(await focused(), 'telegram:10', 'never restore a stale folder target into another account');
    assert.deepEqual(writes, [], 'folder actions must not send read receipts or mutate chat state');
    assert.deepEqual(errors, []);
    console.log('Scoped folder context actions, trusted activation, focus recovery and compact Arabic layout passed.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
