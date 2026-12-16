// The archive is a place, not a hidden filter: the strip always reaches it,
// the header says where you are and offers a way back, and every chat row
// carries a one-click button that moves the chat into or out of the archive.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new', args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    for (const lang of ['en', 'ar']) {
      const page = await browser.newPage();
      page.setDefaultTimeout(7000);
      const errors = [];
      page.on('pageerror', err => errors.push(err.message));
      let dialogs = [
        { peer: { key: 'user:1', kind: 'user', title: lang === 'ar' ? 'ليلى' : 'Layla' },
          dialog: { peer_key: 'user:1', unread: 2, folder: 0, pinned: false, order_ts: 30 } },
        { peer: { key: 'user:2', kind: 'user', title: lang === 'ar' ? 'عمر' : 'Omar' },
          dialog: { peer_key: 'user:2', unread: 1, folder: 1, pinned: false, order_ts: 20 } },
        { peer: { key: 'user:3', kind: 'user', title: lang === 'ar' ? 'سارة' : 'Sara' },
          dialog: { peer_key: 'user:3', unread: 0, folder: 0, pinned: false, order_ts: 10 } },
      ];
      const actions = [];
      await page.evaluateOnNewDocument(language => localStorage.setItem('uno-lang', language), lang);
      await page.setRequestInterception(true);
      page.on('request', req => {
        const url = new URL(req.url());
        if (url.pathname !== '/api/dialogs' && url.pathname !== '/api/dialog/action') return req.continue();
        if (url.pathname === '/api/dialogs') {
          return req.respond({ status: 200, contentType: 'application/json',
            body: JSON.stringify({ dialogs }) });
        }
        const data = JSON.parse(req.postData() || '{}');
        actions.push(data);
        const entry = dialogs.find(d => d.peer.key === data.peer);
        if (entry) {
          if (data.action === 'archive') entry.dialog.folder = 1;
          if (data.action === 'unarchive') entry.dialog.folder = 0;
        }
        return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
      });
      const base = (process.argv[2] || 'http://127.0.0.1:8907/').split('#')[0];
      await page.goto(base, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#chatlist .row[data-peer="user:1"]');
      const row = peer => `#chatlist .row[data-peer="${peer}"]`;
      const archiveBtn = peer => `${row(peer)} [data-row-archive]`;

      // The strip always offers the archive, even with only one archived chat.
      const chip = '.chip[data-folder="archive"]';
      await page.waitForSelector(chip);
      assert.equal(await page.$eval(chip, el => el.title), lang === 'ar' ? 'الأرشيف' : 'Archive');

      // The main list hides archived chats; the archive chip shows its unread.
      assert.equal(await page.$(row('user:2')), null, 'archived chats must stay out of the main list');
      const archiveBadge = await page.$eval(chip + ' .folder-badge', el => ({ hidden: el.hidden, text: el.textContent }));
      assert.equal(archiveBadge.hidden, false);
      assert.equal(archiveBadge.text, '1');

      // Enter the archive: the header names the place and offers a way back.
      await page.click(chip);
      await page.waitForSelector(row('user:2'));
      assert.equal(await page.$eval('#list-title-text', el => el.textContent),
        lang === 'ar' ? 'الأرشيف' : 'Archive');
      assert.equal(await page.$eval('#archive-back', el => el.hidden), false);
      assert.equal(await page.$(row('user:1')), null, 'the archive lists only archived chats');

      // The row's quick button takes a chat out of the archive.
      assert.equal(await page.$eval(archiveBtn('user:2'), el => el.dataset.rowArchive), 'unarchive');
      await page.hover(row('user:2'));
      await page.click(archiveBtn('user:2'));
      await page.waitForFunction(() => !document.querySelector('[data-row-archive][aria-busy="true"]'));
      await page.waitForFunction(peer => !document.querySelector(`#chatlist .row[data-peer="${peer}"]`), {}, 'user:2');
      assert.deepEqual(actions, [{ peer: 'user:2', action: 'unarchive' }]);

      // Back to the main list with the header button; the unarchived chat is there.
      await page.click('#archive-back');
      await page.waitForSelector(row('user:2'));
      assert.equal(await page.$eval('#list-title-text', el => el.textContent),
        lang === 'ar' ? 'المحادثات' : 'Chats');
      assert.equal(await page.$eval('#archive-back', el => el.hidden), true);
      assert.equal(await page.$eval(archiveBtn('user:2'), el => el.dataset.rowArchive), 'archive');

      // The quick button archives a chat from the main list; the strip badge follows.
      await page.hover(row('user:1'));
      await page.click(archiveBtn('user:1'));
      await page.waitForFunction(peer => !document.querySelector(`#chatlist .row[data-peer="${peer}"]`), {}, 'user:1');
      assert.deepEqual(actions, [{ peer: 'user:2', action: 'unarchive' }, { peer: 'user:1', action: 'archive' }]);
      // The badge counts unread archived chats; Layla's two unread messages
      // land in the archive with her.
      await page.waitForFunction(() =>
        document.querySelector('.chip[data-folder="archive"] .folder-badge').textContent === '1');

      // Clicking the button never opens the chat: reading is the row's job.
      assert.equal(await page.$eval('#chat-pane', el => el.hidden), true);

      // Back into the archive: Layla's chat is there with its unread badge.
      await page.click(chip);
      await page.waitForSelector(row('user:1'));
      assert.equal(await page.$eval(row('user:1') + ' .badge', el => el.textContent), '2');
      // Taking it back out empties the archive, which then says so.
      await page.hover(row('user:1'));
      await page.click(archiveBtn('user:1'));
      await page.waitForFunction(() => document.querySelector('#chatlist .hit-empty'));
      assert.equal(await page.$eval('#chatlist .hit-empty', el => el.textContent.trim()),
        lang === 'ar' ? 'لا توجد محادثات هنا بعد.' : 'No chats here yet.');
      assert.deepEqual(actions, [{ peer: 'user:2', action: 'unarchive' }, { peer: 'user:1', action: 'archive' },
        { peer: 'user:1', action: 'unarchive' }]);

      if (errors.length) assert.fail(`page errors: ${errors.join(' | ')}`);
    }
    console.log('Archive is always in the strip with an unread badge, the header titles it and offers a way back, row buttons move chats in and out without opening them, and an emptied archive says so; English and Arabic/RTL.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
