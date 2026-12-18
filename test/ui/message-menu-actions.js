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

    const menuActions = (peer, message) => page.evaluate(({ peer, message }) => {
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
      return messageMenuActions(row, message);
    }, { peer, message });

    const base = { peer_key: 'user:1', msg_id: 9001, sender_key: 'user:1', ts: 1700000000, out: false, text: 'plain text', media_kind: '', media_json: '', reply_to: 0, edit_ts: 0 };

    // 1. Another person's plain text message (private chat): no clipboard
    //    action (the cache does not keep Telegram's protection flags), no
    //    message link for a private user, deletion is "for me".
    let actions = await menuActions(null, { ...base });
    assert.ok(!actions.includes('copy'), `no clipboard action in the menu: ${actions}`);
    assert.ok(!actions.includes('copy_link'), 'a private user message has no message link');
    assert.ok(actions.includes('delete_me') && !actions.includes('delete'), `another person's message deletes for me only: ${actions}`);
    assert.ok(!actions.includes('edit'), 'another person’s message cannot be edited');

    // 2. Own message: delete for everyone, edit.
    actions = await menuActions(null, { ...base, out: true });
    assert.ok(actions.includes('delete'), `own message deletes for everyone: ${actions}`);
    assert.ok(!actions.includes('delete_me'), 'own message does not offer delete-for-me in the menu');
    assert.ok(actions.includes('edit'), 'own text message offers Edit');

    // 3. A public channel post: copy message link with the username.
    const channel = { key: 'channel:700', kind: 'channel', id: 700, username: 'unonews', title: 'Uno News' };
    actions = await menuActions(channel, { ...base, peer_key: 'channel:700', msg_id: 77, sender_key: 'channel:700' });
    assert.ok(actions.includes('copy_link'), `a channel post offers Copy link: ${actions}`);
    let link = await page.evaluate(() => messageLinkFor(state.messages[0]));
    assert.equal(link, 'https://t.me/unonews/77', `public channel link: ${link}`);

    // 4. A private channel (no username): the /c/ form.
    const privateChannel = { key: 'channel:701', kind: 'channel', id: 1000000001, title: 'Private channel' };
    actions = await menuActions(privateChannel, { ...base, peer_key: 'channel:701', msg_id: 88, sender_key: 'channel:701' });
    assert.ok(actions.includes('copy_link'));
    link = await page.evaluate(() => messageLinkFor(state.messages[0]));
    assert.equal(link, 'https://t.me/c/1000000001/88', `private channel link: ${link}`);

    // 5. A photo from someone else has no edit, has delete-me, no copy.
    actions = await menuActions(null, { ...base, out: false, media_kind: 'photo', text: '' });
    assert.ok(!actions.includes('edit'));
    assert.ok(actions.includes('delete_me'));
    assert.ok(!actions.includes('copy'));

    // 6. Activating Copy link writes the URL.
    await menuActions(channel, { ...base, peer_key: 'channel:700', msg_id: 77, sender_key: 'channel:700', text: 'channel post' });
    await page.evaluate(() => {
      const row = document.querySelector('.msg[data-id="77"]');
      showMessageMenu(row, null, null);
    });
    await page.waitForSelector('#message-menu [data-message-menu-action="copy_link"]', { visible: true });
    await page.click('#message-menu [data-message-menu-action="copy_link"]');
    await new Promise((r) => setTimeout(r, 150));
    const copied = await page.evaluate(() => window.__copied);
    assert.deepEqual(copied, ['https://t.me/unonews/77'], `copy link wrote the URL: ${JSON.stringify(copied)}`);

    // 7. Delete from the menu asks the same confirmation and posts /api/delete.
    let dialogText = '';
    page.once('dialog', async (d) => { dialogText = d.message(); await d.dismiss(); });
    await menuActions(null, { ...base, text: 'delete me' });
    await page.evaluate(() => showMessageMenu(document.querySelector('.msg[data-id="9001"]'), null, null));
    await page.waitForSelector('#message-menu [data-message-menu-action="delete_me"]', { visible: true });
    await page.click('#message-menu [data-message-menu-action="delete_me"]');
    await new Promise((r) => setTimeout(r, 200));
    assert.match(dialogText, /Delete this message for you only\?/, `the delete confirms first: ${dialogText}`);
    assert.ok(!posts.includes('/api/delete'), 'dismissing the confirmation does not delete');

    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    console.log('Message menu: copy link and delete entries passed.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
