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
      // Set to a peer whose action must come back refused, for the rollback row.
      let failPeer = '';
      // A held action, for the row that moves the scope while it is in flight.
      let holdPeer = '';
      let failRefresh = false;
      await page.evaluateOnNewDocument(language => localStorage.setItem('uno-lang', language), lang);
      await page.setRequestInterception(true);
      page.on('request', req => {
        const url = new URL(req.url());
        if (url.pathname !== '/api/dialogs' && url.pathname !== '/api/dialog/action') return req.continue();
        if (url.pathname === '/api/dialogs') {
          if (failRefresh) return req.respond({ status: 503, contentType: 'application/json', body: '{}' });
          return req.respond({ status: 200, contentType: 'application/json',
            body: JSON.stringify({ dialogs }) });
        }
        const data = JSON.parse(req.postData() || '{}');
        actions.push(data);
        if (holdPeer && data.peer === holdPeer) return;
        if (failPeer && data.peer === failPeer) {
          // Late enough that a row can change the list under the request.
          return setTimeout(() => req.respond({ status: 200, contentType: 'application/json',
            body: JSON.stringify({ ok: false }) }), 150);
        }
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
      // Click by re-querying at the moment of the click. A dialog render between
      // the wait and the click replaces these nodes, and puppeteer then holds a
      // detached element: "Node is either not clickable or not an Element".
      const press = async (selector) => {
        await page.waitForSelector(selector);
        await page.evaluate((sel) => {
          const el = document.querySelector(sel);
          if (!el) throw new Error('missing ' + sel);
          el.click();
        }, selector);
      };

      const settled = () => page.waitForFunction(() => pendingChatMenuActions.size === 0);
      // The list moves synchronously. Wait for the actual request before
      // replying to it, even when the browser delivers it several turns later.
      const holdMove = async (peer, activate) => {
        holdPeer = peer;
        const [request] = await Promise.all([
          page.waitForRequest(req => new URL(req.url()).pathname === '/api/dialog/action' &&
            JSON.parse(req.postData() || '{}').peer === peer),
          activate(),
        ]);
        holdPeer = '';
        return request;
      };
      // The strip always offers the archive, even with only one archived chat.
      const chip = '.chip[data-folder="archive"]';
      await page.waitForSelector(chip);
      assert.equal(await page.$$eval('#folders .chip', els => els.at(-1).dataset.folder), 'archive');
      assert.equal(await page.$eval(chip, el => el.title), lang === 'ar' ? 'الأرشيف' : 'Archive');

      // The main list hides archived chats; the archive chip shows its unread.
      assert.equal(await page.$(row('user:2')), null, 'archived chats must stay out of the main list');
      const archiveBadge = await page.$eval(chip + ' .folder-badge', el => ({ hidden: el.hidden, text: el.textContent }));
      assert.equal(archiveBadge.hidden, false);
      assert.equal(archiveBadge.text, '1');

      // Already archived chats are reachable without scrolling the folder strip.
      assert.equal(await page.$eval('#open-archive', el => el.hidden), false);
      assert.equal(await page.$eval('#archive-count', el => el.textContent), new Intl.NumberFormat(lang).format(1));
      await page.click('#open-archive');
      await page.waitForSelector(row('user:2'));
      assert.equal(await page.$eval('#open-archive', el => el.hidden), true);
      assert.deepEqual(actions, []);
      await press('#archive-back');
      // Enter the archive: the header names the place and offers a way back.
      await press(chip);
      await page.waitForSelector(row('user:2'));
      assert.equal(await page.$eval('#list-title-text', el => el.textContent),
        lang === 'ar' ? 'الأرشيف' : 'Archive');
      assert.equal(await page.$eval('#archive-back', el => el.hidden), false);
      assert.equal(await page.$(row('user:1')), null, 'the archive lists only archived chats');

      // The row's quick button takes a chat out of the archive.
      assert.equal(await page.$eval(archiveBtn('user:2'), el => el.dataset.rowArchive), 'unarchive');
      await page.hover(row('user:2'));
      await press(archiveBtn('user:2'));
      await settled();
      await page.waitForFunction(peer => !document.querySelector(`#chatlist .row[data-peer="${peer}"]`), {}, 'user:2');
      assert.deepEqual(actions, [{ peer: 'user:2', action: 'unarchive' }]);

      // Back to the main list with the header button; the unarchived chat is there.
      await press('#archive-back');
      await page.waitForSelector(row('user:2'));
      assert.equal(await page.$eval('#list-title-text', el => el.textContent),
        lang === 'ar' ? 'المحادثات' : 'Chats');
      assert.equal(await page.$eval('#archive-back', el => el.hidden), true);
      assert.equal(await page.$eval(archiveBtn('user:2'), el => el.dataset.rowArchive), 'archive');

      // The quick button archives a chat from the main list; the strip badge follows.
      await page.hover(row('user:1'));
      assert.equal(await page.evaluate((button, item) => {
        document.querySelector(button).click();
        return document.querySelector(item) === null;
      }, archiveBtn('user:1'), row('user:1')), true, 'the click must move the row before any response');
      await settled();
      assert.deepEqual(actions, [{ peer: 'user:2', action: 'unarchive' }, { peer: 'user:1', action: 'archive' }]);
      // The badge counts unread archived chats; Layla's two unread messages
      // land in the archive with her.
      await page.waitForFunction(() =>
        document.querySelector('.chip[data-folder="archive"] .folder-badge').textContent === '1');

      // Clicking the button never opens the chat: reading is the row's job.
      assert.equal(await page.$eval('#chat-pane', el => el.hidden), true);

      // Back into the archive: Layla's chat is there with its unread badge.
      await press(chip);
      await page.waitForSelector(row('user:1'));
      assert.equal(await page.$eval(row('user:1') + ' .badge', el => el.textContent), '2');
      // Taking it back out empties the archive, which then says so.
      await page.hover(row('user:1'));
      await press(archiveBtn('user:1'));
      await settled();
      await page.waitForFunction(() => document.querySelector('#chatlist .hit-empty'));
      assert.equal(await page.$eval('#chatlist .hit-empty', el => el.textContent.trim()),
        lang === 'ar' ? 'لا توجد محادثات مؤرشفة.' : 'No archived chats.');
      assert.deepEqual(actions, [{ peer: 'user:2', action: 'unarchive' }, { peer: 'user:1', action: 'archive' },
        { peer: 'user:1', action: 'unarchive' }]);

      // The back arrow points the way the text runs: mirrored in Arabic.
      const backTransform = await page.$eval('#archive-back svg', el => getComputedStyle(el).transform);
      assert.equal(backTransform, lang === 'ar' ? 'matrix(-1, 0, 0, 1, 0, 0)' : 'none',
        'the archive back arrow must follow the reading direction');

      // Back to the main list for the rows below.
      await press('#archive-back');
      await page.waitForSelector(row('user:1'));

      // Every row now has two tab stops: the row and its archive button. Tab
      // from a focused row must reach that button, and Enter must move the chat.
      const beforeTab = actions.length;
      await page.focus(row('user:3'));
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement?.matches('[data-row-archive]')), true,
        'Tab from a chat row must reach its archive button');
      await page.keyboard.press('Enter');
      await page.waitForFunction(peer => !document.querySelector(`#chatlist .row[data-peer="${peer}"]`), {}, 'user:3');
      await settled();
      assert.equal(actions.length, beforeTab + 1);
      assert.deepEqual(actions.at(-1), { peer: 'user:3', action: 'archive' });

      // The button's own guards refuse before any request goes out: a switch in
      // flight, and a status that is not ready. Both are set, not raced.
      const beforeGuards = actions.length;
      const guards = await page.evaluate(async () => {
        const button = () => document.querySelector('#chatlist .row[data-peer="user:2"] [data-row-archive]');
        // Read the folder defensively: with the guard removed the row is gone by
        // the second click, and this row has to say so rather than throw.
        const folder = () => state.dialogs.find(d => d.peer.key === 'user:2')?.dialog.folder ?? 'gone';
        const out = { before: folder() };
        accountView.changing = true;
        button()?.click();
        await new Promise(resolve => setTimeout(resolve, 150));
        out.duringSwitch = folder();
        accountView.changing = false;
        state.status = { ...state.status, state: 'connecting' };
        button()?.click();
        await new Promise(resolve => setTimeout(resolve, 150));
        out.notReady = folder();
        state.status = { ...state.status, state: 'ready' };
        return out;
      });
      assert.deepEqual(guards, { before: 0, duringSwitch: 0, notReady: 0 });
      assert.equal(actions.length, beforeGuards, 'a refused guard must send no request at all');

      // A refused action is not an archived chat: the folder reverts, the row
      // comes back, and the failure is said out loud rather than swallowed.
      failPeer = 'user:2';
      const beforeFail = actions.length;
      await page.evaluate(() => document.querySelector('#chatlist .row[data-peer="user:2"] [data-row-archive]').click());
      await page.waitForFunction(() => !!document.querySelector('.toast.bad'));
      assert.equal(actions.length, beforeFail + 1);
      assert.equal(await page.evaluate(() => state.dialogs.find(d => d.peer.key === 'user:2').dialog.folder), 0,
        'a refused action must revert the folder');
      assert.notEqual(await page.$(row('user:2')), null, 'a refused action must leave the chat in the list');
      failPeer = '';

      // The revert is by identity, not by session: a scope change while the
      // request is in flight must still correct a row that survived it.
      const refused = await holdMove('user:2', () => press(archiveBtn('user:2')));
      await page.waitForFunction(() => state.dialogs.find(d => d.peer.key === 'user:2')?.dialog.folder === 1);
      const oldID = await page.evaluate(() => {
        const before = state.status.self.id;
        state.status.self.id = before + 1;
        return before;
      });
      await refused.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: false }) });
      await settled();
      assert.equal(await page.evaluate(() => state.dialogs.find(d => d.peer.key === 'user:2')?.dialog.folder), 0,
        'a refused reply must revert the folder even when the scope moved under it');
      assert.notEqual(await page.$(row('user:2')), null, 'the chat stays in the list when the refused reply lands under a moved scope');
      await page.evaluate((id) => { state.status.self.id = id; }, oldID);

      // The case that tells identity from a key lookup: a scope change replaces
      // the list with a different object under the same peer key, as another
      // account's list would. A refused reply must leave that object alone, and
      // the click and the replacement happen in one turn so the order is not a
      // race.
      failPeer = 'user:2';
      await page.evaluate(() => {
        const button = document.querySelector('#chatlist .row[data-peer="user:2"] [data-row-archive]');
        const target = state.dialogs.find(d => d.peer.key === 'user:2');
        button.click();
        const replacement = { ...target, dialog: { ...target.dialog, folder: 1 } };
        state.dialogs = state.dialogs.map(d => d === target ? replacement : d);
        window.__replacement = replacement;
      });
      await settled();
      assert.equal(await page.evaluate(() => window.__replacement.dialog.folder), 1,
        'a refused reply from the old session must not rewrite the replacement row');
      assert.equal(await page.evaluate(() => state.dialogs.includes(window.__replacement)), true,
        'the replacement row is still the one in the list');
      failPeer = '';

      // Empty groups, channels, unread, and Telegram filters identify the tab.
      const labels = await page.evaluate(() => {
        const empty = tab => {
          state.folder = tab;
          renderDialogs();
          return document.querySelector('#chatlist .hit-empty')?.textContent;
        };
        const saved = state.dialogs;
        state.dialogs = state.dialogs.map(d => ({ ...d, dialog: { ...d.dialog, unread: 0, unread_mark: false } }));
        const names = ['groups', 'channels', 'unread'].map(empty);
        state.dialogs = [];
        // All Chats is never empty for a signed-in account any more: the Saved
        // Messages row is there before that chat exists (#418), so the empty
        // label belongs to the tabs that can still be empty.
        state.folder = 'all';
        renderDialogs();
        names.push(document.querySelector('#chatlist .row[data-peer] .row-name')?.textContent || '');
        state.chatFolders.filters = [{ id: 42, title: 'Bots', bots: true }];
        names.push(empty('telegram:42'));
        state.dialogs = saved;
        state.chatFolders.filters = [];
        state.folder = 'all';
        renderDialogs();
        return names;
      });
      assert.deepEqual(labels, lang === 'ar'
        ? ['لا توجد مجموعات هنا بعد.', 'لا توجد قنوات هنا بعد.', 'لا توجد محادثات غير مقروءة.', 'الرسائل المحفوظة', 'لا توجد محادثات تطابق هذا المجلد.']
        : ['No groups here yet.', 'No channels here yet.', 'Nothing unread.', 'Saved Messages', 'No chats match this folder.']);

      await page.click(row('user:1'));
      await page.waitForSelector('#btn-peer-profile', { visible: true });
      const openHeader = async () => {
        await page.focus('#btn-peer-profile');
        await page.keyboard.down('Shift');
        await page.keyboard.press('F10');
        await page.keyboard.up('Shift');
        await page.waitForSelector('#chat-header-menu', { visible: true });
      };
      const archive = '[data-chat-header-action="archive"]';
      const unarchive = '[data-chat-header-action="unarchive"]';
      const beforeHeader = actions.length;
      assert.deepEqual(await page.evaluate(() => {
        const { active, dialogs } = state;
        const hasMove = () => chatHeaderMenuModel().actions.some(a => a === 'archive' || a === 'unarchive');
        state.active = savedMessagesKey();
        state.dialogs = [{ peer: peerOf(state.active), dialog: { folder: 0 } }];
        const saved = hasMove();
        state.active = active;
        state.dialogs = [];
        const preview = hasMove();
        state.dialogs = dialogs;
        return {saved, preview};
      }), {saved: false, preview: false}, 'Saved Messages and non-dialog previews cannot be archived from the header');
      await openHeader();
      await page.$eval(archive, el => el.click());
      assert.equal(actions.length, beforeHeader, 'synthetic activation cannot archive');
      await page.evaluate(() => { state.dialogs.find(d => d.peer.key === state.active).dialog.folder = 1; });
      await page.click(archive);
      await page.waitForSelector('#chat-header-menu', { hidden: true });
      assert.equal(actions.length, beforeHeader, 'a stale header action is not a new request');
      await page.evaluate(() => { state.dialogs.find(d => d.peer.key === state.active).dialog.folder = 0; });

      // A confirmed write and a failed refresh are not a failed write.
      failRefresh = true;
      await openHeader();
      await page.focus(archive);
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => [...document.querySelectorAll('.toast.bad')].some(el =>
        el.textContent === t('Chat updated, but the list did not refresh.')));
      await settled();
      assert.equal(await page.$(row('user:1')), null, 'confirmed archive survives refresh failure');
      await press(chip);
      assert.ok(await page.$(row('user:1')), 'confirmed archive is in the archive tab');
      await press('#archive-back');
      assert.deepEqual(actions.slice(beforeHeader), [{peer: 'user:1', action: 'archive'}]);
      failRefresh = false;
      await openHeader();
      assert.equal(await page.$eval(unarchive, el => el.textContent.trim()),
        lang === 'ar' ? 'إخراج المحادثة من الأرشيف' : 'Unarchive chat');
      const returning = await holdMove('user:1', () => page.click(unarchive));
      await page.waitForSelector(row('user:1'));
      // A second, opposite action through either the row or header is refused.
      await press(archiveBtn('user:1'));
      await openHeader();
      assert.equal(await page.$(archive), null);
      assert.equal(await page.$(unarchive), null);
      await page.keyboard.press('Escape');
      assert.deepEqual(actions.slice(beforeHeader), [
        {peer: 'user:1', action: 'archive'}, {peer: 'user:1', action: 'unarchive'}]);
      dialogs[0].dialog.folder = 0;
      await returning.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
      await settled();
      assert.ok(await page.$(row('user:1')), 'confirmed unarchive returns the original chat');
      assert.equal(await page.evaluate(() => state.active), 'user:1');

      // The interleaving the archive row got wrong: a competing list read lands
      // between the optimistic move and Telegram's answer, so the row is back in
      // the inbox when the confirmation arrives, and the refresh after it then
      // fails. The confirmed placement has to survive both, or the toast says
      // archived while the chat sits in the inbox offering Archive again.
      const livePeer = await page.evaluate(() => {
        const row = [...document.querySelectorAll('#chatlist .row[data-peer]')]
          .find(node => node.querySelector('[data-row-archive="archive"]'));
        return row?.dataset.peer || '';
      });
      assert.notEqual(livePeer, '', 'the interleaving row needs a chat in the inbox');
      const folderOf = peer => page.evaluate(p => state.dialogs.find(d => d.peer.key === p)?.dialog.folder ?? 'gone', peer);
      const moving = await holdMove(livePeer, () => press(archiveBtn(livePeer)));
      assert.equal(await folderOf(livePeer), 1, 'the optimistic move lands at once');
      // The competing read: the list as it was before the move, applied while
      // the answer is still held.
      await page.evaluate(() => { void refreshDialogs().catch(() => {}); });
      await page.waitForFunction(peer => state.dialogs.find(d => d.peer.key === peer)?.dialog.folder === 0, {}, livePeer);
      failRefresh = true;
      await moving.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
      await page.waitForFunction(() => [...document.querySelectorAll('.toast.bad')].some(el =>
        el.textContent === t('Chat updated, but the list did not refresh.')));
      await settled();
      assert.equal(await folderOf(livePeer), 1,
        'a confirmed placement must survive a competing read and a failed refresh');
      assert.equal(await page.$(row(livePeer)), null,
        'the archived chat stays out of the inbox after the failed refresh');
      failRefresh = false;

      if (errors.length) assert.fail(`page errors: ${errors.join(' | ')}`);
    }
    console.log('Archive is always in the strip with an unread badge, the header and row actions share pending and refresh guards, and empty tabs name the selection; English and Arabic/RTL.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
