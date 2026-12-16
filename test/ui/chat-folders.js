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
    const rows = () => page.$$eval('#chatlist .row[data-peer]', (els) => els.map((el) => el.dataset.peer));
    assert.deepEqual(await order(), ['telegram:12', 'all', 'telegram:40', 'telegram:15', 'archive']);
    assert.equal(await page.$eval('[data-folder="telegram:12"]', (el) => el.title), 'العائلة <script>');
    assert.equal(await page.$$('#folders script').then((els) => els.length), 0);
    assert.ok(!(await rows()).includes('chat:6'), 'archived chats leaked into All');
    const count = tab => page.$eval(`[data-folder="${tab}"] .folder-badge`, el => el.hidden ? '' : el.textContent);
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
    assert.equal(await page.$eval('#folders', (el) => el.parentElement.id), 'folder-header');
    await page.click('#btn-settings');
    await page.select('#folder-position', 'side');
    await page.keyboard.press('Escape');
    const positions = () => page.evaluate(() => {
      const bar = document.querySelector('#folders');
      const chips = [...bar.querySelectorAll('.chip')].slice(0, 2).map((el) => el.getBoundingClientRect().y);
      const rail = document.querySelector('.rail').getBoundingClientRect();
      const list = document.querySelector('.list').getBoundingClientRect();
      return { host: bar.parentElement.id, vertical: chips[1] > chips[0], onLeft: rail.right <= list.left + 1,
        onRight: list.right <= rail.left + 1, scrollWidth: document.documentElement.scrollWidth, width: innerWidth };
    });
    const inRail = await positions();
    assert.equal(inRail.host, 'folder-rail');
    assert.ok(inRail.onLeft && inRail.vertical, 'folders should stack in the left rail');
    await page.focus('#folders [data-folder="telegram:12"]');
    await page.keyboard.press('Enter');
    assert.equal(await page.$eval('#folders [data-folder="telegram:12"]', (el) => el.getAttribute('aria-pressed')), 'true');

    await page.evaluate(() => localStorage.setItem('uno-lang', 'ar'));
    await page.setViewport({ width: 380, height: 520 });
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('#folder-rail #folders .chip', { visible: true });
    const compact = await positions();
    assert.ok(compact.vertical && compact.onRight, 'the compact Arabic list should mirror the side rail');
    assert.equal(compact.scrollWidth, compact.width);
    assert.equal(await page.$eval('#folder-position', (el) => el.value), 'side');
    assert.equal(await page.$eval('label[for="folder-position"]', (el) => el.textContent.trim()), 'موضع مجلدات المحادثات');
    filters.push(...Array.from({ length: 16 }, (_, i) => ({
      id: 50 + i, title: 'Synthetic long folder title ' + i, include: ['user:1'],
    })));
    await page.evaluate(() => handleEvent('folders', null));
    await page.waitForSelector('#folder-rail [data-folder="telegram:65"]');
    const canScroll = await page.$eval('#folders', (el) => el.scrollHeight > el.clientHeight);
    assert.ok(canScroll, 'a tall folder list should scroll without pushing account controls below the window');
    await page.focus('#folder-rail [data-folder="telegram:65"]');
    await page.keyboard.press('Enter');
    assert.equal(await page.$eval('#folder-rail [data-folder="telegram:65"]', (el) => el.getAttribute('aria-pressed')), 'true');
    assert.ok(await page.$eval('#btn-me', (el) => el.getBoundingClientRect().bottom <= innerHeight));
    await page.evaluate(() => document.querySelector('#app').classList.add('reading'));
    assert.equal(await page.$eval('#folder-rail', (el) => getComputedStyle(el).display), 'none');
    await page.evaluate(() => document.querySelector('#app').classList.remove('reading'));
    await page.click('#btn-settings');
    await page.select('#folder-position', 'top');
    await page.keyboard.press('Escape');
    assert.equal((await positions()).host, 'folder-header');
    const selected = '#folders [data-folder="telegram:65"]';
    const selectionShown = () => page.$eval(selected, chip => {
      const bar = chip.parentElement;
      const c = chip.getBoundingClientRect(), b = bar.getBoundingClientRect();
      const x = b.left + bar.clientLeft, y = b.top + bar.clientTop;
      return chip.getAttribute('aria-pressed') === 'true' &&
        c.left >= x - 1 && c.right <= x + bar.clientWidth + 1 &&
        c.top >= y - 1 && c.bottom <= y + bar.clientHeight + 1;
    });
    assert.equal(await selectionShown(), true, 'the selected folder remains visible after a compact RTL side-to-top move');
    await page.click('#btn-settings');
    await page.select('#folder-position', 'side');
    await page.keyboard.press('Escape');
    assert.equal((await positions()).host, 'folder-rail');
    assert.equal(await selectionShown(), true, 'the selected folder remains visible after a compact RTL top-to-side move');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-settings',
      'revealing the folder does not take focus from the Settings launcher');
    await page.evaluate(() => document.querySelector('#app').classList.add('reading'));
    await page.click('#btn-settings');
    await page.select('#folder-position', 'top');
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval('#folders', el => el.getClientRects().length), 0);
    await page.click('[data-nav="chats"]');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await selectionShown(), true, 'returning to Chats reveals the selected folder if it was hidden while relocated');

    await page.evaluate(() => localStorage.setItem('uno-lang', 'en'));
    await page.reload({ waitUntil: 'networkidle2' });
    assert.equal(await page.$eval('html', el => el.dir), 'ltr');
    await page.waitForSelector(selected, { visible: true });
    await page.focus(selected);
    await page.keyboard.press('Enter');
    await page.click('#btn-settings');
    await page.select('#folder-position', 'side');
    await page.keyboard.press('Escape');
    assert.equal(await selectionShown(), true, 'English LTR top-to-side placement also reveals the selected folder');
    assert.equal(await page.$$('#folders').then((els) => els.length), 1);
    assert.equal(readRequests.length, 0, 'choosing or moving a folder must not mark a chat read');
    assert.deepEqual(errors, []);
    console.log('Synced folder order, sharing, rules, independent pins, live changes and keyboard behavior passed.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
