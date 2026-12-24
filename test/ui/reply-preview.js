const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A quote prints who wrote the message it quotes and its first line the moment
// the row exists, from what this device holds. The message being quoted is
// usually outside the page that is loaded, which is the case this covers: the
// core sends its name and line with the page, so the quote never asks for a
// message the app already has.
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

    // A page holding only the reply, with the core's answer about the message it
    // quotes, and nothing about that message on screen.
    const quote = (replies) => page.evaluate((replies) => {
      const peer = { key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Bilal' };
      state.peers[peer.key] = peer;
      if (!state.dialogs.some((d) => d.peer.key === peer.key)) {
        state.dialogs.push({ peer, dialog: { peer_key: peer.key, top_message: 12, unread: 0, read_inbox: 12 } });
      }
      state.active = peer.key;
      state.replies = replies;
      state.messages = [{ peer_key: 'user:1', msg_id: 12, sender_key: 'user:1', ts: 1765000200,
        out: false, text: 'a reply', media_kind: '', media_json: '', reply_to: 10, edit_ts: 0 }];
      renderMessages();
      const el = document.querySelector('.msg[data-id="12"] .quote');
      return el ? { name: el.querySelector('.quote-name')?.textContent, text: el.querySelector('.quote-text')?.textContent } : null;
    }, replies);

    // 1. The core's answer is what the quote draws, with no press and no fetch.
    const shown = await quote({ 10: { name: 'Bilal', text: 'the original line', out: false } });
    assert.ok(shown, 'the reply carries a quote');
    assert.equal(shown.name, 'Bilal', `the quote names the writer: ${JSON.stringify(shown)}`);
    assert.equal(shown.text, 'the original line', `the quote carries the first line: ${JSON.stringify(shown)}`);

    // 2. Own message: the quote says You, not the account's own title.
    const own = await quote({ 10: { name: 'Bilal', text: 'mine', out: true } });
    assert.equal(own.name, 'You', `the quote names the account as You: ${JSON.stringify(own)}`);

    // 3. A media message with no text shows what it is rather than an empty line.
    const media = await quote({ 10: { name: 'Bilal', text: '', kind: 'photo', out: false } });
    assert.equal(media.text, 'photo', `a media quote says what it is: ${JSON.stringify(media)}`);

    // 4. A reply to a message this device never kept keeps the honest fallback:
    //    the quote is a way back to it, and says so rather than inventing text.
    const unknown = await quote({});
    assert.equal(unknown.text, 'Press to load the original message', `an unknown quote says so: ${JSON.stringify(unknown)}`);

    assert.deepEqual(errors, []);
    console.log('Reply preview: the name and first line from the cache, You for own, a media line, and the honest fallback');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
