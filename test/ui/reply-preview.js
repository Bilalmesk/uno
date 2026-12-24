const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A quote prints who wrote the message it quotes and its first line the moment
// the row exists, from what this device holds. This drives the page's own
// history path - the core's answer goes in through applyHistory, which is what
// merges it - rather than setting the state by hand, so a page that stopped
// reading the answer fails here.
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

    // One page, through applyHistory: the reply is on it, the message it quotes
    // is not, and the core's answer carries the quote's name and first line.
    const load = (replies) => page.evaluate((replies) => {
      const peer = { key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Bilal' };
      state.peers[peer.key] = peer;
      if (!state.dialogs.some((d) => d.peer.key === peer.key)) {
        state.dialogs.push({ peer, dialog: { peer_key: peer.key, top_message: 900, unread: 0, read_inbox: 900 } });
      }
      state.active = peer.key;
      // Each case starts from a page with no answers merged yet.
      state.replies = { ...(state.replies || {}), [peer.key]: {} };
      applyHistory(peer.key, {
        messages: [{ peer_key: 'user:1', msg_id: 900, sender_key: 'user:1', ts: 1765000200, out: false,
          text: 'a reply', media_kind: '', media_json: '', reply_to: 900001, edit_ts: 0 }],
        peers: { 'user:1': peer },
        replies,
      }, []);
      renderMessages();
      const el = document.querySelector('.msg[data-id="900"] .quote');
      return el ? { name: el.querySelector('.quote-name')?.textContent, text: el.querySelector('.quote-text')?.textContent } : null;
    }, replies);

    // 1. The answer that came with the page is what the quote draws.
    const shown = await load({ 900001: { name: 'Bilal', text: 'the original line', out: false } });
    assert.ok(shown, 'the reply carries a quote');
    assert.equal(shown.name, 'Bilal', `the quote names the writer from the answer: ${JSON.stringify(shown)}`);
    assert.equal(shown.text, 'the original line', `the quote carries the first line: ${JSON.stringify(shown)}`);

    // 2. The account's own message says You.
    const own = await load({ 900001: { name: 'Bilal', text: 'mine', out: true } });
    assert.equal(own.name, 'You', `the quote names the account as You: ${JSON.stringify(own)}`);

    // 3. A media message with no text says what it is.
    const media = await load({ 900001: { name: 'Bilal', text: '', kind: 'photo', out: false } });
    assert.equal(media.text, 'photo', `a media quote says what it is: ${JSON.stringify(media)}`);

    // 4. Nothing known about the quoted message keeps the honest fallback: the
    //    quote is a way back to it, and it does not invent a line.
    const unknown = await load({});
    assert.equal(unknown.text, 'Press to load the original message', `an unknown quote says so: ${JSON.stringify(unknown)}`);

    // 5. Answers are keyed by chat as well as by id: a message id only means
    //    something inside its chat.
    const scoped = await page.evaluate(() => {
      state.replies['user:99'] = { 900001: { name: 'Someone else', text: 'a different chat', out: false } };
      const before = state.replies['user:1'];
      delete state.replies['user:1'];
      state.messages = state.messages.map((m) => ({ ...m, peer_key: 'user:99' }));
      renderMessages();
      const el = document.querySelector('.msg[data-id="900"] .quote');
      const text = el?.querySelector('.quote-text')?.textContent;
      state.messages = state.messages.map((m) => ({ ...m, peer_key: 'user:1' }));
      state.replies['user:1'] = before;
      renderMessages();
      return text;
    });
    assert.equal(scoped, 'a different chat', `the answer is read under the message's own chat: ${scoped}`);

    assert.deepEqual(errors, []);
    console.log('Reply preview: the answer travels with the page, the quote draws it, You for own, a media line, the fallback, and chat scoping');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
