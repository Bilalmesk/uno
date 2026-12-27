const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    defaultViewport: { width: 1120, height: 820 },
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    const future = Math.floor(Date.now() / 1000) + 86400;
    const dialog = (key, title, order, extra = {}, peerExtra = {}) => ({
      peer: { key, title, kind: key.split(':')[0], ...peerExtra },
      dialog: { peer_key: key, order_ts: order, folder: 0, unread: 0, ...extra },
    });
    const dialogs = [
      dialog('user:1', 'Family (excluded)', 100, { unread: 4 }, { contact: true }),
      dialog('user:2', 'Global pin but not in folder', 90, { pinned: true }, { contact: true }),
      dialog('user:3', 'Muted contact without mention', 80, { unread: 2 }, { contact: true }),
      dialog('user:4', 'Explicit unmute', 70, { unread_mark: true, mute_until: 0 }, { contact: true }),
      dialog('channel:5', 'Muted group with mention', 60, { mute_until: future, unread_mentions: 1 }, { group: true }),
      dialog('chat:6', 'Archived group with mention', 50, { mute_until: future, unread_mentions: 1, folder: 1 }),
      dialog('channel:7', 'Pinned folder channel', 40, { folder: 1, mute_until: future }),
      dialog('chat:8', 'Explicit included archival chat', 30, { folder: 1 }),
      dialog('user:9', 'Group includes a second pin', 20, {}, { bot: true }),
      dialog('user:10', 'Known noncontact', 10, { unread: 1 }, { contact: false }),
      dialog('user:11', 'Unknown from offline legacy cache', 9),
    ];
    let filters = [
      { id: 12, title: 'العائلة <script>', emoticon: '🏠', contacts: true, groups: true,
        exclude_muted: true, exclude_read: true, exclude_archived: true,
        exclude: ['user:1'], pinned: ['user:9', 'channel:7'], include: ['chat:8'] },
      { id: 0 },
      { id: 40, title: 'Shared', include: ['user:3', 'chat:6'] },
      { id: 15, title: 'Strangers', non_contacts: true },
    ];
    const readRequests = [];
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const path = new URL(req.url()).pathname;
      if (path === '/api/read') readRequests.push(req.postData());
      if (path !== '/api/dialogs') return req.continue();
      return req.respond({
        contentType: 'application/json',
        body: JSON.stringify({ dialogs, chat_folders: { filters, mute_default: { user: future } } }),
      });
    });
    await page.goto(process.argv[2] || 'http://127.0.0.1:8901/', { waitUntil: 'networkidle2' });
    await page.waitForSelector('#folders [data-folder="telegram:12"]');
    const order = () => page.$$eval('#folders [data-folder]', (els) => els.map((el) => el.dataset.folder));
    const rows = () => page.$$eval('#chatlist [data-peer]', (els) => els.map((el) => el.dataset.peer));
    assert.deepEqual(await order(), ['telegram:12', 'all', 'telegram:40', 'telegram:15', 'archive']);
    assert.equal(await page.$eval('[data-folder="telegram:12"]', (el) => el.title), 'العائلة <script>');
    assert.equal(await page.$$('#folders script').then((els) => els.length), 0);
    assert.ok(!(await rows()).includes('chat:6'), 'archived chats leaked into All');
    // The badge keeps its column with visibility now, so `hidden` is never set
    // and the count is "shown" only when the element is actually painted.
    const count = tab => page.$eval(`[data-folder="${tab}"] .folder-badge`,
      el => getComputedStyle(el).visibility === 'hidden' ? '' : el.textContent);
    assert.equal(await count('telegram:12'), '2', 'mention and manual unread each count once');
    assert.equal(await count('telegram:40'), '2', 'explicit inclusion is reflected in unread count');
    assert.equal(await count('all'), '5', 'All counts chats, not messages, and excludes archived chats');
    assert.equal(await count('archive'), '1');
    assert.match(await page.$eval('[data-folder="telegram:12"]', el => el.getAttribute('aria-label')), /Unread chats: 2$/);

    await page.focus('[data-folder="telegram:12"]');
    await page.keyboard.press('Enter');
    assert.equal(await page.$eval('[data-folder="telegram:12"]', (el) => el.getAttribute('aria-pressed')), 'true');
    assert.deepEqual(await rows(), ['user:9', 'channel:7', 'user:4', 'channel:5', 'chat:8']);
    const pins = await page.$$eval('#chatlist .pin', (els) => els.map((el) => el.closest('[data-peer]').dataset.peer));
    assert.deepEqual(pins, ['user:9', 'channel:7']);

    await page.evaluate(() => handleEvent('dialog_meta', { peer_key: 'user:4', unread_mark: false }));
    assert.ok(!(await rows()).includes('user:4'), 'unread rule did not update');
    assert.equal(await count('telegram:12'), '1');
    assert.equal(await count('all'), '4');
    await page.evaluate(() => handleEvent('dialog_meta', { peer_key: 'channel:5', folder: 1 }));
    assert.equal(await count('telegram:12'), '', 'empty unread badges are hidden');
    assert.equal(await page.$eval('[data-folder="telegram:12"]', el => el.hasAttribute('aria-label')), false);
    assert.equal(await page.$eval('#folders :focus', el => el.dataset.folder), 'telegram:12', 'updates keep folder focus');
    await page.click('[data-folder="telegram:40"]');
    assert.deepEqual(await rows(), ['user:3', 'chat:6']);
    await page.click('[data-folder="telegram:15"]');
    assert.deepEqual(await rows(), ['user:10']);
    await page.click('[data-folder="archive"]');
    assert.deepEqual(await rows(), ['channel:5', 'chat:6', 'channel:7', 'chat:8']);

    await page.click('[data-folder="telegram:40"]');
    filters = [{ id: 0 }, filters[0]];
    await page.evaluate(() => handleEvent('folders', null));
    await page.waitForFunction(() => !document.querySelector('[data-folder="telegram:40"]'));
    assert.equal(await page.$eval('[data-folder="all"]', (el) => el.getAttribute('aria-pressed')), 'true');
    assert.equal(await page.$eval('#folders :focus', (el) => el.dataset.folder), 'all');
    assert.equal(await page.$eval('#folders', (el) => el.parentElement.id), 'sidebar',
      'the folder list stays in the sidebar');
    // Side is the default. The same folder list can move to the top slot;
    // folder-position.js exercises the placement and profile-local persistence matrix.
    const positions = () => page.evaluate(() => {
      const bar = document.querySelector('#folders');
      const chips = [...bar.querySelectorAll('.chip')].slice(0, 2).map((el) => el.getBoundingClientRect().y);
      const side = document.querySelector('#sidebar').getBoundingClientRect();
      const list = document.querySelector('#chat-list-pane').getBoundingClientRect();
      return { host: bar.parentElement.id, vertical: chips[1] > chips[0],
        onLeft: side.right <= list.left + 1, onRight: list.right <= side.left + 1,
        // Below the two-pane breakpoint the chat list is gone, so placement is
        // measured against the window's own edge instead.
        atStart: side.left <= 1, atEnd: side.right >= innerWidth - 1, sideWidth: Math.round(side.width),
        listShown: list.width > 1,
        scrollWidth: document.documentElement.scrollWidth, width: innerWidth };
    });
    const inSide = await positions();
    assert.equal(inSide.host, 'sidebar', 'the folder list lives in the sidebar');
    assert.ok(inSide.onLeft && inSide.vertical, 'folders stack down the left sidebar');
    assert.equal(await page.$$('#folder-position').then((els) => els.length), 1, 'one folder placement selector');
    assert.deepEqual(await page.$eval('#folder-position', (el) => ({
      value: el.value, options: [...el.options].map(o => o.value),
      label: [...el.labels].map(l => l.textContent.trim()).join(' '),
    })), { value: 'side', options: ['side', 'top'], label: 'Chat folder position' });
    assert.equal(await page.$eval('#folder-top-slot', el => el.hidden && !el.children.length), true,
      'the unused top slot is hidden and empty');
    assert.equal(await page.$$('#folder-rail').then((els) => els.length), 0, 'the old duplicate rail is absent');
    assert.equal(await page.$$('#folders').then((els) => els.length), 1);
    await page.focus('#folders [data-folder="telegram:12"]');
    await page.keyboard.press('Enter');
    assert.equal(await page.$eval('#folders [data-folder="telegram:12"]', (el) => el.getAttribute('aria-pressed')), 'true');

    await page.evaluate(() => localStorage.setItem('uno-lang', 'ar'));
    await page.setViewport({ width: 380, height: 520 });
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('#sidebar #folders .chip', { visible: true });
    const compact = await positions();
    console.log('compact ar: ' + JSON.stringify(compact));
    assert.ok(compact.vertical, 'the compact Arabic sidebar still stacks its rows');
    assert.ok(compact.listShown ? compact.onRight : compact.atEnd,
      'the compact Arabic sidebar mirrors to the right: ' + JSON.stringify(compact));
    assert.equal(compact.scrollWidth, compact.width, 'the sidebar does not overflow the window');
    filters.push(...Array.from({ length: 16 }, (_, i) => ({
      id: 50 + i, title: 'Synthetic long folder title ' + i, include: ['user:1'],
    })));
    await page.evaluate(() => handleEvent('folders', null));
    await page.waitForSelector('#folders [data-folder="telegram:65"]');
    const canScroll = await page.$eval('#folders', (el) => el.scrollHeight > el.clientHeight);
    assert.ok(canScroll, 'a tall folder list should scroll without pushing account controls below the window');
    await page.focus('#folders [data-folder="telegram:65"]');
    await page.keyboard.press('Enter');
    assert.equal(await page.$eval('#folders [data-folder="telegram:65"]', (el) => el.getAttribute('aria-pressed')), 'true');
    assert.ok(await page.$eval('#btn-me', (el) => el.getBoundingClientRect().bottom <= innerHeight));
    // What the compact reading view does with the sidebar, measured rather than
    // assumed: the chat pane keeps whatever the sidebar does not take.
    await page.evaluate(() => document.querySelector('#app').classList.add('reading'));
    const reading = await page.evaluate(() => {
      const side = document.querySelector('#sidebar');
      const chat = document.querySelector('.chat').getBoundingClientRect();
      return { shown: getComputedStyle(side).display !== 'none', width: Math.round(side.getBoundingClientRect().width),
        chat: Math.round(chat.width), viewport: innerWidth };
    });
    console.log('compact reading view: sidebar ' + JSON.stringify(reading));
    await page.evaluate(() => document.querySelector('#app').classList.remove('reading'));
    const selected = '#folders [data-folder="telegram:65"]';
    const selectionShown = () => page.$eval(selected, chip => {
      const bar = chip.parentElement;
      const c = chip.getBoundingClientRect(), b = bar.getBoundingClientRect();
      const x = b.left + bar.clientLeft, y = b.top + bar.clientTop;
      return chip.getAttribute('aria-pressed') === 'true' &&
        c.left >= x - 1 && c.right <= x + bar.clientWidth + 1 &&
        c.top >= y - 1 && c.bottom <= y + bar.clientHeight + 1;
    });
    assert.equal(await selectionShown(), true, 'the selected folder stays visible in the compact sidebar');
    // At 380 the window already forced the compact width, so this is a toggle
    // check rather than a collapse check: the button still does its job.
    const beforeToggle = await page.$eval('#sidebar', el => el.dataset.width);
    await page.click('#btn-sidebar-collapse');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const afterToggle = await page.$eval('#sidebar', el => el.dataset.width);
    assert.notEqual(afterToggle, beforeToggle, 'the collapse button toggles the sidebar');
    assert.equal(await page.$eval('#sidebar .folder-label', el => getComputedStyle(el).display === 'none'),
      afterToggle === 'compact', 'a compact sidebar keeps the glyph and drops the label');
    await page.click('#btn-sidebar-collapse');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.$eval('#sidebar', el => el.dataset.width), beforeToggle, 'and toggles back');

    await page.evaluate(() => localStorage.setItem('uno-lang', 'en'));
    await page.reload({ waitUntil: 'networkidle2' });
    assert.equal(await page.$eval('html', el => el.dir), 'ltr');
    await page.waitForSelector(selected, { visible: true });
    await page.focus(selected);
    await page.keyboard.press('Enter');
    assert.equal(await selectionShown(), true, 'the English LTR sidebar keeps the selected folder visible');
    assert.equal(await page.$$('#folders').then((els) => els.length), 1);
    // Below 520 the window decides the sidebar width. That is a display state,
    // not a stored one: the preference the person picked must survive it.
    const storedWidth = () => page.evaluate(() => {
      const key = Object.keys(localStorage).find(k => k.endsWith('uno-sidebar-width'));
      return key ? localStorage.getItem(key) : null;
    });
    const sidebarState = () => page.evaluate(() => {
      const side = document.querySelector('#sidebar');
      const list = document.querySelector('#chat-list-pane').getBoundingClientRect();
      const chat = document.querySelector('.chat').getBoundingClientRect();
      return { width: side.dataset.width, shown: getComputedStyle(side).display !== 'none',
        side: Math.round(side.getBoundingClientRect().width), list: Math.round(list.width),
        chat: Math.round(chat.width), viewport: innerWidth,
        back: getComputedStyle(document.querySelector('#chat-back')).display !== 'none' };
    });
    await page.setViewport({ width: 1120, height: 760 });
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('#folders .chip', { visible: true });
    // Start from a known stored choice, whatever the compact section left behind.
    if ((await sidebarState()).width !== 'expanded') await page.click('#btn-sidebar-collapse');
    assert.equal((await sidebarState()).width, 'expanded', 'a wide window shows the stored choice');
    assert.equal(await storedWidth(), 'expanded');
    await page.click('#btn-sidebar-collapse');
    assert.equal(await storedWidth(), 'compact', 'collapsing by hand stores the choice');
    await page.click('#btn-sidebar-collapse');
    assert.equal(await storedWidth(), 'expanded', 'expanding by hand stores it too');
    await page.setViewport({ width: 380, height: 700 });
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('#folders .chip', { visible: true });
    const narrow = await sidebarState();
    console.log('380 list view: ' + JSON.stringify(narrow));
    assert.equal(narrow.width, 'compact', 'below 520 the window decides the width');
    assert.equal(await storedWidth(), 'expanded', 'the auto-collapse leaves the stored preference alone');
    assert.equal(narrow.list, 320, 'a 380 window gives the list 320px with the compact sidebar');
    await page.click('#chatlist .row');
    await page.waitForFunction(() => document.querySelector('#app').classList.contains('reading'));
    const readingNarrow = await sidebarState();
    console.log('380 reading view: ' + JSON.stringify(readingNarrow));
    assert.equal(readingNarrow.shown, false, 'a chat at 380 hides the sidebar');
    assert.equal(readingNarrow.chat, 380, 'and gives the messages the whole window');
    assert.equal(readingNarrow.back, true, 'with a back control in the chat header');
    await page.click('#chat-back');
    await page.waitForFunction(() => !document.querySelector('#app').classList.contains('reading'));
    assert.equal((await sidebarState()).shown, true, 'back returns to the list and the sidebar');
    // Opening a chat above is a real read; folder work never is.
    const readsBeforeNarrow = readRequests.length;
    await page.setViewport({ width: 700, height: 760 });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal((await sidebarState()).width, 'expanded', 'crossing back above 520 restores the stored choice');
    await page.setViewport({ width: 1120, height: 760 });

    assert.equal(readRequests.length, readsBeforeNarrow, 'choosing or moving a folder must not mark a chat read');
    // The rail's Chats button is gone, so the way out of a conversation at a
    // width where the sidebar is on screen is the folder you are already in.
    // Choosing a DIFFERENT folder must not close the conversation.
    await page.setViewport({ width: 1120, height: 760 });
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('#folders .chip', { visible: true });
    const isReading = () => page.evaluate(() => document.querySelector('#app').classList.contains('reading'));
    await page.click('#chatlist .row');
    await page.waitForFunction(() => document.querySelector('#app').classList.contains('reading'));
    assert.equal(await isReading(), true);
    await page.click('#folders .chip.active');
    assert.equal(await isReading(), false, 'choosing the folder you are already in leaves the conversation');
    await page.click('#chatlist .row');
    await page.waitForFunction(() => document.querySelector('#app').classList.contains('reading'));
    const other = await page.$eval('#folders .chip:not(.active)', el => el.dataset.folder);
    await page.click(`#folders .chip[data-folder="${other}"]`);
    assert.equal(await isReading(), true, 'choosing a different folder keeps the conversation open: ' + other);
    assert.deepEqual(errors, []);
    console.log('Synced folder order, sharing, rules, independent pins, live changes and keyboard behavior passed.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
