const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Reading a topic sends the topic's own read - messages.readDiscussion on the
// core's side - and never the chat's read, which carries no thread and would
// clear every other topic in the forum on the server. The badge and the unread
// line come from Telegram's topic list, so the list is re-read after a read
// rather than counted down in the page.
//
//   node test/ui/topic-read.js http://127.0.0.1:8972/#peer=channel:901
const TARGET = process.argv[2] || 'http://127.0.0.1:8972/#peer=channel:901';

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-prefers-reduced-motion'],
    defaultViewport: { width: 1200, height: 800 },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const reads = [];
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (url.pathname === '/api/read' && r.method() === 'POST') {
      try { reads.push(JSON.parse(r.postData() || '{}')); } catch { reads.push({}); }
    }
  });
  try {
    await page.goto(TARGET, { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');

    const bar = () => page.evaluate(() => ({
      hidden: document.querySelector('#topic-bar').hidden,
      name: document.querySelector('#topic-bar-name').textContent.trim(),
      note: document.querySelector('#topic-bar-state').hidden ? '' : document.querySelector('#topic-bar-state').textContent.trim(),
    }));

    // The forum opens in its peer-wide view, which is the chat's own history:
    // there the ordinary chat read is the right call. It must carry no topic.
    const before = await bar();
    assert.equal(before.name, 'Forum messages', 'the forum opens without a topic');
    assert.ok(reads.every((r) => !r.topic), `a topic read was sent before one was chosen: ${JSON.stringify(reads)}`);
    reads.length = 0;
    await page.addStyleTag({ content: '#messages .msg[data-id="472"] { display:none !important; }' });

    // Choosing the topic is what makes this window that conversation.
    await page.evaluate(() => {
      // The reader's chosen topic is remembered per peer, which is what the bar
      // names; opening the window with the topic scopes its history.
      state.topicsByPeer.set('channel:901', 7);
      return openPeer('channel:901', 0, null, { topic: 7 });
    });
    await page.waitForSelector('.msg');
    await page.waitForFunction(() => document.querySelector('#topic-bar-name').textContent.trim() === 'Off topic');
    // Opening a topic lands on its newest message, which is the read: it goes
    // out for the topic and the chat's own read is never sent from a topic view.
    await page.waitForFunction(() => topicFromList('channel:901', 7)?.read_inbox === 471);
    const topicRead = reads.filter((r) => r.topic === 7);
    assert.ok(topicRead.length >= 1, `no topic read was sent: ${JSON.stringify(reads)}`);
    assert.ok(topicRead[0].max_id > 0, 'the read carries the position reached');
    assert.ok(topicRead.every(r => r.max_id === 471 && r.peer === 'channel:901'),
      'only visible topic rows advance its marker: ' + JSON.stringify(topicRead));
    assert.ok(reads.every((r) => r.topic === 7), `a chat-level read escaped from a topic: ${JSON.stringify(reads)}`);

    // The badge comes from Telegram's list, so the list is re-read and the
    // topic comes back read rather than being counted down in the page.
    await page.waitForFunction(() => {
      const note = document.querySelector('#topic-bar-state');
      return !note || note.hidden || note.textContent.trim() === '';
    }, { timeout: 5000 });
    const after = await bar();
    assert.equal(after.note, '', 'the topic badge cleared once Telegram had it read');

    // The same event from another device: the page is told which topic moved
    // and re-reads the list, which is what makes the update apply rather than
    // merely be acknowledged.
    const count = reads.length;
    await page.evaluate(async () => {
      const peer = 'channel:901';
      topicFromList(peer, 7).read_inbox = 460;
      await sendTopicRead(peer, 7, state.chatLoad - 1, () => true);
      await sendTopicRead(peer, 7, state.chatLoad, () => false);
      await sendTopicRead(peer, 1, state.chatLoad, () => true);
    });
    await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/api/topics' && r.ok()),
      page.evaluate(() => handleEvent('topic_read', { peer_key: 'channel:901', topic: 7, read_inbox: 471, unread: 0 })),
    ]);
    await page.waitForFunction(() => topicFromList('channel:901', 7)?.read_inbox === 471);
    assert.equal(reads.length, count, 'stale loads and sessions cannot send receipts');
    assert.equal((await bar()).note, '', 'a topic read from another device leaves the badge cleared');

    assert.deepEqual(errors, [], 'no page errors');
    console.log('ok topic-read');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
