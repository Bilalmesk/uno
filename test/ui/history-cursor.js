const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage']});
  try {
    const page = await browser.newPage();
    await page.goto(process.argv[2], {waitUntil: 'networkidle2'});
    await page.evaluate(() => {
      const original = window.fetch;
      const msg = id => ({msg_id: id, peer_key: 'user:1', sender_key: 'user:1',
        ts: 1765858000 + id, text: 'Synthetic ordinary message ' + id});
      const report = window.historyFixture = {requests: [], reads: [], pending: []};
      const response = (messages, next, failed = false) => Response.json({
        messages: messages.map(msg), next_before: next, refresh_failed: failed, peers: {},
      });
      report.live = id => handleEvent('message', {peer_key: 'user:1', message: msg(id)});
      report.finish = (rows, next, failed) => report.pending.shift()(response(rows, next, failed));
      window.fetch = (url, init) => {
        const u = new URL(url, location.href);
        if (u.pathname === '/api/messages' && u.searchParams.get('peer') === 'user:1') {
          if (u.searchParams.has('cached')) return Promise.resolve(response([5, 101]));
          const before = Number(u.searchParams.get('before') || 0);
          report.requests.push(before);
          if (before === 0) return Promise.resolve(response(report.first ?? [101], 79));
          return new Promise(resolve => report.pending.push(resolve));
        }
        if (u.pathname === '/api/read') {
          report.reads.push(JSON.parse(init.body));
          return Promise.resolve(Response.json({ok: true}));
        }
        return original(url, init);
      };
    });
    await page.click('#chatlist .row[data-peer="user:1"]');
    await page.waitForFunction(() => window.historyFixture.reads.length === 1);
    assert.deepEqual(await page.evaluate(() => state.messages.map(m => m.msg_id)), [101]);
    assert.equal(await page.evaluate(() => state.hasMore), true, 'short visible page was mistaken for end of history');
    const older = async (before, rows, next, failed) => {
      await page.click('#history-older');
      await page.waitForFunction(() => window.historyFixture.pending.length === 1);
      assert.equal(await page.evaluate(() => window.historyFixture.requests.at(-1)), before);
      await page.evaluate((...args) => window.historyFixture.finish(...args), rows, next, failed);
      await page.waitForFunction(() => !state.loadingOlder);
    };
    await older(79, [], 76);
    await older(76, [5], undefined, true);
    assert.deepEqual(await page.evaluate(() => state.messages.map(m => m.msg_id)), [101]);
    await older(76, [5], 76); // A repeated boundary is also retryable.
    assert.deepEqual(await page.evaluate(() => state.messages.map(m => m.msg_id)), [101]);
    await older(76, [69, 70], 69);
    assert.deepEqual(await page.evaluate(() => state.messages.map(m => m.msg_id)), [69, 70, 101]);
    await older(69, [], 0);
    assert.deepEqual(await page.evaluate(() => ({
      requests: window.historyFixture.requests, maxRead: window.historyFixture.reads.map(r => r.max_id),
      more: !document.querySelector('#history-older').hidden,
    })), {requests: [0, 79, 76, 76, 76, 69], maxRead: [101], more: false});
    await page.evaluate(() => {
      window.historyFixture.first = [];
      void openPeer('user:1');
    });
    await page.waitForFunction(() => state.historyBefore === 79 && state.messages.length === 0 &&
      document.querySelector('#history-older') && !document.querySelector('#history-older').hidden);
    await older(79, [66], 66);
    assert.deepEqual(await page.evaluate(() => ({
      ids: state.messages.map(m => m.msg_id), reads: window.historyFixture.reads.length,
    })), {ids: [66], reads: 1});
    const visibleIDs = () => page.$$eval('#messages .msg', rows => rows.map(row => Number(row.dataset.id)));
    assert.deepEqual(await visibleIDs(), [66], 'recovered history must render, not just enter memory');
    await page.evaluate(() => window.historyFixture.live(102));
    assert.deepEqual(await visibleIDs(), [66, 102], 'a live update must append immediately after the first recovered bubble');
    assert.equal(await page.$$eval('#messages .divider:not(.unread)', days => days.length), 1,
      'the first recovered bubble must seed the live row’s day and grouping context');
    await older(66, [], 0);
    await page.evaluate(() => {
      const box = document.querySelector('#messages');
      box.scrollTop = box.scrollHeight;
      box.dispatchEvent(new Event('scroll'));
    });
    assert.deepEqual(await visibleIDs(), [66, 102], 'scrolling to the bottom must not redraw duplicate recovered bubbles');
    assert.equal(await page.evaluate(() => state.memTo), 2, 'the DOM window must track both rows');
    // Exercise the real scroll anchor with a tall page, not just an array of ids.
    await page.evaluate(async () => {
      window.historyFixture.first = Array.from({length: 50}, (_, i) => 201 + i);
      await openPeer('user:1', 0, null, {latest: true});
    });
    const anchor = await page.evaluate(() => {
      const box = document.querySelector('#messages');
      box.scrollTop = 180;
      const top = box.getBoundingClientRect().top;
      const row = [...box.querySelectorAll('.msg')].find(el => el.getBoundingClientRect().top >= top);
      const position = {id: row.dataset.id, y: row.getBoundingClientRect().top, reads: window.historyFixture.reads.length};
      void loadOlder();
      return position;
    });
    await page.waitForFunction(() => window.historyFixture.pending.length === 1);
    await page.evaluate(() => window.historyFixture.finish(Array.from({length: 30}, (_, i) => 40 + i), 40));
    await page.waitForFunction(() => !state.loadingOlder);
    const y = await page.$eval(`#messages .msg[data-id="${anchor.id}"]`, el => el.getBoundingClientRect().top);
    assert.ok(Math.abs(y - anchor.y) <= 1, `prepend moved row ${anchor.id} from ${anchor.y} to ${y}`);
    assert.equal(await page.evaluate(() => state.memTo), 80);
    await page.evaluate(() => { void loadOlder(); });
    await page.waitForFunction(() => window.historyFixture.pending.length === 1);
    await page.evaluate(() => {
      accountView.changing = true;
      window.historyFixture.finish([23], 23);
    });
    await page.waitForFunction(() => !state.loadingOlder);
    assert.deepEqual(await page.evaluate(() => ({
      cursor: state.historyBefore, leaked: state.messages.some(m => m.msg_id === 23), reads: window.historyFixture.reads.length,
    })), {cursor: 40, leaked: false, reads: anchor.reads});
    await page.evaluate(() => {
      accountView.changing = false;
      void loadOlder();
    });
    await page.waitForFunction(() => window.historyFixture.pending.length === 1);
    await page.evaluate(() => window.historyFixture.finish([32, 33], 0));
    await page.waitForFunction(() => !state.loadingOlder);
    const last = await page.$eval(`#messages .msg[data-id="${anchor.id}"]`, el => ({
      y: el.getBoundingClientRect().top, hidden: document.querySelector('#history-older').hidden,
      first: state.messages[0].msg_id, reads: window.historyFixture.reads.length,
    }));
    assert.equal(last.first, 32);
    assert.equal(last.hidden, true);
    assert.equal(last.reads, anchor.reads);
    assert.ok(Math.abs(last.y - y) <= 1, `last page moved row ${anchor.id} from ${y} to ${last.y}`);
    console.log('PASS short and empty pages advance with no older-page reads; recovered and live bubbles stay unique after bottom scroll');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
