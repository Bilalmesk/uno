// A channel post's comment count is drawn as a door, and a forum topic's reply
// count is the same number drawn as text. The three cases here are the ones
// that go wrong: a post whose count opens the discussion, a post whose count is
// a thread in the same chat, and a post with no count at all.
//
//   node test/ui/channel-comments.js http://127.0.0.1:8947/#peer=channel:901
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: { width: 1280, height: 900 },
  });
  const page = await browser.newPage();
  const url = process.argv[2];
  const base = url.split('#')[0];
  try {
    await page.goto(`${base}#peer=channel:901`, { waitUntil: 'networkidle2' });
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForFunction(() => document.querySelectorAll('#messages .msg').length > 0);
    await page.evaluate(() => localStorage.setItem('uno-lang', 'en'));

    const read = (id) => page.evaluate((msgID) => {
      const row = document.querySelector(`#messages .msg[data-id="${msgID}"]`);
      if (!row) return null;
      const button = row.querySelector('.msg-comments');
      if (!button) return { tag: '', label: '', aria: '', focusable: false };
      return {
        tag: button.tagName.toLowerCase(),
        label: (button.textContent || '').trim(),
        aria: button.getAttribute('aria-label') || '',
        focusable: button.tagName === 'BUTTON' && !button.disabled &&
          (button.tabIndex >= 0 || button.tabIndex === 0),
      };
    }, id);

    // A channel post with 42 comments: a real button, in the tab order, named
    // with the count so the number is not only in the pixels.
    const openable = await read(470);
    assert.equal(openable.tag, 'button', 'a post with comments draws a button');
    assert.equal(openable.label, '42 comments', 'the button keeps the count as its label');
    assert.match(openable.aria, /42/, 'the accessible name carries the count');
    assert.equal(openable.focusable, true, 'the button is in the tab order');

    // A forum topic's reply count is the same number and a thread in this chat,
    // not a discussion: it stays text and cannot be pressed.
    const thread = await read(471);
    assert.equal(thread.tag, 'span', 'a forum reply count stays text');
    assert.equal(thread.label, '12 comments', 'the count is still drawn');

    // No count, no door.
    const none = await read(472);
    assert.equal(none.tag, '', 'a post with no counter draws nothing');

    // Pressing it opens the discussion at the post's own copy of itself, which
    // carries a different id from the post.
    await page.evaluate(() => { document.querySelector('#messages .msg[data-id="470"] .msg-comments').click(); });
    await page.waitForFunction(() => state.active === 'channel:904', { timeout: 5000 });
    assert.equal(await page.evaluate(() => state.active), 'channel:904', 'the press opens the discussion chat');
    const asked = await page.evaluate(async () => (await (await fetch('/api/_stats')).json()));
    const discussionAsk = (asked.discussion_asks || []).find((a) => a.id === '470');
    assert.ok(discussionAsk, 'the press asked the core where the comments live');
    assert.equal(discussionAsk.peer, 'channel:901', 'it asked about the post it was pressed on');
    const historyAsk = (asked.history_asks || []).find((a) => a.peer === 'channel:904');
    assert.ok(historyAsk, 'the discussion history was read');
    assert.equal(historyAsk.around, 7001, 'the history lands on the discussion copy, not the post id');

    // A post whose comments are closed answers with a sentence and leaves the
    // button where it was: a missing button reads as a bug, a sentence does not.
    await page.goto(`${base}#peer=channel:901`, { waitUntil: 'networkidle2' });
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('#messages .msg[data-id="473"] .msg-comments');
    await page.evaluate(() => { document.querySelector('#messages .msg[data-id="473"] .msg-comments').click(); });
    await page.waitForFunction(() => document.querySelectorAll('#toasts .toast').length > 0, { timeout: 5000 });
    const said = await page.evaluate(() => ({
      text: (document.querySelector('#toasts .toast')?.textContent || '').trim(),
      still: !!document.querySelector('#messages .msg[data-id="473"] .msg-comments'),
      peer: state.active,
    }));
    assert.match(said.text, /Comments are closed on this post\./, 'the refusal is said in words');
    assert.equal(said.still, true, 'the button stays where it was');
    assert.equal(said.peer, 'channel:901', 'a refusal does not change the chat');

    // A reader who moves on before the answer arrives keeps the chat they
    // chose: the held reply must not open the discussion under them.
    await page.goto(`${base}#peer=channel:901`, { waitUntil: 'networkidle2' });
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('#messages .msg[data-id="470"] .msg-comments');
    const held = await page.evaluate(async () => {
      const original = api;
      let release;
      const held = new Promise((resolve) => { release = resolve; });
      api = async (path, options) => {
        if (path.startsWith('/api/discussion')) {
          const answer = await original(path, options);
          await held;
          return answer;
        }
        return original(path, options);
      };
      document.querySelector('#messages .msg[data-id="470"] .msg-comments').click();
      await openPeer('user:1');
      const before = state.active;
      release();
      await new Promise((r) => setTimeout(r, 800));
      api = original;
      return { before, after: state.active };
    });
    assert.equal(held.before, 'user:1', 'the reader moved to the chat they chose');
    assert.equal(held.after, 'user:1', 'a held comment answer does not move the reader');

    // Arabic: the button is there and its label is Arabic.
    await page.evaluate(() => localStorage.setItem('uno-lang', 'ar'));
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('#messages .msg[data-id="470"] .msg-comments');
    const arabic = await read(470);
    assert.equal(arabic.tag, 'button', 'the Arabic page draws the button too');
    assert.match(arabic.label, /[\u0600-\u06FF]/, 'the label reads in Arabic');
    assert.match(arabic.aria, /[\u0600-\u06FF]/, 'and so does the accessible name');

    console.log('ok channel-comments');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
