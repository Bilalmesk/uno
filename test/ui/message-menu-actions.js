const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// The message context menu offers what Telegram Desktop offers for a message
// without breaking the cache rule that hides clipboard actions on media: copy
// message link on a channel post, edit on your own text, and delete (for
// everyone on your own message, for me on someone else's).
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1100, height: 800 });
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    const posts = [];
    page.on('request', (r) => { if (r.method() === 'POST') posts.push(new URL(r.url()).pathname); });
    await page.evaluateOnNewDocument(() => {
      window.__copied = [];
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: (t) => { window.__copied.push(t); return Promise.resolve(); } },
      });
    });
    await page.goto(process.argv[2] || 'http://127.0.0.1:8902/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg[data-id="402"]', { visible: true });
    await page.waitForFunction(() => state.status?.state === 'ready');

    // The row, the render and the menu open happen in one evaluate on purpose.
    // showMessageMenu opens nothing when messageMenuMessage finds no message for
    // the row, and the menu closes the moment its row stops being connected, so
    // rendering here and opening the menu in a second evaluate leaves a window
    // where a re-render replaces the row and the selector never appears. The
    // action list itself is a pure function of the state set above, so nothing
    // about it varies between runs; only that window did.
    const menuActions = (peer, message, open = false) => page.evaluate(({ peer, message, open }) => {
      if (peer) {
        state.peers[peer.key] = peer;
        if (!state.dialogs.some((d) => d.peer.key === peer.key)) {
          state.dialogs.push({ peer, dialog: { peer_key: peer.key, top_message: message.msg_id, unread: 0, read_inbox: message.msg_id } });
        }
      }
      state.active = message.peer_key;
      state.messages = [message];
      state.searchTarget = 0;
      state.selectMode = false;
      renderMessages();
      const row = document.querySelector(`.msg[data-id="${message.msg_id}"]`);
      if (open) {
        if (!row || !row.isConnected) return { actions: messageMenuActions(row, message), opened: false };
        showMessageMenu(row, null, null);
        return { actions: messageMenuActions(row, message), opened: !!document.querySelector('#message-menu [role="menuitem"]') };
      }
      return { actions: messageMenuActions(row, message), opened: false };
    }, { peer, message, open });

    const base = { peer_key: 'user:1', msg_id: 9001, sender_key: 'user:1', ts: 1700000000, out: false, text: 'plain text', media_kind: '', media_json: '', reply_to: 0, edit_ts: 0 };

    // Opening and activating are one unit. The menu closes the moment its row
    // stops being connected, so a wait followed by a click leaves a window where
    // a re-render removes the item between the two - which is what reddened
    // three heads in one morning (#329): the wait succeeded and the click did
    // not. Re-opening on the same render that produced the row, and clicking
    // straight after, removes that window instead of racing it. The count is
    // printed at the end so a re-open is visible rather than silent.
    let menuReopens = 0;
    const activateMenuAction = async (peer, message, action) => {
      let lastError;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt) menuReopens++;
        const open = await menuActions(peer, message, true);
        assert.ok(open.opened, `the menu opened on the render that produced the ${action} row`);
        try {
          await page.click(`#message-menu [data-message-menu-action="${action}"]`);
          return;
        } catch (err) {
          lastError = err;
        }
      }
      throw lastError;
    };

    // 1. Another person's plain text message (private chat): no clipboard
    //    action (the cache does not keep Telegram's protection flags), no
    //    message link for a private user, deletion is "for me".
    let { actions } = await menuActions(null, { ...base });
    assert.ok(!actions.includes('copy'), `no clipboard action in the menu: ${actions}`);
    assert.ok(!actions.includes('copy_link'), 'a private user message has no message link');
    assert.ok(actions.includes('delete_me') && !actions.includes('delete'), `another person's message deletes for me only: ${actions}`);
    assert.ok(!actions.includes('edit'), 'another person’s message cannot be edited');

    // 2. Own message: delete for everyone, edit.
    ({ actions } = await menuActions(null, { ...base, out: true }));
    assert.ok(actions.includes('delete'), `own message deletes for everyone: ${actions}`);
    assert.ok(!actions.includes('delete_me'), 'own message does not offer delete-for-me in the menu');
    assert.ok(actions.includes('edit'), 'own text message offers Edit');

    // 3. A public channel post: copy message link with the username; another
    //    person's post in a channel offers no delete (Telegram has no delete
    //    for me there and a local-only hide must not pretend to be one).
    const channel = { key: 'channel:700', kind: 'channel', id: 700, username: 'unonews', title: 'Uno News' };
    ({ actions } = await menuActions(channel, { ...base, peer_key: 'channel:700', msg_id: 77, sender_key: 'channel:700' }));
    assert.ok(actions.includes('copy_link'), `a channel post offers Copy link: ${actions}`);
    assert.ok(!actions.includes('delete') && !actions.includes('delete_me'),
      `another person's channel post offers no delete action: ${actions}`);
    let link = await page.evaluate(() => messageLinkFor(state.messages[0]));
    assert.equal(link, 'https://t.me/unonews/77', `public channel link: ${link}`);

    // An own post in a channel can still be deleted for everyone.
    ({ actions } = await menuActions(channel, { ...base, peer_key: 'channel:700', msg_id: 77, sender_key: 'channel:700', out: true }));
    assert.ok(actions.includes('delete'), `an own channel post deletes for everyone: ${actions}`);
    assert.ok(!actions.includes('delete_me'));

    // 4. A private channel (no username): the /c/ form.
    const privateChannel = { key: 'channel:701', kind: 'channel', id: 1000000001, title: 'Private channel' };
    ({ actions } = await menuActions(privateChannel, { ...base, peer_key: 'channel:701', msg_id: 88, sender_key: 'channel:701' }));
    assert.ok(actions.includes('copy_link'));
    link = await page.evaluate(() => messageLinkFor(state.messages[0]));
    assert.equal(link, 'https://t.me/c/1000000001/88', `private channel link: ${link}`);

    // 5. A photo from someone else has no edit, has delete-me, no copy.
    ({ actions } = await menuActions(null, { ...base, out: false, media_kind: 'photo', text: '' }));
    assert.ok(!actions.includes('edit'));
    assert.ok(actions.includes('delete_me'));
    assert.ok(!actions.includes('copy'));

    // 6. Activating Copy link writes the URL.
    await activateMenuAction(channel, { ...base, peer_key: 'channel:700', msg_id: 77, sender_key: 'channel:700', text: 'channel post' }, 'copy_link');
    await new Promise((r) => setTimeout(r, 150));
    const copied = await page.evaluate(() => window.__copied);
    assert.deepEqual(copied, ['https://t.me/unonews/77'], `copy link wrote the URL: ${JSON.stringify(copied)}`);

    // 7. Delete from the menu asks the same confirmation and posts /api/delete.
    await activateMenuAction(null, { ...base, text: 'delete me' }, 'delete_me');
    const dialogText = await page.$eval('#action-confirm[open] #action-confirm-description', el => el.textContent);
    await page.click('#action-confirm-cancel');
    await new Promise((r) => setTimeout(r, 200));
    assert.match(dialogText, /Delete this message for you only\?/, `the delete confirms first: ${dialogText}`);
    assert.ok(!posts.includes('/api/delete'), 'dismissing the confirmation does not delete');

    // 8. The chat can become read-only while the confirmation is still open.
    await activateMenuAction(null, { ...base, text: 'keep me' }, 'delete_me');
    await page.evaluate(() => { state.topicPeer = state.active; state.topic = 42; });
    await page.click('#action-confirm-approve');
    await page.waitForFunction(() => !confirmingAction);
    await page.evaluate(() => { state.topicPeer = null; state.topic = 0; });
    assert.ok(!posts.includes('/api/delete'), 'a read-only topic cannot be modified');

    // 9. A message that is still a stand-in cannot be deleted for everyone: the
    //    server refuses, and the interface must not claim it went. The bubble
    //    stays and the refusal is what the reader is told.
    const refused = await page.evaluate(async () => {
      const realFetch = window.fetch;
      const realConfirm = window.confirmAction;
      const realToast = window.toast;
      const toasts = [];
      window.confirmAction = () => true;
      window.toast = (text, isError) => { toasts.push({ text, isError: !!isError }); };
      window.fetch = (url, init) => {
        if (String(url).includes('/api/delete')) {
          return Promise.resolve(Response.json(
            { error: 'this message is still being confirmed by Telegram, so it cannot be deleted for everyone yet' },
            { status: 409 }));
        }
        return realFetch(url, init);
      };
      const standIn = { peer_key: 'user:1', msg_id: 1000000000004, sender_key: 'user:1', ts: 1700000000,
        text: 'sent before the id came', media_kind: '', media_json: '', out: true, reply_to: 0, edit_ts: 0 };
      state.active = 'user:1';
      state.chatLoad = 21;
      state.messages = [standIn];
      await deleteMessage(1000000000004, true);
      const result = { toasts, still: state.messages.some((m) => m.msg_id === 1000000000004) };
      window.fetch = realFetch;
      window.confirmAction = realConfirm;
      window.toast = realToast;
      return result;
    });
    assert.ok(refused.still, `a refused delete for everyone leaves the message on screen: ${JSON.stringify(refused)}`);
    assert.ok(refused.toasts.length === 1 && refused.toasts[0].isError &&
      /cannot be deleted for everyone/.test(refused.toasts[0].text),
      `the refusal is shown as an error, not as a delete: ${JSON.stringify(refused.toasts)}`);

    // 9a. A stand-in is this machine's own row for a message it sent before
    //     Telegram gave it an id. Its number is not one Telegram knows, so it
    //     cannot be deleted for anyone; the menu offers the action that works,
    //     removal from this device, and the label claims nothing about the
    //     account's other devices.
    const standInMessage = { ...base, msg_id: 1000000000004, out: true, text: 'sent before the id came' };
    ({ actions } = await menuActions(null, standInMessage));
    assert.ok(actions.includes('delete_here'), `a stand-in offers removal from this device: ${actions}`);
    assert.ok(!actions.includes('delete'), `a stand-in does not offer delete for everyone: ${actions}`);
    const standInLabel = await page.evaluate(() => messageMenuLabels.delete_here);
    assert.equal(standInLabel, 'Delete from this device', `the label says what it does: ${standInLabel}`);

    // 9b. Choosing it asks first, says where the message is being removed from,
    //     sends revoke:false, and drops the row.
    await page.evaluate(() => {
      const realFetch = window.fetch;
      const realToast = window.toast;
      window.__removal = { toasts: [], bodies: [] };
      window.toast = (text, isError) => { window.__removal.toasts.push({ text, isError: !!isError }); };
      window.fetch = (url, init) => {
        if (String(url).includes('/api/delete')) {
          window.__removal.bodies.push(init?.body ? JSON.parse(init.body) : null);
          return Promise.resolve(Response.json({ ok: true }));
        }
        return realFetch(url, init);
      };
      window.__restoreRemoval = () => { window.fetch = realFetch; window.toast = realToast; };
    });
    await activateMenuAction(null, standInMessage, 'delete_here');
    const removalText = await page.$eval('#action-confirm[open] #action-confirm-description', el => el.textContent);
    await page.click('#action-confirm-approve');
    await new Promise((r) => setTimeout(r, 250));
    const removal = await page.evaluate((id) => {
      const out = { ...window.__removal, still: state.messages.some((m) => m.msg_id === id) };
      window.__restoreRemoval();
      return out;
    }, standInMessage.msg_id);
    assert.match(removalText, /from this device/, `the removal says what it does: ${removalText}`);
    assert.ok(removal.bodies.length === 1 && removal.bodies[0].revoke === false,
      `the removal asks Telegram for nothing: ${JSON.stringify(removal.bodies)}`);
    assert.ok(!removal.still, 'the row is gone after the removal');
    assert.ok(removal.toasts.length === 1 && !removal.toasts[0].isError &&
      /Removed from this device/.test(removal.toasts[0].text),
      `the removal is reported as a local one: ${JSON.stringify(removal.toasts)}`);

    // 8. A delayed delete answer must not touch a different view: after a chat
    //    switch (same message id), after an account change, and after a chat
    //    reload, the answer is ignored — no filter of the new chat, no toast.
    const stale = await page.evaluate(async () => {
      const realFetch = window.fetch;
      const realConfirm = window.confirmAction;
      let release = null;
      window.confirmAction = () => true;
      window.fetch = (url, init) => {
        if (String(url).includes('/api/delete')) {
          return new Promise((resolve) => { release = () => resolve(Response.json({ ok: true })); });
        }
        return realFetch(url, init);
      };
      const mk = (peer, id) => ({ peer_key: peer, msg_id: id, sender_key: peer, ts: 1700000000, text: 'x', media_kind: '', media_json: '', out: false, reply_to: 0, edit_ts: 0 });
      state.peers['user:1'] = state.peers['user:1'] || { key: 'user:1', kind: 'user', title: 'A' };
      state.peers['user:2'] = state.peers['user:2'] || { key: 'user:2', kind: 'user', title: 'B' };
      state.active = 'user:1'; state.chatLoad = 11; state.messages = [mk('user:1', 501)];
      const pending = deleteMessage(501, false);
      await Promise.resolve();
      // Switch to another chat that also holds message 501 before the answer lands.
      state.active = 'user:2'; state.chatLoad = 12; state.messages = [mk('user:2', 501)];
      release();
      await pending;
      const afterSwitch = state.messages.length;
      // Account change after the request started.
      state.active = 'user:1'; state.chatLoad = 13; state.messages = [mk('user:1', 502)];
      const pending2 = deleteMessage(502, false);
      await Promise.resolve();
      const before = accountView.snapshot;
      accountView.snapshot = { ...before, scope: 'b'.repeat(32), active: 'other' };
      release();
      await pending2;
      const afterAccount = state.messages.length;
      accountView.snapshot = before;
      // Chat reload with the same peer before the answer lands.
      state.active = 'user:1'; state.chatLoad = 14; state.messages = [mk('user:1', 503)];
      const pending3 = deleteMessage(503, false);
      await Promise.resolve();
      state.chatLoad = 15; state.messages = [mk('user:1', 503)];
      release();
      await pending3;
      const afterReload = state.messages.length;
      window.fetch = realFetch;
      window.confirmAction = realConfirm;
      return { afterSwitch, afterAccount, afterReload };
    });
    assert.deepEqual(stale, { afterSwitch: 1, afterAccount: 1, afterReload: 1 },
      'a delayed delete answer never filters a view it did not start in');

    // 10. A copy link that retires while its write is still in flight says
    //     nothing. The clipboard is held open here so the chat switch lands
    //     between the click and the write, which is the window a slow clipboard
    //     opens on a real machine. This is the case the generic helper tests
    //     cannot see: it presses the entry and retires the surface under it.
    await page.evaluate(() => {
      window.__lateToasts = [];
      window.__heldWrites = [];
      window.__realToast = window.toast;
      window.toast = (text, isError) => { window.__lateToasts.push({ text, isError: !!isError }); };
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: (t) => new Promise((resolve) => { window.__heldWrites.push({ text: t, resolve }); }) },
      });
    });
    let opened = await menuActions(channel, { ...base, peer_key: 'channel:700', msg_id: 77, sender_key: 'channel:700', text: 'channel post' }, true);
    assert.ok(opened.opened, 'the menu opened on the copy-link row');
    await page.click('#message-menu [data-message-menu-action="copy_link"]');
    await page.waitForFunction(() => window.__heldWrites.length === 1, { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.__lateToasts.length), 0,
      'nothing is said while the write is still open');
    const lateLink = await page.evaluate(async () => {
      state.active = 'channel:701';
      state.chatLoad = 77;
      state.messages = [];
      renderMessages();
      window.__heldWrites[0].resolve();
      await new Promise((r) => setTimeout(r, 200));
      const toasts = window.__lateToasts.slice();
      window.toast = window.__realToast;
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: (t) => { window.__copied.push(t); return Promise.resolve(); } },
      });
      return toasts;
    });
    assert.deepEqual(lateLink, [], 'a copy link that retired says nothing at all, not "Copied" and not a refusal');
    // The guard is a function the copy calls, so a name it cannot see throws
    // inside a promise and lands here rather than at the assertion above. The
    // entry has now been pressed with a guard that has to evaluate.
    assert.deepEqual(errors, [], 'the retired copy link raised nothing in the page: ' + errors.join(' | '));

    // 11. The same window on the permission ask. A row that is absent because
    //     the chat moved is not a message that is gone: the context is checked
    //     before the row, so nothing at all is said.
    await page.evaluate(() => {
      window.__askToasts = [];
      window.__asked = 0;
      window.__releaseAsk = null;
      window.__realProtection = window.messageProtection;
      window.__realToast2 = window.toast;
      window.toast = (text, isError) => { window.__askToasts.push({ text, isError: !!isError }); };
      window.messageProtection = () => {
        window.__asked++;
        return new Promise((resolve) => { window.__releaseAsk = () => resolve({ state: 'allowed' }); });
      };
      const late = { peer_key: 'user:1', msg_id: 9002, sender_key: 'user:1', ts: 1700000000, out: false,
        text: 'switch away while the ask is out', media_kind: '', media_json: '', reply_to: 0, edit_ts: 0 };
      state.active = 'user:1';
      state.chatLoad = 91;
      state.messages = [late];
      renderMessages();
      showMessageMenu(document.querySelector('.msg[data-id="9002"]'), null, null);
    });
    await page.click('#message-menu [data-message-menu-action="copy_text"]');
    await page.waitForFunction(() => window.__asked === 1, { timeout: 5000 });
    const afterSwitch = await page.evaluate(async () => {
      state.active = 'channel:701';
      state.chatLoad = 92;
      state.messages = [];
      renderMessages();
      window.__releaseAsk();
      await new Promise((r) => setTimeout(r, 200));
      const toasts = window.__askToasts.slice();
      window.toast = window.__realToast2;
      window.messageProtection = window.__realProtection;
      return toasts;
    });
    assert.deepEqual(afterSwitch, [],
      'an ask that lands after the chat moved says nothing, and never claims the message is gone');

    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    if (menuReopens) console.log('the menu had to be re-opened ' + menuReopens + ' time(s) between opening and activating');
    console.log('Message menu: copy link and delete entries passed.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
