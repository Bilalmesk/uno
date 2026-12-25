const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Message details say what the core already knows about one message: when it
// went out, when it was edited, when the post it forwards was published, how
// many times it was forwarded, its view and comment counters, and what the file
// it carries is. A fact Telegram never reported is left out rather than drawn
// as a zero, and the dialog is the same one the app uses for alerts without the
// red mark that says something went wrong.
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
    await page.goto(process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForFunction(() => state.status?.state === 'ready');

    // One message that carries everything, rendered and opened in one evaluate:
    // a re-render between the two would remove the row the menu belongs to.
    const open = (message) => page.evaluate((message) => {
      const peer = { key: message.peer_key, kind: 'channel', id: 9, access_hash: 0, title: 'Channel' };
      state.peers[peer.key] = peer;
      if (!state.dialogs.some((d) => d.peer.key === peer.key)) {
        state.dialogs.push({ peer, dialog: { peer_key: peer.key, top_message: message.msg_id, unread: 0, read_inbox: message.msg_id } });
      }
      state.active = message.peer_key;
      state.messages = [message];
      state.searchTarget = 0;
      state.selectMode = false;
      renderMessages();
      const row = document.querySelector(`.msg[data-id="${message.msg_id}"]`);
      if (!row || !row.isConnected) return { opened: false };
      showMessageMenu(row, null, null);
      return { opened: !!document.querySelector('#message-menu [data-message-menu-action="details"]') };
    }, message);

    const full = {
      peer_key: 'channel:9', msg_id: 9001, sender_key: 'channel:9', ts: 1765000000, out: false,
      text: 'a forwarded post', media_kind: 'document', reply_to: 0, edit_ts: 1765000060,
      views: 1350, replies: 7, forwards: 41, fwd_date: 1764913600,
      media_json: JSON.stringify({ name: 'season one.srt', size: 20480, mime: 'text/plain', w: 1920, h: 1080, duration: 754, dc: 4 }),
    };

    // Opening and clicking are one unit: the menu closes the moment its row
    // stops being connected, so a wait followed by a click leaves a window where
    // a re-render removes the item between the two.
    const activate = async (message) => {
      let lastError;
      for (let attempt = 0; attempt < 3; attempt++) {
        const menu = await open(message);
        assert.ok(menu.opened, 'a message offers Message details');
        try {
          await page.click('#message-menu [data-message-menu-action="details"]');
          await page.waitForSelector('#alert-modal[open]', { visible: true });
          return;
        } catch (err) { lastError = err; }
      }
      throw lastError;
    };

    // 1. The action is offered, and it opens the dialog.
    await activate(full);

    // 2. Every fact it holds is there, each on its own line.
    const text = await page.evaluate(() => document.querySelector('#alert-modal-text').textContent);
    const lines = text.split('\n');
    const has = (label) => lines.some((line) => line.startsWith(label + ':'));
    for (const label of ['Sent', 'Edited', 'Original post', 'views', 'Forwards', 'comments', 'Name', 'Size', 'Type', 'Resolution', 'Duration', 'Data centre']) {
      assert.ok(has(label), `the details name ${label}: ${JSON.stringify(lines)}`);
    }
    assert.ok(text.includes('1,350'), 'the view counter is written as a number');
    assert.ok(text.includes('41'), 'the forward count is written');
    assert.ok(text.includes('season one.srt'), 'the file is named');
    assert.ok(text.includes('20 KB') || text.includes('20.0 KB') || text.includes('20KB'), `the size is written: ${text}`);
    assert.ok(text.includes('1920×1080'), 'the resolution is written');
    assert.ok(text.includes('12:34'), 'the duration is minutes and seconds');

    // 3. It is information, not a warning: the alert mark is gone.
    const marked = await page.evaluate(() => {
      const icon = document.querySelector('#alert-modal .alert-modal-icon');
      return icon ? getComputedStyle(icon).display !== 'none' : false;
    });
    assert.equal(marked, false, 'the details dialog carries no alert mark');
    await page.evaluate(() => document.querySelector('#alert-modal').close());

    // 4. A message with only a date says only that. A zero Telegram never
    //    reported is not a fact and is not drawn.
    const plain = { peer_key: 'channel:9', msg_id: 9002, sender_key: 'channel:9', ts: 1765000100,
      out: false, text: 'an ordinary line', media_kind: '', media_json: '', reply_to: 0, edit_ts: 0 };
    await activate(plain);
    const plainLines = await page.evaluate(() => document.querySelector('#alert-modal-text').textContent.split('\n'));
    assert.equal(plainLines.length, 1, `only the sent date is drawn: ${JSON.stringify(plainLines)}`);
    assert.ok(plainLines[0].startsWith('Sent:'), 'and it is the sent date');
    await page.evaluate(() => document.querySelector('#alert-modal').close());

    // 5. Arabic. The words the app already says are reused; the new ones are
    //    proposed for review, so the Arabic window reads Arabic rather than a
    //    half-translated list.
    await page.evaluate(() => localStorage.setItem('uno-lang', 'ar'));
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForFunction(() => state.status?.state === 'ready');
    const menuItem = await page.evaluate(async (message) => {
      const peer = { key: message.peer_key, kind: 'channel', id: 9, access_hash: 0, title: 'Channel' };
      state.peers[peer.key] = peer;
      if (!state.dialogs.some((d) => d.peer.key === peer.key)) {
        state.dialogs.push({ peer, dialog: { peer_key: peer.key, top_message: message.msg_id, unread: 0, read_inbox: message.msg_id } });
      }
      state.active = message.peer_key;
      state.messages = [message];
      renderMessages();
      const row = document.querySelector(`.msg[data-id="${message.msg_id}"]`);
      showMessageMenu(row, null, null);
      return document.querySelector('#message-menu [data-message-menu-action="details"]')?.textContent || '';
    }, full);
    assert.match(menuItem, /[\u0600-\u06ff]/, `the action is named in Arabic: ${menuItem}`);
    await activate(full);
    const arabicText = await page.evaluate(() => document.querySelector('#alert-modal-text').textContent);
    assert.match(arabicText, /[\u0600-\u06ff]/, `the details are Arabic: ${arabicText}`);
    assert.ok(!/^Sent:/m.test(arabicText), `no English label survives in Arabic: ${arabicText}`);
    assert.deepEqual(errors, []);
    console.log('Message details: the action, every fact it holds, a zero left out, no alert mark, and Arabic labels');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
