const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A message that arrives while the app is open must end up somewhere the person
// can see it, whether it opens a new chat, arrives during another dialog's
// refresh, or lands while the reader is scrolled up in a long chat.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1040, height: 800 });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const origin = process.argv[2] || 'http://127.0.0.1:8921/';
    // Deliberately start from a mutated synthetic fixture as a retry would.
    // Its own reset must restore the original absence, not relax that check.
    assert.ok((await fetch(new URL('/test/live-dialog', origin), { method: 'POST' })).ok);
    const reset = await fetch(new URL('/test/live-dialog-reset', origin), { method: 'POST' });
    assert.ok(reset.ok && (await reset.json()).reset === true, 'live fixture reset must be acknowledged');
    await page.goto(origin, { waitUntil: 'networkidle2' });
    await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { visible: true });

    // Shape one: a message for a chat with no dialog row at all.
    assert.equal(await page.$('#chatlist .row[data-peer="user:77"]'), null, 'the new chat starts out absent');
    // Now the fixture may know the chat, because the message is on its way.
    await page.evaluate(() => fetch('/test/live-dialog', { method: 'POST' }));
    await page.evaluate(() => window.__unoEvent('message', {
      peer_key: 'user:77',
      message: {
        peer_key: 'user:77', msg_id: 900, sender_key: 'user:77', ts: Math.floor(Date.now() / 1000),
        text: 'arrived while you were elsewhere', media_kind: '', media_json: '', out: false,
        reply_to: 0, edit_ts: 0,
      },
    }));
    try {
      await page.waitForSelector('#chatlist .row[data-peer="user:77"]', { visible: true, timeout: 5000 });
    } catch {
      throw new Error('a message for a chat with no dialog row created no row');
    }

    // The row carries the unread count the core reported, checked before it is
    // opened because opening it is what clears the count.
    const unread = await page.evaluate(() =>
      state.dialogs.find(d => d.peer.key === 'user:77')?.dialog.unread ?? null);
    assert.ok(unread === 1, `the new chat's unread count is ${unread}, want 1`);

    // Opening it shows the message itself, not an empty chat.
    await page.click('#chatlist .row[data-peer="user:77"]');
    await page.waitForSelector('#messages .msg[data-id="900"]', { visible: true, timeout: 5000 });
    const body = await page.$eval('#messages .msg[data-id="900"] .bubble', el => el.textContent);
    assert.match(body, /arrived while you were elsewhere/);

    // Shape three: a message landing while the reader is scrolled up in a long
    // chat. It must be in the list and must draw when they come back down.
    await page.click('#chatlist .row[data-peer="user:1"]');
    await page.waitForSelector('#messages .msg[data-id="1404"]', { visible: true });
    const initialFrom = await page.evaluate(() => state.memFrom);
    assert.ok(initialFrom > 0, 'the long chat starts in a bounded window');
    await page.evaluate(() => { document.querySelector('#messages').scrollTop = 0; });
    await page.waitForFunction(from => state.memFrom < from, { timeout: 5000 }, initialFrom);
    await page.evaluate(() => window.__unoEvent('message', {
      peer_key: 'user:1',
      message: {
        peer_key: 'user:1', msg_id: 5000, sender_key: 'user:1', ts: Math.floor(Date.now() / 1000),
        text: 'arrived while you were scrolled up', media_kind: '', media_json: '', out: false,
        reply_to: 0, edit_ts: 0,
      },
    }));
    await page.waitForFunction(() => state.messages.some(m => m.msg_id === 5000), { timeout: 5000 });
    // The edge of this DOM window is not necessarily the newest cached row.
    // Walk its contiguous pages, preserving the real arrival assertion, rather
    // than interpreting one local scroll as the explicit Latest action.
    for (let step = 0; step < 12 && !await page.$('#messages .msg[data-id="5000"]'); step++) {
      const before = await page.evaluate(() => state.memTo);
      await page.evaluate(() => { const box = document.querySelector('#messages'); box.scrollTop = box.scrollHeight; });
      await page.waitForFunction(n => state.memTo > n, { timeout: 5000 }, before);
      const after = await page.evaluate(() => state.memTo);
      assert.ok(after - before <= 50, 'ordinary scrolling extends no more than one page');
    }
    await page.waitForSelector('#messages .msg[data-id="5000"]', { visible: true, timeout: 5000 });
    await page.evaluate(() => { const box = document.querySelector('#messages'); box.scrollTop = box.scrollHeight; });
    await page.waitForFunction(() => {
      const box = document.querySelector('#messages').getBoundingClientRect();
      const row = document.querySelector('#messages .msg[data-id="5000"]').getBoundingClientRect();
      return row.top < box.bottom && row.bottom > box.top;
    });

    // Appending a tall message should follow a reader at the end, but never
    // pull a reader out of history. Test both sides of the paging threshold.
    const edge = await page.evaluate(() => {
      const box = document.querySelector('#messages');
      const jump = document.querySelector('#jump');
      const seed = state.messages.at(-1);
      const append = id => appendMessage({ ...seed, msg_id: id, text: 'A tall arrival. '.repeat(80) });
      const scroll = gap => {
        box.scrollTop = box.scrollHeight - box.clientHeight - gap;
        box.dispatchEvent(new Event('scroll'));
        return !jump.hidden;
      };
      scroll(0);
      append(5001);
      const gap = box.scrollHeight - box.clientHeight - box.scrollTop;
      const near = scroll(159);
      const atEdge = scroll(160);
      const top = box.scrollTop;
      append(5002);
      return { gap, near, atEdge, stayed: box.scrollTop === top };
    });
    assert.deepEqual(edge, { gap: 0, near: false, atEdge: true, stayed: true });

    // At an ordinary window edge in a large loaded history, draw only the
    // next contiguous page and preserve the visible anchor. The explicit
    // Latest button is the separate, bounded way to jump over those pages.
    const walk = await page.evaluate(() => {
      const box = document.querySelector('#messages');
      const seed = state.messages.find(m => m.peer_key === 'user:1' && m.msg_id === 5000);
      state.messages = Array.from({ length: 10000 }, (_, i) => ({
        ...seed, msg_id: i + 1, text: 'Synthetic history row ' + (i + 1), ts: 1700000000 + i,
      }));
      state.hasMore = false;
      state.pinBottom = false;
      renderMessages(1000);
      const originals = { markup: messageMarkup, append: box.appendChild };
      let rendered = 0, peak = 0;
      messageMarkup = (...args) => { rendered++; return originals.markup(...args); };
      box.appendChild = function (child) {
        const result = originals.append.call(this, child);
        peak = Math.max(peak, this.querySelectorAll('.msg').length);
        return result;
      };
      try {
        const pages = [];
        for (let n = 0; n < 2; n++) {
          box.scrollTop = box.scrollHeight;
          const anchor = visibleMessageAnchors(box)[0];
          const before = rendered;
          box.dispatchEvent(new Event('scroll'));
          const after = box.querySelector('.msg[data-id="' + anchor.id + '"]');
          pages.push({
            from: state.memFrom, to: state.memTo, work: rendered - before,
            last: Number([...box.querySelectorAll('.msg')].at(-1)?.dataset.id),
            anchorDelta: after ? Math.abs(after.getBoundingClientRect().top - anchor.top) : null,
          });
        }
        const before = rendered;
        document.querySelector('#jump').click();
        return { pages, peak, latest: state.memTo, latestWork: rendered - before,
          latestLast: Number([...box.querySelectorAll('.msg')].at(-1)?.dataset.id) };
      } finally {
        messageMarkup = originals.markup;
        box.appendChild = originals.append;
      }
    });
    assert.deepEqual(walk.pages.map(p => [p.from, p.to, p.work, p.last]), [
      [1050, 1300, 50, 1300], [1100, 1350, 50, 1350],
    ], 'ordinary scrolling cannot skip loaded intermediate rows or build the entire cache');
    assert.ok(walk.pages.every(p => p.anchorDelta !== null && p.anchorDelta <= 2), 'visible row stays in place');
    assert.ok(walk.peak <= 300, 'at most one 50-row page is attached before trimming');
    assert.deepEqual([walk.latest, walk.latestWork, walk.latestLast], [10000, 250, 10000],
      'explicit Latest still reaches the last loaded message with bounded markup');

    // Hold the first snapshot while later, distinct chats arrive. Each
    // synthetic dialog is visible only after one of the scripted snapshots.
    await page.goto((process.argv[2] || 'http://127.0.0.1:8921/'), { waitUntil: 'networkidle2' });
    await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { visible: true });
    await page.evaluate(async () => {
      const original = window.fetch.bind(window);
      const base = await (await original('/api/dialogs')).json();
      const rows = new Map();
      const fixture = window.tailFixture = { requests: [], total: 0 };
      fixture.arrive = id => {
        const key = 'user:' + id;
        const ts = Math.floor(Date.now() / 1000);
        const message = { peer_key: key, msg_id: id * 10, sender_key: key, ts, text: 'Live first message ' + id,
          media_kind: '', media_json: '', out: false, reply_to: 0, edit_ts: 0 };
        rows.set(id, { peer: { key, id, kind: 'user', title: 'Fresh chat ' + id },
          dialog: { peer_key: key, top_message: message.msg_id, order_ts: ts, unread: 1, folder: 0 }, last: message });
        window.__unoEvent('message', { peer_key: key, message });
      };
      fixture.finish = (...ids) => fixture.requests.shift().resolve(Response.json({
        ...base, dialogs: [...base.dialogs, ...ids.map(id => rows.get(id))],
      }));
      fixture.fail = () => fixture.requests.shift().reject(new Error('Synthetic dialog read failure'));
      window.fetch = (url, options) => {
        if (new URL(url, location.href).pathname !== '/api/dialogs') return original(url, options);
        fixture.total++;
        return new Promise((resolve, reject) => fixture.requests.push({ resolve, reject }));
      };
    });
    await page.evaluate(() => window.tailFixture.arrive(90));
    await page.waitForFunction(() => window.tailFixture.total === 1);
    await page.evaluate(() => {
      // This callback happens before the first snapshot settles. That
      // snapshot cannot contain chat 91; a trailing request must show it.
      window.tailFixture.arrive(91);
      window.tailFixture.finish(90);
    });
    await page.waitForSelector('#chatlist .row[data-peer="user:90"]', { visible: true });
    assert.equal(await page.$('#chatlist .row[data-peer="user:91"]'), null);
    // A third chat arrives during the same cooldown and should be batched.
    await page.evaluate(() => window.tailFixture.arrive(92));
    assert.equal(await page.evaluate(() => window.tailFixture.total), 1);
    try {
      await page.waitForFunction(() => window.tailFixture.total === 2, { timeout: 7000 });
    } catch {
      assert.fail('a second and third unknown chat arriving around a snapshot did not trigger a trailing refresh');
    }
    await page.evaluate(() => window.tailFixture.fail());
    await page.waitForFunction(() => window.tailFixture.total === 3, { timeout: 7000 });
    await page.evaluate(() => window.tailFixture.finish(90, 91, 92));
    for (const id of [91, 92]) {
      await page.waitForSelector('#chatlist .row[data-peer="user:' + id + '"]', { visible: true });
      assert.equal(await page.evaluate(id => state.dialogs.find(d => d.peer.id === id)?.dialog.unread, id), 1);
    }

    assert.deepEqual(errors, [], 'no page errors or uncaught refresh failures');
    console.log('Live messages: unknown chats from busy and cooldown periods appear, a failed snapshot retries, and live history stays visible.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
