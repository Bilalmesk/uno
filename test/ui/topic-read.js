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
    // Choosing the topic is what makes this window that conversation.
    await page.evaluate(() => {
      // The reader's chosen topic is remembered per peer, which is what the bar
      // names; opening the window with the topic scopes its history.
      state.topicsByPeer.set('channel:901', 7);
      const opening = openPeer('channel:901', 0, null, { topic: 7 });
      const viewer = document.querySelector('#viewer');
      viewer.hidden = false;
      viewer.showModal();
      return opening;
    });
    await page.waitForSelector('.msg');
    await page.waitForFunction(() => document.querySelector('#topic-bar-name').textContent.trim() === 'Off topic');
    const floor = id => page.waitForFunction(want => topicFromList('channel:901', 7)?.read_inbox === want,
      { timeout: 6000 }, id).catch(async error => {
        console.error('waiting for floor', id, reads, await page.evaluate(() => ({
          visible: visibleUnreadIDs(document.querySelector('#messages')),
          focused: document.hasFocus(), covered: !!document.querySelector('dialog[open]'),
          read: topicReadState(), position: document.querySelector('#messages').scrollTop,
        })));
        throw error;
      });
    await page.waitForNetworkIdle();
    assert.equal(await page.evaluate(() => document.querySelector('#viewer').open), true);
    assert.deepEqual(reads, [], 'a topic behind the photo viewer must remain unread');
    const hidden = await page.addStyleTag({ content: '#messages .msg:is([data-id="470"],[data-id="472"]) { display:none !important; }' });

    await page.evaluate(() => closeViewer(false));
    await page.waitForNetworkIdle();
    assert.deepEqual(reads, [], 'a visible later message cannot clear an unseen first unread');
    assert.equal(await page.evaluate(() => topicFromList('channel:901', 7).unread), 3);

    // Put the first two unread rows together, with a viewport-sized gap
    // before the third. Use real wheel input to reveal them in order.
    await page.addStyleTag({ content: '#messages .msg[data-id="471"] { margin-bottom: 850px !important; }' });
    await hidden.evaluate(el => el.remove());
    const box = await page.$('#messages');
    await box.hover();
    await page.mouse.wheel({ deltaY: 1800 });
    await page.waitForNetworkIdle();
    await page.mouse.wheel({ deltaY: -1800 });
    await floor(471);
    assert.equal(await page.evaluate(() => topicFromList('channel:901', 7).unread), 1);
    assert.ok((await bar()).note, 'the last unread message keeps its badge');
    assert.deepEqual(reads, [{ peer: 'channel:901', max_id: 471, topic: 7 }]);
    await page.evaluate(() => {
      const viewer = document.querySelector('#viewer');
      viewer.hidden = false;
      viewer.showModal();
      const box = document.querySelector('#messages');
      box.scrollTop = box.scrollHeight;
    });
    await page.waitForNetworkIdle();
    assert.equal(reads.length, 1, 'covered scroll cannot advance the topic');
    await page.evaluate(() => closeViewer(false));
    await floor(472);
    await page.mouse.wheel({ deltaY: -100 });
    await page.mouse.wheel({ deltaY: 100 });
    await page.waitForNetworkIdle();
    assert.deepEqual(reads, [471, 472].map(max_id => ({ peer: 'channel:901', max_id, topic: 7 })),
      'no sibling, forum-wide or duplicate receipts');
    assert.equal((await bar()).note, '', 'the badge clears after the final visible row');

    // The same event from another device: the page is told which topic moved
    // and re-reads the list, which is what makes the update apply rather than
    // merely be acknowledged.
    const count = reads.length;
    await page.evaluate(async () => {
      const peer = 'channel:901';
      const row = topicFromList(peer, 7);
      if (!visibleUnreadIDs(document.querySelector('#messages')).includes(472)) throw new Error('missing visible control');
      row.read_inbox = 471;
      row.unread = 2;
      const view = topicReader;
      const saved = { ...view };
      try {
        view.sent = 0;
        // One unread is missing from the loaded window. The visible last
        // message must not consume it, even with a valid session.
        await sendTopicRead(view);
        row.unread = 1;
        view.load--;
        await sendTopicRead(view);
        view.load++;
        view.sameSession = () => false;
        await sendTopicRead(view);
      } finally {
        Object.assign(view, saved);
      }
    });
    await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/api/topics' && r.ok()),
      page.evaluate(() => handleEvent('topic_read', { peer_key: 'channel:901', topic: 7, read_inbox: 472, unread: 0 })),
    ]);
    await page.waitForFunction(() => topicFromList('channel:901', 7)?.read_inbox === 472);
    assert.equal(reads.length, count, 'stale loads and sessions cannot send receipts');
    assert.equal((await bar()).note, '', 'a topic read from another device leaves the badge cleared');

    assert.deepEqual(errors, [], 'no page errors');
    console.log('ok topic-read');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
