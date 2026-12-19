const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    for (const [width, height, lang] of [[1030, 680, 'en'], [340, 480, 'ar']]) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      await page.setViewport({ width, height });
      const changes = [];
      let manualReads = 0;
      let fail = false;
      let updated = null;
      await page.setRequestInterception(true);
      page.on('request', async req => {
        const pathname = new URL(req.url()).pathname;
        if (pathname === '/api/read') {
          manualReads++;
          return req.continue();
        }
        if (pathname === '/api/dialog/action') {
          const data = JSON.parse(req.postData());
          changes.push(data);
          if (!fail) {
            updated ||= {peer_key: 'chat:3', unread:0, unread_mark:false, folder:0, pinned:false};
            if (data.action === 'mark_read') { updated.unread = 0; updated.unread_mark = false; }
            if (data.action === 'mark_unread') updated.unread_mark = true;
            if (data.action === 'archive') updated.folder = 1;
            if (data.action === 'unarchive') updated.folder = 0;
            if (data.action === 'pin') updated.pinned = true;
            if (data.action === 'unpin') updated.pinned = false;
          }
          return req.respond({ status: fail ? 502 : 200, contentType: 'application/json', body: JSON.stringify(fail ? {error: 'fixture failure'} : {ok: true}) });
        }
        if (pathname === '/api/dialogs' && updated) {
          return req.respond({
            status: 200, contentType: 'application/json',
            body: JSON.stringify({dialogs: [
              {peer: {key: 'chat:3', kind: 'chat', id:3, title: 'Sample chat'}, dialog: updated},
            ]}),
          });
        }
        return req.continue();
      });
      await page.evaluateOnNewDocument(language => localStorage.setItem('uno-lang', language), lang);
      const base = (process.argv[2] || 'http://127.0.0.1:8907/').split('#')[0];
      await page.goto(base + (lang === 'en' ? '#peer=user:1' : ''), { waitUntil: 'networkidle2' });
      await page.waitForSelector('#chatlist .row[data-peer="chat:3"]', { visible: true });
      const row = '#chatlist .row[data-peer="chat:3"]';
      const menu = '#chat-row-menu';
      const buttons = menu + ' [role=menuitem]';
      const active = await page.evaluate(() => state.active);
      const readBase = manualReads;
      const visible = () => page.waitForSelector(menu + ':not([hidden])', {visible:true});
      const hidden = () => page.waitForSelector(menu, {hidden:true});
      const action = data => page.$eval(buttons + '[data-chat-action="' + data + '"]', b => b.textContent.trim());
      const openKeyboard = async () => {
        // The row menu deliberately offers only "open" while an action for that
        // chat is still in flight (`chatMenuActions` returns early on
        // `pendingChatMenuActions`). The row hides optimistically, before the
        // action has settled, so a harness that reopens the menu straight after
        // an archive races that round trip: sometimes the menu is the full one,
        // sometimes it is the pending one, and "unarchive" is then missing.
        // Wait for the action to settle, then open.
        await page.waitForFunction(() => pendingChatMenuActions.size === 0);
        await page.focus(row);
        await page.keyboard.down('Shift');
        await page.keyboard.press('F10');
        await page.keyboard.up('Shift');
        await visible();
      };

      if (lang === 'en') await page.click(row, {button: 'right'}); else await openKeyboard();
      await visible();
      assert.equal(await page.evaluate(() => state.active), active);
      assert.deepEqual(changes, []);
      assert.equal(manualReads, readBase);
      assert.equal(await page.$eval(menu, node => node.getAttribute('role')), 'menu');
      assert.equal(await page.$eval(row, el => el.getAttribute('aria-expanded')), 'true');
      assert.equal(await page.evaluate(() => document.activeElement.dataset.chatAction), 'open');
      assert.equal(await action('mark_read'), lang === 'ar' ? 'تحديد كمقروءة' : 'Mark as read');
      await page.$eval(buttons + '[data-chat-action="mark_read"]', el => el.click());
      assert.deepEqual(changes, [], 'a synthetic DOM click cannot run a chat action');
      await visible();
      await page.keyboard.press('ArrowDown');
      assert.equal(await page.evaluate(() => document.activeElement.dataset.chatAction), 'mark_read');
      await page.keyboard.press('End');
      // The last row of a basic group's menu is leaving it, not deleting it:
      // the call behind it removes this account and the group carries on.
      assert.equal(await page.evaluate(() => document.activeElement.dataset.chatAction), 'leave');
      await page.keyboard.press('ArrowDown');
      assert.equal(await page.evaluate(() => document.activeElement.dataset.chatAction), 'open');
      await page.keyboard.press('Escape');
      await hidden();
      assert.equal(await page.evaluate(() => document.activeElement.dataset.peer), 'chat:3');
      assert.equal(await page.$eval(row, el => el.hasAttribute('aria-expanded')), false);
      assert.equal(await page.evaluate(() => state.active), active);
      assert.deepEqual(changes, []);

      // Right click on editing surfaces still belongs to the browser.
      const nativeMenuAvailable = await page.$eval('#composer', el =>
        el.dispatchEvent(new MouseEvent('contextmenu', { bubbles:true, cancelable:true, button:2 })));
      assert.equal(nativeMenuAvailable, true);
      await hidden();

      const rowOverrides = await page.$eval(row, el => !el.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles:true, cancelable:true, button:2, clientX:innerWidth - 1, clientY:innerHeight - 1,
      })));
      assert.equal(rowOverrides, true);
      await visible();
      assert.equal(await page.$eval(menu, el => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
      }), true);
      await page.evaluate(() => document.body.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true})));
      await hidden();

      // Account scope changes before the click must never retarget an action.
      await openKeyboard();
      await page.evaluate(() => { accountView.snapshot = {scope: 'different fixture account'}; });
      await page.click(buttons + '[data-chat-action="mark_read"]');
      await hidden();
      assert.deepEqual(changes, []);
      await page.evaluate(() => { accountView.snapshot = null; });

      fail = true;
      await openKeyboard();
      await page.click(buttons + '[data-chat-action="mark_read"]');
      await page.waitForSelector('#toasts .toast', {visible:true});
      const error = await page.$eval('#toasts .toast', el => el.textContent.trim());
      assert.match(error, lang === 'en' ? /Could not confirm.*Check the chat list/ : /تعذّر تأكيد التحديث/);
      assert.equal(await page.$eval(row, el => !!el.querySelector('.badge')), true);
      assert.equal(await page.evaluate(() => state.active), active);
      assert.deepEqual(changes, [{peer:'chat:3', action:'mark_read'}]);

      fail = false;
      await openKeyboard();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await page.waitForFunction(selector => !document.querySelector(selector)?.querySelector('.badge'), {}, row);
      assert.equal(await page.evaluate(() => state.active), active);
      assert.equal(manualReads, readBase, 'row action uses action route, not opening the chat for /api/read');
      assert.deepEqual(changes, [{peer:'chat:3', action:'mark_read'}, {peer:'chat:3', action:'mark_read'}]);
      await openKeyboard();
      assert.ok(await action('mark_unread'));
      assert.ok(await action('archive'));
      let expectedCount = 2;
      if (lang === 'en') {
        await page.click(buttons + '[data-chat-action="mark_unread"]');
        await page.waitForFunction(() => state.dialogs[0]?.dialog.unread_mark === true);
        await page.evaluate(() => {
          state.chatFolders.filters = [{ id: 44, title: 'Test folder', include: ['chat:3'] }];
          state.folder = 'telegram:44';
          renderDialogs();
        });
        await openKeyboard();
        assert.equal(await page.$(buttons + '[data-chat-action="pin"]'), null, 'global pin cannot edit custom folder order');
        await page.keyboard.press('Escape');
        await page.click('#folders [data-folder="all"]');
        await openKeyboard();
        await page.click(buttons + '[data-chat-action="pin"]');
        await page.waitForFunction(() => state.dialogs[0]?.dialog.pinned === true);
        await openKeyboard();
        await page.click(buttons + '[data-chat-action="unpin"]');
        await page.waitForFunction(() => state.dialogs[0]?.dialog.pinned === false);
        await openKeyboard();
        await page.click(buttons + '[data-chat-action="archive"]');
        await page.waitForSelector(row, {hidden:true});
        await page.click('#folders [data-folder="archive"]');
        await openKeyboard();
        await page.click(buttons + '[data-chat-action="unarchive"]');
        await page.waitForSelector(row, {hidden:true});
        await page.click('#folders [data-folder="all"]');
        await openKeyboard();
        assert.deepEqual(changes.slice(2), ['mark_unread', 'pin', 'unpin', 'archive', 'unarchive'].map(action => ({peer:'chat:3', action})));
        expectedCount = 7;
      }
      await page.keyboard.press('Home');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => state.active === 'chat:3');
      assert.equal(changes.length, expectedCount);
      await context.close();
    }
    console.log('Chat row menu keyboard, RTL placement, native editable menus, explicit actions and account-scope safety passed.');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
