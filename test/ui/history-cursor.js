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
      const report = window.historyFixture = {requests: [], reads: [], pending: [], onlyPlaceholders: false};
      const response = (messages, next, failed = false) => Response.json({
        messages: messages.map(msg), next_before: next, refresh_failed: failed, peers: {},
      });
      report.finish = (rows, next, failed) => report.pending.shift()(response(rows, next, failed));
      window.fetch = (url, init) => {
        const u = new URL(url, location.href);
        if (u.pathname === '/api/messages' && u.searchParams.get('peer') === 'user:1') {
          if (u.searchParams.has('cached')) return Promise.resolve(response([5, 101]));
          const before = Number(u.searchParams.get('before') || 0);
          report.requests.push(before);
          if (before === 0) return Promise.resolve(response(report.onlyPlaceholders ? [] : [101], 79));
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
    await older(76, [69, 70], 69);
    assert.deepEqual(await page.evaluate(() => state.messages.map(m => m.msg_id)), [69, 70, 101]);
    await older(69, [], 0);
    assert.deepEqual(await page.evaluate(() => ({
      requests: window.historyFixture.requests, maxRead: window.historyFixture.reads.map(r => r.max_id),
      more: !document.querySelector('#history-older').hidden,
    })), {requests: [0, 79, 76, 76, 69], maxRead: [101], more: false});
    await page.evaluate(() => {
      window.historyFixture.onlyPlaceholders = true;
      void openPeer('user:1');
    });
    await page.waitForFunction(() => state.historyBefore === 79 && state.messages.length === 0 &&
      document.querySelector('#history-older') && !document.querySelector('#history-older').hidden);
    await older(79, [66], 66);
    assert.deepEqual(await page.evaluate(() => ({
      ids: state.messages.map(m => m.msg_id), reads: window.historyFixture.reads.length,
    })), {ids: [66], reads: 1});
    console.log('PASS short and empty pages continue from their wire cursor, cache failures do not advance, older rows do not mark read, true end stops');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
