const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    for (const [lang, expected] of [['en', 'Deleted Account'], ['ar', 'حساب محذوف']]) {
      const page = await browser.newPage();
      await page.setViewport({ width: lang === 'ar' ? 550 : 1120, height: 800 });
      await page.evaluateOnNewDocument(lang => {
        localStorage.setItem('uno-lang', lang);
        window.avatarFixtureRequests = [];
        const fetchOriginal = window.fetch;
        const claimedOld = { key: 'user:9', kind: 'user', title: 'Synthetic Old Identity', deleted: true,
          username: 'synthetic_old', phone: 'synthetic_phone', photo_id: 42, status: 'online', verified: true };
        const blank = { key: 'user:10', kind: 'user', title: '' };
        const sender = { key: 'user:11', kind: 'user', title: 'Synthetic Live Sender', photo_id: 73 };
        const group = { key: 'chat:19', kind: 'chat', title: 'Synthetic group' };
        const named = { key: 'user:12', kind: 'user', title: 'Deleted Account' };
        const people = [claimedOld, blank, sender, group, named];
        window.writes = [];
        const peers = Object.fromEntries(people.map(p => [p.key, p]));
        const msg = (peer, from, id, text, replyTo = 0) => ({
          peer_key: peer, sender_key: from, msg_id: id, text, reply_to: replyTo, ts: 1700000000 + id, out: false,
        });
        const direct = [msg('user:9', 'user:9', 740, 'Synthetic cached history')];
        const groupMessages = [
          msg('chat:19', 'user:11', 801, 'Synthetic first'),
          msg('chat:19', 'user:10', 802, 'Synthetic reply', 801),
          msg('chat:19', 'user:10', 803, 'Unaffected synthetic row'),
        ];
        window.fetch = (url, init) => {
          const p = new URL(url, location.href);
          if (init?.method === 'POST' && /^\/api\/(send|edit|draft|upload|typing|forward)/.test(p.pathname)) {
            window.writes.push([p.pathname, init.body]);
            return Promise.resolve(Response.json({ messages: [{ peer_key: 'user:10', msg_id: 745 }] }));
          }
          if (p.pathname === '/api/dialogs') return Promise.resolve(Response.json({
            dialogs: people.map(peer => ({
              peer: peer.key === sender.key && window.senderDeletedInDialog ? { ...peer, deleted: true } : peer,
              dialog: { peer_key: peer.key },
            })),
          }));
          if (p.pathname === '/api/messages') {
            const peer = p.searchParams.get('peer');
            return Promise.resolve(Response.json({
              peers, messages: peer === 'user:9' ? direct : peer === 'chat:19' ? groupMessages : [],
            }));
          }
          if (p.pathname === '/api/search') return Promise.resolve(Response.json({ hits: [
            { peer_key: 'user:9', msg_id: 740, title: 'Synthetic Old Identity', peer_deleted: true, text: 'Synthetic match' },
            { peer_key: 'user:10', msg_id: 741, title: 'Unclassified fixture', text: 'Synthetic match 2' },
          ] }));
          if (p.pathname === '/api/avatar-b64') window.avatarFixtureRequests.push(p.searchParams.get('peer'));
          return fetchOriginal(url, init);
        };
      }, lang);
      await page.goto(process.argv[2], { waitUntil: 'domcontentloaded' });
      const deletedRow = '.row[data-peer="user:9"]';
      await page.waitForSelector(deletedRow);
      await page.waitForFunction(lang => document.documentElement.lang === lang, {}, lang);
      assert.equal(await page.$eval(`${deletedRow} .row-name`, n => n.textContent), expected);
      assert.ok(await page.$(`${deletedRow} .avatar[data-deleted-avatar]`));
      assert.equal(await page.$(`${deletedRow} [data-avatar], ${deletedRow} .verified`), null);
      assert.notEqual(await page.$eval('.row[data-peer="user:10"] .row-name', n => n.textContent), expected);
      assert.equal(await page.$eval('.row[data-peer="user:11"] .row-name', n => n.textContent), 'Synthetic Live Sender');

      await page.click(deletedRow);
      await page.waitForSelector('.msg[data-id="740"]');
      assert.equal(await page.$eval('#chat-title', n => n.textContent), expected);
      assert.equal(await page.$eval('#chat-sub', n => n.textContent), '');
      assert.ok(await page.$('#chat-avatar[data-deleted-avatar]'));
      assert.ok(await page.$('.msg[data-id="740"] .avatar[data-deleted-avatar]'));
      assert.equal(await page.$eval('.msg[data-id="740"] .bubble', n => n.textContent.includes('Synthetic cached history')), true);
      assert.equal(await page.evaluate(() => window.avatarFixtureRequests.includes('user:9')), false);

      await page.waitForFunction(() => !state.pendingHistory);
      assert.equal(await page.$eval('.composer', el => el.getClientRects().length), 0);
      // A deleted account offers nothing that acts on the sender: no reply in
      // the pill, and the copy hook is not in the pill either - it lives in the
      // sheet with the rest of the actions the pill stopped carrying.
      assert.equal(await page.$('.msg[data-id="740"] [data-act="reply"]'), null);
      assert.equal(await page.$('.msg[data-id="740"] .msg-actions [data-act="copy"]'), null);
      await page.hover('.msg[data-id="740"] .bubble');
      await page.click('.msg[data-id="740"] .msg-actions [data-act="menu"]');
      await page.waitForSelector('#message-menu [data-message-menu-action]');
      const menuActs = await page.$$eval('#message-menu [data-message-menu-action]', (els) => els.map((e) => e.dataset.messageMenuAction));
      assert.ok(menuActs.includes('copy_text'), `the sheet lost its copy action: ${menuActs.join(',')}`);
      await page.keyboard.press('Escape');
      const blocked = await page.evaluate(async () => {
        startReply(740);
        startEdit(740);
        document.querySelector('#composer').value = 'Blocked';
        await sendMessage();
        await startVoice();
        maybeSendTyping();
        return [!!state.replyTo, !!state.editing, !!attachmentTarget(), !!textSendView(state.active), writes.length];
      });
      assert.deepEqual(blocked, [false, false, false, false, 0]);

      // A stale destination must fail at click time. Its title alone was never evidence.
      await page.evaluate(() => startForward(740));
      await page.waitForSelector('[data-forward-to="user:12"]');
      await page.evaluate(() => {
        const button = document.querySelector('[data-forward-to="user:12"]');
        __unoEvent('peer_deleted', { peer_key: 'user:12' });
        button.click();
        startForward(740);
      });
      assert.equal(await page.$('[data-forward-to="user:12"]'), null);
      assert.equal(await page.evaluate(() => writes.length), 0);
      await page.click('[data-forward-to="user:10"]');
      assert.deepEqual(await page.evaluate(() => writes.map(([path, body]) => [path, JSON.parse(body)])),
        [['/api/forward', { from: 'user:9', to: 'user:10', ids: [740] }]]);

      await page.keyboard.down('Control');
      await page.keyboard.press('k');
      await page.keyboard.up('Control');
      await page.type('#palette-input', 'fixture');
      await page.waitForSelector('.hit[data-peer="user:9"]');
      assert.equal(await page.$eval('.hit[data-peer="user:9"] .hit-title', n => n.textContent), expected);
      assert.equal(await page.$eval('.hit[data-peer="user:10"] .hit-title', n => n.textContent), 'Unclassified fixture');
      await page.keyboard.press('Escape');

      // A compact reading pane hides the list and the sidebar, so the chat
      // header's back control is the way out; at a wide width the sidebar is on
      // screen and the folder you are already in does the same job.
      if (await page.$eval('#chat-back', el => getComputedStyle(el).display !== 'none')) {
        await page.click('#chat-back');
      } else {
        await page.$eval('#folders .chip.active', el => el.click());
      }
      await page.click('.row[data-peer="chat:19"]');
      await page.waitForSelector('.msg[data-id="803"]');
      await page.waitForFunction(() => !state.pendingHistory);
      assert.equal(await page.$eval('.msg[data-id="801"] .sender', n => n.textContent), 'Synthetic Live Sender');
      assert.equal(await page.$eval('.msg[data-id="802"] .quote-name', n => n.textContent), 'Synthetic Live Sender');

      await page.focus('#composer');
      await page.type('#composer', 'Synthetic unsent draft');
      await page.evaluate(async snapshotFirst => {
        window.unaffectedRow = document.querySelector('.msg[data-id="803"]');
        if (snapshotFirst) {
          window.senderDeletedInDialog = true;
          await refreshDialogs();
          window.senderDeletedInDialog = false;
        }
        __unoEvent('peer_deleted', { peer_key: 'user:11' });
      }, lang === 'ar');
      await page.waitForFunction(expected => document.querySelector('.msg[data-id="801"] .sender')?.textContent === expected,
        {}, expected);
      assert.equal(await page.$eval('.msg[data-id="802"] .quote-name', n => n.textContent), expected);
      assert.ok(await page.$('.msg[data-id="801"] [data-deleted-avatar]'));
      assert.equal(await page.$eval('.row[data-peer="user:11"] .row-name', n => n.textContent), expected);
      const active = await page.evaluate(() => ({
        focus: document.activeElement?.id, draft: document.querySelector('#composer').value,
        untouched: window.unaffectedRow === document.querySelector('.msg[data-id="803"]'),
      }));
      assert.deepEqual(active, { focus: 'composer', draft: 'Synthetic unsent draft', untouched: true });
      // The next response still carries a non-deleted snapshot for this sender.
      // The known deletion must win until the profile is reset.
      await page.evaluate(async () => {
        await refreshDialogs();
        const data = await api('/api/messages?peer=chat%3A19');
        applyHistory('chat:19', data, []);
      });
      assert.equal(await page.$eval('.row[data-peer="user:11"] .row-name', n => n.textContent), expected);
      assert.equal(await page.$eval('.msg[data-id="801"] .sender', n => n.textContent), expected);
      assert.equal(await page.evaluate(() => window.unaffectedRow === document.querySelector('.msg[data-id="803"]')), true);
      await page.evaluate(() => openPeer('user:10'));
      await page.waitForFunction(() => !state.pendingHistory);
      await page.focus('#composer');
      await page.evaluate(() => {
        writes.length = 0;
        reviewAttachment(new File(['fixture'], 'fixture.txt'), attachmentTarget());
      });
      await page.waitForSelector('#attachment-review[open]');
      await page.evaluate(async () => {
        __unoEvent('peer_deleted', { peer_key: 'user:10' });
        await sendAttachment();
      });
      assert.deepEqual(await page.evaluate(() => [
        document.querySelector('#attachment-review').open, document.activeElement.id,
        document.querySelector('.composer').getClientRects().length, writes.length,
      ]), [false, 'messages', 0, 0]);
      await page.evaluate(() => openPeer('chat:19'));
      await page.waitForSelector('#composer', { visible: true });
      assert.equal(await page.$eval('#composer', el => el.value), 'Synthetic unsent draft');
      await page.evaluate(() => localStorage.removeItem(draftKey()));
      await page.close();
    }
    console.log('Deleted accounts: translated neutral identities, retained history, cached search, live update, and unchanged active/unknown peers passed.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
