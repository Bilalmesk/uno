const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const { fixFixtureDates, atMidnight } = require('./unread-boundary');

// Opening an unread chat lands the reader on the first unread message; the
// chat stays unread until Telegram's authoritative read update says otherwise,
// the badge counts down on that update, and walking away from the landing in
// either direction pages real history: upward through /api/messages?before=
// and downward through ?after= (the server's around window is bounded to 41
// rows). Back to latest leaves the jump for the newest messages instead of
// re-anchoring on the unread boundary, and a cache 404 on the anchor falls
// back to the bottom once.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    defaultViewport: { width: 1100, height: 760 },
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const TARGET = process.argv[2] || 'http://127.0.0.1:8945/#peer=user:2';
  const stats = (page) => page.evaluate(async () => (await fetch('/api/_stats')).json());
  const openJump = async (page) => {
    await page.goto(TARGET, { waitUntil: 'networkidle2' });
    await page.waitForSelector('#chatlist .row[data-peer="user:2"]', { visible: true });
    await page.click('#chatlist .row[data-peer="user:2"]');
    await page.waitForSelector('#messages .msg', { visible: true });
    await new Promise((r) => setTimeout(r, 700));
  };
  try {
    // ---- Landing, bounded window, paging up, badge protocol ----
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.goto(TARGET, { waitUntil: 'networkidle2' });
    await page.waitForSelector('#chatlist .row[data-peer="user:2"]', { visible: true });
    const badge = await page.$eval('#chatlist .row[data-peer="user:2"] .badge', (el) => el.textContent);
    assert.equal(badge, '6', 'the unread chat carries its badge');
    assert.equal((await page.$$('#chatlist .row[data-peer="user:2"]')).length, 1,
      'a peer on overlapping dialog pages appears only once');

    await page.click('#chatlist .row[data-peer="user:2"]');
    await page.waitForSelector('#messages .msg', { visible: true });
    await new Promise((r) => setTimeout(r, 700));
    const landed = await page.evaluate(() => {
      const box = document.querySelector('#messages');
      const boxRect = box.getBoundingClientRect();
      let atTop = null;
      let topGap = Infinity;
      for (const row of box.querySelectorAll('.msg[data-id]')) {
        const gap = Math.abs(row.getBoundingClientRect().top - boxRect.top);
        if (gap < topGap) { topGap = gap; atTop = Number(row.dataset.id); }
      }
      const divider = box.querySelector('.divider.unread');
      const dividerFirst = divider && divider.nextElementSibling;
      const dividerOnScreen = !!divider && divider.getBoundingClientRect().top >= boxRect.top - 1;
      const ids = [...box.querySelectorAll('.msg[data-id]')].map((r) => Number(r.dataset.id));
      return {
        atTop,
        dividerBeforeUnread: divider ? Number(dividerFirst?.dataset.id) : null,
        dividerOnScreen,
        lastOnScreen: [...box.querySelectorAll('.msg[data-id]')].some((row) =>
          Number(row.dataset.id) === 640 && row.getBoundingClientRect().top < boxRect.bottom),
        contextVisible: !document.querySelector('#jump')?.hidden,
        latestLabel: document.querySelector('#jump-label')?.textContent,
        count: ids.length, oldest: Math.min(...ids), newest: Math.max(...ids),
      };
    });
    // The landing starts on the last read message so the divider and the first
    // unseen message are both in view, with real context above them. The first
    // unread message is still the one the landing is named for.
    assert.equal(landed.atTop, 600, `the landing starts one message above the boundary, got ${landed.atTop}`);
    assert.equal(landed.dividerBeforeUnread, 601, 'the unread divider leads the first unseen message');
    assert.equal(landed.dividerOnScreen, true, 'the divider is on screen, not scrolled off above');
    assert.equal(landed.lastOnScreen, false, 'the bottom of the chat is not on screen');
    // The landing names the line with the divider and offers the way out in the
    // button above the composer. The strip that repeated both is gone: it read
    // as a second control for the same thing.
    assert.equal(landed.contextVisible, true, 'the way back is offered while the landing is up in history');
    assert.equal(landed.latestLabel, 'Back to latest');
    // The production bounded around window: radius 20 around 601.
    assert.equal(landed.count, 41, `the land is the bounded 41-row window, got ${landed.count}`);
    assert.equal(landed.oldest, 581, 'the window reaches 20 rows above the boundary');
    assert.equal(landed.newest, 621, 'the window reaches 20 rows below the boundary');
    let s = await stats(page);
    assert.ok(s.message_requests.some((r) => r.around === 601), 'the landing asked for the boundary with around=');
    assert.equal(s.full_reads.length, 0, 'opening an unread chat does not mark it read');
    assert.equal(await page.$eval('#chatlist .row[data-peer="user:2"] .badge', (el) => el.textContent), '6',
      'the badge stands while nothing new is in view');

    // Walking up from the bounded window asks for older history: hasMore must
    // not have waited for a 50-row page that around never returns.
    await page.evaluate(() => {
      const box = document.querySelector('#messages');
      // A person scrolls with the wheel; the page fetches ahead of a reader, not
      // of a position set by a script.
      box.dispatchEvent(new WheelEvent('wheel', { deltaY: -12, bubbles: true }));
      box.scrollTop = 0;
      box.dispatchEvent(new Event('scroll'));
    });
    await page.waitForFunction(async () => {
      const st = await (await fetch('/api/_stats')).json();
      return st.message_requests.some((r) => r.before === 581);
    }, { timeout: 6000, polling: 200 });
    await new Promise((r) => setTimeout(r, 400));
    const afterUp = await page.evaluate(() => {
      const ids = [...document.querySelectorAll('#messages .msg[data-id]')].map((r) => Number(r.dataset.id));
      return { oldest: Math.min(...ids), count: ids.length };
    });
    assert.ok(afterUp.oldest < 581, `scrolling up loaded older history, oldest now ${afterUp.oldest}`);
    assert.ok(afterUp.count > 41, `older rows were added, got ${afterUp.count}`);

    // Scrolling the unseen messages into view moves the provisional floor, and
    // the provisional answer never touches the badge: only Telegram's read
    // update is authority for unread.
    await page.evaluate(() => {
      const box = document.querySelector('#messages');
      const target = box.querySelector('.msg[data-id="620"]');
      box.dispatchEvent(new WheelEvent('wheel', { deltaY: 12, bubbles: true }));
      target.scrollIntoView({ block: 'center' });
      box.dispatchEvent(new Event('scroll'));
    });
    await page.waitForFunction(async () => {
      const st = await (await fetch('/api/_stats')).json();
      return st.partial_reads.some((r) => r.max_id >= 604);
    }, { timeout: 6000, polling: 250 });
    s = await stats(page);
    assert.equal(s.full_reads.length, 0, 'a partial walk still does not clear the chat');
    assert.equal(await page.$eval('#chatlist .row[data-peer="user:2"] .badge', (el) => el.textContent), '6',
      'a partial read does not change the badge by itself');

    // A provisional event (viewport progress, local only) never moves the
    // badge or the confirmed cursor.
    await page.evaluate(() => handleEvent('dialog_meta', {
      peer_key: 'user:2', read_provisional: 620, provisional_read: true,
    }));
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(await page.$eval('#chatlist .row[data-peer="user:2"] .badge', (el) => el.textContent), '6',
      'a provisional event leaves the badge alone');

    // Telegram's authoritative read update (updateReadHistoryInbox) carries the
    // remaining count; the badge drains on that.
    await page.evaluate(() => handleEvent('dialog_meta', {
      peer_key: 'user:2', read_inbox: 620, unread: 20, unread_mark: true,
    }));
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await page.$eval('#chatlist .row[data-peer="user:2"] .badge', (el) => el.textContent), '20',
      'the badge applies the authoritative remaining count');

    // Scrolling to the bottom of the loaded window loads the messages newer
    // than the window's edge through ?after= instead of stalling at 621; once
    // the newest message is on screen the chat is read and the bar closes.
    await page.evaluate(() => {
      const box = document.querySelector('#messages');
      box.dispatchEvent(new WheelEvent('wheel', { deltaY: 12, bubbles: true }));
      box.scrollTop = box.scrollHeight;
      box.dispatchEvent(new Event('scroll'));
    });
    await page.waitForFunction(async () => {
      const st = await (await fetch('/api/_stats')).json();
      return st.message_requests.some((r) => r.after > 0);
    }, { timeout: 6000, polling: 200 });
    await new Promise((r) => setTimeout(r, 500));
    const afterDown = await page.evaluate(() => {
      const ids = [...document.querySelectorAll('#messages .msg[data-id]')].map((r) => Number(r.dataset.id));
      return { newest: Math.max(...ids), ids };
    });
    assert.equal(afterDown.newest, 640, `scrolling down loaded the newest messages, newest ${afterDown.newest}`);
    await page.evaluate(() => {
      const box = document.querySelector('#messages');
      box.dispatchEvent(new WheelEvent('wheel', { deltaY: 12, bubbles: true }));
      box.scrollTop = box.scrollHeight;
      box.dispatchEvent(new Event('scroll'));
    });
    await page.waitForFunction(async () => {
      const st = await (await fetch('/api/_stats')).json();
      return st.full_reads.length >= 1;
    }, { timeout: 8000, polling: 300 });
    await page.waitForFunction(() => document.querySelector('#jump')?.hidden === true,
      { timeout: 4000, polling: 200 });
    assert.equal(await page.$eval('#jump', (el) => el.hidden), true, 'the unread context bar closes at the bottom');
    assert.equal(errors.length, 0, 'no page errors: ' + errors.join(' | '));
    await page.close();

    // ---- Back to latest leaves the jump for the newest messages ----
    const back = await browser.newPage();
    const backErrors = [];
    back.on('pageerror', (err) => backErrors.push(err.message));
    await openJump(back);
    // The bubble is a scroll to the newest message, not a fresh window: it
    // walks down from the landing through the pages that follow it, which is
    // what the reader sees, so wait for the newest row to be in the list and on
    // screen rather than for one request of a particular shape.
    await back.click('#jump');
    await back.waitForFunction(() => {
      const box = document.querySelector('#messages');
      const rows = [...box.querySelectorAll('.msg[data-id]')];
      if (!rows.length) return false;
      const last = rows[rows.length - 1];
      return Number(last.dataset.id) === 640 &&
        last.getBoundingClientRect().bottom <= box.getBoundingClientRect().bottom + 4;
    }, { timeout: 10000, polling: 200 });
    await back.waitForFunction(() => document.querySelector('#jump')?.hidden === true,
      { timeout: 4000, polling: 200 });
    await new Promise((r) => setTimeout(r, 500));
    const latestView = await back.evaluate(() => {
      const box = document.querySelector('#messages');
      const boxRect = box.getBoundingClientRect();
      const rows = [...box.querySelectorAll('.msg[data-id]')];
      return {
        newest: rows.length ? Math.max(...rows.map((r) => Number(r.dataset.id))) : 0,
        newestOnScreen: !!rows.length && rows[rows.length - 1].getBoundingClientRect().bottom <= boxRect.bottom + 4,
        contextHidden: document.querySelector('#jump')?.hidden === true,
      };
    });
    assert.equal(latestView.newest, 640, `Back to latest shows the newest messages, newest ${latestView.newest}`);
    assert.equal(latestView.newestOnScreen, true, 'Back to latest lands at the bottom of the chat');
    assert.equal(latestView.contextHidden, true, 'Back to latest closes the unread context bar');
    const backStats = await stats(back);
    assert.ok(backStats.full_reads.length >= 1, 'reaching the newest message posts the whole-chat read');
    assert.equal(backErrors.length, 0, 'no page errors on Back to latest: ' + backErrors.join(' | '));
    await back.close();

    // ---- An arrival in the historical view is counted, not dropped ----
    const arr = await browser.newPage();
    const arrErrors = [];
    arr.on('pageerror', (err) => arrErrors.push(err.message));
    await openJump(arr);
    await arr.evaluate(() => window.__unoEvent('message', {
      peer_key: 'user:2',
      message: {
        peer_key: 'user:2', msg_id: 641, sender_key: 'user:2', ts: Math.floor(Date.now() / 1000),
        text: 'arrived while up in history', media_kind: '', media_json: '',
        out: false, reply_to: 0, edit_ts: 0,
      },
    }));
    await new Promise((r) => setTimeout(r, 300));
    const arrival = await arr.evaluate(() => ({
      unread: state.dialogs.find((d) => d.peer.key === 'user:2')?.dialog?.unread,
      has: state.messages.some((m) => m.msg_id === 641),
      contextVisible: !document.querySelector('#jump')?.hidden,
    }));
    assert.equal(arrival.unread, 7, 'an arrival in the historical view counts on the badge');
    assert.equal(arrival.has, true, 'an arrival in the historical view is kept in the list');
    assert.equal(arrival.contextVisible, true, 'the jump context stays while up in history');
    assert.equal(arrErrors.length, 0, 'no page errors on arrival: ' + arrErrors.join(' | '));
    await arr.close();

    // ---- A cache 404 on the unread anchor falls back to the bottom once ----
    const gone = await browser.newPage();
    const goneErrors = [];
    gone.on('pageerror', (err) => goneErrors.push(err.message));
    let saw404 = false;
    const askedAround = [];
    await gone.setRequestInterception(true);
    gone.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname === '/api/messages' && url.searchParams.get('around')) {
        askedAround.push(url.searchParams.get('around'));
        if (!saw404) {
          saw404 = true;
          return request.respond({ status: 404, contentType: 'application/json',
            body: JSON.stringify({ error: 'that message is no longer in the cache' }) });
        }
      }
      return request.continue();
    });
    await gone.goto(TARGET, { waitUntil: 'networkidle2' });
    await gone.waitForSelector('#chatlist .row[data-peer="user:2"]', { visible: true });
    await gone.click('#chatlist .row[data-peer="user:2"]');
    await gone.waitForSelector('#messages .msg', { visible: true });
    await new Promise((r) => setTimeout(r, 800));
    const fallback = await gone.evaluate(() => ({
      failed: !!document.querySelector('#messages .hit-empty-failed'),
      rows: document.querySelectorAll('#messages .msg[data-id]').length,
      contextHidden: document.querySelector('#jump')?.hidden === true,
    }));
    assert.equal(saw404, true, 'the test served the 404 anchor');
    assert.equal(fallback.failed, false, 'a cache 404 on the anchor does not show an error');
    assert.ok(fallback.rows > 0, 'the chat opened from the bottom after the missing anchor');
    assert.equal(fallback.contextHidden, true, 'the jump context is closed after the fallback');
    assert.equal(askedAround.length, 1, `the missing anchor was requested once, not looped: ${JSON.stringify(askedAround)}`);
    assert.equal(goneErrors.length, 0, 'no page errors after the fallback: ' + goneErrors.join(' | '));
    await gone.close();


    // ---- Channels: passive compact landing and an unavailable boundary ----
    const channel = await browser.newPage();
    const channelReads = [];
    const refillAsked = [];
    const missingRequests = [];
    const heldFinalReads = [];
    // A jump held open while the account's own read cursor moves. The cursor
    // moves by a dialog_meta, which is what the core publishes after a read
    // elsewhere; a dialogs snapshot instead would rebuild the row entries and
    // orphan the dialog object the jump captured.
    const heldJump = { 'channel:810': [], 'channel:811': [], 'channel:812': [] };
    const shapeReads = [];
    let dialogsSnapshots = 0;
    const retryPeers = ['channel:806', 'channel:807'];
    await channel.setRequestInterception(true);
    channel.on('request', async (request) => {
      const url = new URL(request.url());
      const key = url.searchParams.get('peer');
      if (url.pathname === '/api/messages' && key === 'channel:813') {
        assert.equal(url.searchParams.get('around'), '501');
        assert.equal(url.searchParams.get('refill'), '1');
        return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({
          messages: [499, 500, 503, 507].map(msg_id => ({
            peer_key: key, msg_id, sender_key: key, ts: 1700000000, text: 'Sparse history ' + msg_id, out: false,
          })), peers: {}, read_inbox: 500, unread_anchor: 503,
        }) });
      }
      if (url.pathname.startsWith('/api/read') && request.method() === 'POST') {
        const read = JSON.parse(request.postData() || '{}');
        if (url.pathname === '/api/read' && retryPeers.includes(read.peer)) {
          channelReads.push(read);
          heldFinalReads.push(request);
          return;
        }
        if (read.peer === 'channel:812') {
          shapeReads.push(read);
          return request.respond({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
        }
        if (['channel:803', 'channel:804', 'channel:805', 'channel:809', 'channel:810', 'channel:811', 'channel:812', ...retryPeers].includes(read.peer)) {
          channelReads.push(read);
          return request.respond({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
        }
      }
      if (url.pathname === '/api/dialogs') dialogsSnapshots++;
      if (url.pathname === '/api/messages' && ['channel:803', 'channel:804', 'channel:805', 'channel:809', 'channel:810', 'channel:811', 'channel:812', ...retryPeers].includes(key)) {
        const compact = key === 'channel:803';
        const around = url.searchParams.get('around');
        // A jump has to ask for the window from Telegram: the anchor it aims at
        // arrived while the chat was closed and is not in the cache. Without
        // this the server answered 404 from the cache alone and every channel
        // with unread opened on the failure screen.
        refillAsked.push({ key, around, refill: url.searchParams.get('refill') });
        if (key === 'channel:804') missingRequests.push(around);
        if (key === 'channel:804' && around && missingRequests.length === 1) {
          return request.respond({ status: 404, contentType: 'application/json',
            body: '{"error":"that message is no longer in the cache"}' });
        }
        // Held open: the test answers these after moving the cursor, so the
        // jump is judged against a row that changed while it was in flight.
        if (key === 'channel:810' || key === 'channel:811' || key === 'channel:812') {
          if (around) {
            heldJump[key].push({ request, around });
            return;
          }
          return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({
            messages: [792, 793, 794, 795, 796, 797, 798, 799, 800, 801].map((id) => ({
              peer_key: key, msg_id: id, sender_key: key, ts: 1700000000, text: 'A channel post ' + id,
              media_kind: '', media_json: '', out: false,
            })), peers: {}, read_inbox: 500 }) });
        }
        // Telegram did not answer with the window. That is not the unread being
        // lost, and the page has to say so rather than showing the failure screen.
        if (key === 'channel:809') {
          if (around) {
            return request.respond({ status: 502, contentType: 'application/json',
              body: '{"code":"jump_unavailable","error":"Telegram did not answer with the unread window."}' });
          }
          return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({
            messages: [509, 510, 511, 512].map((id) => ({
              peer_key: key, msg_id: id, sender_key: key, ts: 1700000000, text: 'A channel post ' + id,
              media_kind: '', media_json: '', out: false,
            })), peers: {}, read_inbox: 500 }) });
        }
        // On retry, exercise the successful bounded response without the
        // requested anchor as well as the initial HTTP 404 path.
        return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({
          messages: (key === 'channel:805' ? Array.from({ length: 40 }, (_, i) => 501 + i) :
            retryPeers.includes(key) ? [501, 507] : [compact ? 501 : 801]).map((id) => ({
              peer_key: key, msg_id: id, sender_key: key,
              ts: 1700000000, text: key === 'channel:805' ? ['A post', 'with several', 'lines of', 'history ' + id].join('\n') : 'A channel post', media_kind: '', media_json: '', out: false,
            })),
          peers: {}, read_inbox: 500,
        }) });
      }
      return request.continue();
    });
    await channel.goto(TARGET, { waitUntil: 'networkidle2' });
    await channel.waitForSelector('#chatlist .row[data-peer="user:2"]', { visible: true });
    await channel.evaluate(() => {
      for (const [id, top, unread] of [[813, 801, 140], [803, 501, 1], [804, 801, 140], [805, 540, 40], [806, 507, 2], [807, 507, 2], [809, 512, 5], [810, 801, 100], [811, 801, 100], [812, 801, 100]]) {
        const key = 'channel:' + id;
        const peer = { key, id, kind: 'channel', title: 'Unread channel ' + id, broadcast: true };
        state.peers[key] = peer;
        state.dialogs.unshift({
          peer,
          dialog: { peer_key: key, read_inbox: 500, top_message: top, unread,
            order_ts: Math.floor(Date.now() / 1000), pinned: false, folder: id === 813 ? 1 : 0 },
        });
      }
      renderDialogs();
    });
    const channelBadge = (id) => channel.$eval('#chatlist .row[data-peer="channel:' + id + '"] .badge', (el) => el.textContent);
    await channel.click('#chatlist .row[data-peer="channel:803"]');
    await channel.waitForSelector('#messages .msg[data-id="501"]');
    assert.deepEqual(refillAsked.filter((r) => r.key === 'channel:803' && r.around === '501'),
      [{ key: 'channel:803', around: '501', refill: '1' }],
      `a channel jump asks Telegram for its window: ${JSON.stringify(refillAsked)}`);
    // A one-row channel places the newest message fully inside the viewport
    // on open. The passive scroll must never become a receipt.
    await channel.evaluate(() => document.querySelector('#messages').dispatchEvent(new Event('scroll')));
    await new Promise((r) => setTimeout(r, 250));
    assert.deepEqual(channelReads, [], 'programmatic landing in a compact channel never reports a read');
    assert.equal(await channelBadge(803), '1');

    await channel.click('#open-archive');
    await channel.waitForSelector('#chatlist .row[data-peer="channel:813"]');
    await channel.click('#chatlist .row[data-peer="channel:813"]');
    await channel.waitForSelector('#messages .msg[data-id="503"]');
    await channel.waitForFunction(() => !state.pendingHistory);
    assert.deepEqual(await channel.evaluate(() => [
      state.searchTarget, document.activeElement.dataset.id, unreadJumpView?.post,
    ]), [503, '503', 503], 'the verified sparse anchor, not the missing ID, owns the landing');
    assert.equal(await channelBadge(813), '99+');
    assert.deepEqual(channelReads, [], 'opening a sparse archive window sends no read');
    await channel.click('#archive-back');

    await channel.click('#chatlist .row[data-peer="channel:804"]');
    await channel.waitForSelector('#chat-retry', { visible: true });
    assert.deepEqual(missingRequests, ['501'], 'a 404 opens a retry instead of falling to latest');
    assert.equal(await channelBadge(804), '99+');
    await Promise.all([
      channel.waitForResponse((response) => {
        const url = new URL(response.url());
        return url.searchParams.get('peer') === 'channel:804' &&
          url.searchParams.get('around') === '501' && response.status() === 200;
      }),
      channel.click('#chat-retry'),
    ]);
    await channel.waitForSelector('#chat-retry', { visible: true });
    assert.deepEqual(missingRequests, ['501', '501'], 'a missing row in a 200 response retains the retry');
    assert.equal(await channel.$eval('#jump', (el) => el.hidden), false, 'unread context remains available');
    assert.deepEqual(channelReads, [], 'unresolved boundary cannot advance a read');

    await channel.click('#jump');
    await channel.waitForSelector('#messages .msg[data-id="801"]');
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(await channelBadge(804), '99+', 'explicit latest navigation still preserves the unread badge');
    assert.deepEqual(channelReads, [], 'latest navigation alone is not a mark-as-read action');

    // Telegram not answering is not the unread being lost. The chat opens at the
    // newest messages and says what happened. Deleting the jump_unavailable arm
    // leaves the generic "Showing cached messages" toast, and this row fails.
    await channel.evaluate(() => document.querySelector('#toasts').replaceChildren());
    await channel.click('#chatlist .row[data-peer="channel:809"]');
    await channel.waitForSelector('#messages .msg[data-id="512"]', { visible: true });
    const unanswered = await channel.$eval('#toasts .toast', (el) => el.textContent);
    assert.equal(unanswered, 'Telegram did not answer with the unread messages. Opened the newest ones instead.',
      `an unanswered fetch says what happened: ${unanswered}`);
    assert.equal(await channel.$('#chat-retry'), null, 'an unanswered fetch is not the failure screen');
    assert.equal(await channelBadge(809), '5', 'an unanswered fetch does not clear the unread count');

    // The read-floor guard, reached the way a live account reaches it: the jump
    // is held open, the account's own read cursor moves by the dialog_meta the
    // core publishes after a read elsewhere, and then the 404 arrives. The row
    // changes in place, so the jump that is judged is the one already in flight.
    const waitHeld = async (key, n = 1) => {
      for (let i = 0; i < 120 && heldJump[key].length < n; i++) await new Promise((r) => setTimeout(r, 100));
      assert.equal(heldJump[key].length, n,
        `${key} asked for its window ${n} time(s): ${JSON.stringify(heldJump[key].map((h) => h.around))}`);
    };
    const answerHeld = (key, index, status, body) => heldJump[key][index].request.respond({
      status, contentType: 'application/json', body: JSON.stringify(body),
    });

    // Control: the same held 404 with no cursor move is still the failure.
    const snapshotsBefore = dialogsSnapshots;
    await channel.click('#chatlist .row[data-peer="channel:811"]');
    await waitHeld('channel:811');
    await answerHeld('channel:811', 0, 404, { error: 'that message is no longer in the cache' });
    await channel.waitForSelector('#chat-retry', { visible: true });
    assert.equal(heldJump['channel:811'].length, 1, 'without a cursor move the jump asks once and stops');
    assert.equal(dialogsSnapshots, snapshotsBefore,
      'no dialogs snapshot arrived between the jump and its answer, which would have orphaned the row');

    // The cursor moves to 501 while the jump at 501 is still in flight: the
    // boundary is now behind the read cursor, so the chat opens instead of
    // showing the failure. Deleting the floor check in openPeer brings the
    // retry screen back and this row fails.
    await channel.click('#chatlist .row[data-peer="channel:810"]');
    await waitHeld('channel:810');
    const beforeMeta = dialogsSnapshots;
    await channel.evaluate(() => handleEvent('dialog_meta', { peer_key: 'channel:810', read_inbox: 501, unread: 100 }));
    await answerHeld('channel:810', 0, 404, { error: 'that message is no longer in the cache' });
    await waitHeld('channel:810', 2);
    assert.deepEqual(heldJump['channel:810'].map((h) => h.around), ['501', '502'],
      'the jump re-aims at the moved cursor and asks for its window');
    await answerHeld('channel:810', 1, 200, {
      messages: [502, 792, 793, 794].map((id) => ({
        peer_key: 'channel:810', msg_id: id, sender_key: 'channel:810', ts: 1700000000,
        text: 'A channel post ' + id, media_kind: '', media_json: '', out: false,
      })), peers: {}, read_inbox: 501,
    });
    await channel.waitForSelector('#messages .msg[data-id="502"]', { visible: true });
    assert.equal(await channel.$('#chat-retry'), null, 'a boundary already read opens the chat, not the failure screen');
    assert.equal(await channel.$eval('#jump', (el) => el.hidden), false, 'the unread context stays open');
    assert.equal(dialogsSnapshots, beforeMeta,
      'the cursor moved in place: a dialogs snapshot here would rebuild the row and orphan the jump');

    // The whole boundary is behind the cursor - read up to the top while the
    // jump was in flight - so the chat opens at the newest messages, the unread
    // context closes, and the read is confirmed instead of the failure screen.
    await channel.click('#chatlist .row[data-peer="channel:812"]');
    await waitHeld('channel:812');
    await channel.evaluate(() => handleEvent('dialog_meta', { peer_key: 'channel:812', read_inbox: 801, unread: 0 }));
    await answerHeld('channel:812', 0, 404, { error: 'that message is no longer in the cache' });
    await channel.waitForSelector('#messages .msg[data-id="801"]', { visible: true });
    assert.equal(await channel.$('#chat-retry'), null, 'a boundary fully behind the cursor opens the newest messages');
    assert.equal(await channel.$eval('#jump', (el) => el.hidden), true, 'and the unread context closes');
    assert.equal(heldJump['channel:812'].length, 1, 'the newest page is asked for without an anchor');
    for (let i = 0; i < 60 && shapeReads.length < 1; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(shapeReads.length, 1, `the read is confirmed once: ${JSON.stringify(shapeReads)}`);
    assert.equal(shapeReads[0].max_id, 801, `the read confirms the newest message the page received: ${JSON.stringify(shapeReads[0])}`);

    await channel.click('#chatlist .row[data-peer="channel:805"]');
    await channel.waitForSelector('#messages .msg[data-id="501"]');
    await channel.mouse.move(...await channel.$eval('#messages', (el) => {
      const rect = el.getBoundingClientRect();
      return [rect.left + 30, rect.top + 30];
    }));
    const initialTop = await channel.$eval('#messages', (el) => el.scrollTop);
    await channel.mouse.wheel({ deltaY: 900 });
    await channel.waitForFunction((top) => {
      const box = document.querySelector('#messages');
      return box.scrollTop - top > box.clientHeight;
    }, {}, initialTop);
    // A follow-up nudge in the skipped-to viewport is not a continuation.
    await channel.mouse.wheel({ deltaY: 24 });
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(await channelBadge(805), '40', 'a fast jump does not clear or decrement skipped channel messages');
    assert.deepEqual(channelReads, [], 'a fast jump and small nudge after it send no channel receipt');
    const finalReadRequest = (peer) => channel.waitForRequest((request) => {
      return new URL(request.url()).pathname === '/api/read' && request.method() === 'POST' &&
        JSON.parse(request.postData() || '{}').peer === peer;
    }, { timeout: 8000 });
    // The real gesture and leap guard are covered above. For these compact
    // rows, supply one bounded movement deterministically at the scanner.
    const finalMovement = () => channel.evaluate(() => {
      const box = document.querySelector('#messages');
      Object.defineProperty(box, 'scrollTop', { configurable: true, value: 10 });
      try {
        unreadJumpView.scrollIntent = { top: 0, until: Date.now() + 1000 };
        scanVisibleUnread();
        scanVisibleUnread();
      } finally {
        delete box.scrollTop;
      }
    });
    const retryButton = '#retry-channel-read';
    const contextOpen = () => channel.$eval('#jump', (el) => !el.hidden);
    const waitForReadStatus = (message) => channel.waitForFunction((expected) =>
      document.querySelector('#channel-read-status')?.textContent === expected, { timeout: 8000 }, message);
    const respondRead = (status) => heldFinalReads.shift().respond({
      status, contentType: 'application/json', body: status === 200 ? '{"ok":true}' : '{"error":"refused"}',
    });

    await channel.click('#chatlist .row[data-peer="channel:806"]');
    await channel.waitForSelector('#messages .msg[data-id="507"]');
    await Promise.all([finalReadRequest('channel:806'), finalMovement()]);
    await waitForReadStatus('Confirming read…');
    assert.equal(await channel.$eval(retryButton, (el) => el.getAttribute('aria-disabled')), 'true');
    await channel.click(retryButton);
    assert.equal(channelReads.length, 1, 'Retry cannot send while the first read is pending');
    assert.equal(await contextOpen(), true, 'pending final read keeps the context');
    await respondRead(502);
    await waitForReadStatus('Could not confirm the read.');
    assert.equal(await channelBadge(806), '2', 'refused read leaves the prior count');
    await channel.evaluate(() => {
      const peer_key = 'channel:806';
      handleEvent('message', { peer_key, message: { peer_key, msg_id: 508, sender_key: peer_key,
        ts: 1700000040, text: 'Later post', media_kind: '', media_json: '', out: false } });
    });
    await channel.waitForSelector('#messages .msg[data-id="508"]');
    await channel.waitForFunction(() => document.querySelector('#chatlist .row[data-peer="channel:806"] .badge')?.textContent === '3');
    await finalMovement();
    assert.deepEqual(channelReads.map((r) => r.max_id), [507], 'further scroll does not retry or increase the pending boundary');
    await Promise.all([finalReadRequest('channel:806'), channel.click(retryButton)]);
    await respondRead(200);
    await waitForReadStatus('Read not yet confirmed.');
    assert.equal(await contextOpen(), true, 'HTTP success alone does not close the context');
    assert.equal(await channelBadge(806), '3', 'a possible no-op HTTP success leaves the badge alone');
    assert.deepEqual(channelReads.map((r) => r.max_id), [507, 507], 'explicit retry uses the original viewed boundary');
    await channel.evaluate(() => {
      handleEvent('dialog_meta', { peer_key: 'channel:806', read_provisional: 507, provisional_read: true });
    });
    assert.equal(await channel.$eval(retryButton, (el) => el.hidden), false, 'provisional progress is not an acknowledgment');
    await channel.evaluate(() => {
      handleEvent('dialog_meta', { peer_key: 'channel:806', read_inbox: 507, unread: 1 });
    });
    assert.equal(await channelBadge(806), '1', 'authoritative count leaves the newer post unread');
    assert.equal(await contextOpen(), true, 'newer post retains the unread reader');
    await Promise.all([finalReadRequest('channel:806'), finalMovement()]);
    await channel.evaluate(() => {
      handleEvent('dialog_meta', { peer_key: 'channel:806', read_through: 508, read_inbox: 508, unread: 0 });
    });
    await respondRead(200);
    assert.equal(await contextOpen(), false, 'confirmed completion closes the context');
    assert.deepEqual(channelReads.map((r) => r.max_id), [507, 507, 508]);

    await channel.click('#chatlist .row[data-peer="channel:807"]');
    await channel.waitForSelector('#messages .msg[data-id="507"]');
    await Promise.all([finalReadRequest('channel:807'), finalMovement()]);
    await channel.click('#chatlist .row[data-peer="channel:803"]');
    await channel.waitForSelector('#messages .msg[data-id="501"]');
    await respondRead(502);
    await channel.waitForFunction(() => document.querySelector('#channel-read-status').textContent === '');
    assert.equal(await channel.$eval(retryButton, (el) => el.hidden), true, 'retired visit cannot show retry in the next chat');
    assert.deepEqual(channelReads.map((r) => r.peer), ['channel:806', 'channel:806', 'channel:806', 'channel:807']);
    await channel.close();

    // The fixture pins its clock, so the unread divider always sits directly
    // above the first unseen message. A person sees the other case every
    // midnight: the day boundary falls between the last read message and the
    // first unread one, and the render is unread divider, then day divider,
    // then the message. Assert that order rather than leaving it to the hour.
    const midnight = await browser.newPage();
    await midnight.evaluateOnNewDocument(fixFixtureDates, atMidnight, 601);
    await midnight.goto(TARGET, { waitUntil: 'networkidle2' });
    await midnight.waitForSelector('#chatlist .row[data-peer="user:2"]', { visible: true });
    await midnight.click('#chatlist .row[data-peer="user:2"]');
    await midnight.waitForSelector('#messages .msg', { visible: true });
    await new Promise((r) => setTimeout(r, 700));
    const across = await midnight.evaluate(() => {
      const box = document.querySelector('#messages');
      const unread = box.querySelector('.divider.unread');
      const next = unread && unread.nextElementSibling;
      const after = next && next.nextElementSibling;
      return {
        unread: Boolean(unread),
        label: unread ? unread.textContent.trim() : '',
        dayAfter: Boolean(next && next.matches('.divider:not(.unread)')),
        idAfterDay: after && after.matches('.msg[data-id]') ? Number(after.dataset.id) : null,
        idDirect: next && next.matches('.msg[data-id]') ? Number(next.dataset.id) : null,
      };
    });
    assert.ok(across.unread, 'a day boundary still draws the unread divider');
    assert.ok(across.label.length > 0, 'the unread divider keeps its label across a day boundary');
    assert.equal(across.dayAfter, true, 'the day divider follows the unread divider, not the other way round');
    assert.equal(across.idAfterDay, 601, 'the unread divider leads the first unseen message across a day boundary');
    await midnight.close();

    console.log('PASS unread-jump: bounded landing on 601, up/down paging, provisional vs authoritative badge, Back to latest, arrival counts, missing-anchor fallback, and explicit final-read retry');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
