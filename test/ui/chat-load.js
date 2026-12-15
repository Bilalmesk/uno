const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.goto(process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');
    const actual = await page.evaluate(async () => {
      const pending = [];
      const marked = [];
      const fetchOriginal = window.fetch;
      window.fetch = (url, init) => {
        const target = new URL(url, location.href);
        if (target.pathname === '/api/messages') {
          return new Promise((resolve) => pending.push({ target, resolve }));
        }
        if (target.pathname === '/api/read') {
          marked.push(JSON.parse(init.body));
          return Promise.resolve(Response.json({}));
        }
        return fetchOriginal(url, init);
      };
      const msg = (peer_key, msg_id) => ({ peer_key, msg_id, out: true, text: 'Synthetic message', ts: 1700000000 });
      const answer = (i, ids, boundary) => {
        const { target, resolve } = pending[i];
        resolve(Response.json({
          messages: ids.map((id) => msg(target.searchParams.get('peer'), id)),
          read_outbox: boundary,
        }));
      };

      // A → B → A means comparing just peer keys cannot identify stale loads.
      const oldA = openPeer('user:1');
      const oldB = openPeer('user:2');
      const currentA = openPeer('user:1');
      handleEvent('read', { peer_key: 'user:1', max_id: 410 });
      answer(2, [406, 411], 404);
      await currentA;
      const ticks = [...document.querySelectorAll('#messages .tick')].map((el) => el.classList.contains('read'));
      answer(1, [222], 222);
      await oldB;
      answer(0, [404], 404);
      await oldA;
      const ids = state.messages.map((m) => m.msg_id);
      const b = openPeer('user:2');
      answer(3, [406], 200);
      await b;
      const otherTick = document.querySelector('#messages .tick').classList.contains('read');

      state.hasMore = true;
      const oldPage = loadOlder();
      const newA = openPeer('user:1');
      answer(5, [406, 411], 404);
      await newA;
      answer(4, [111], 111);
      await oldPage;
      const afterOlder = state.messages.map((m) => m.msg_id);

      const beforeReset = openPeer('user:1');
      handleEvent('reset', {});
      answer(6, [411], 411);
      await beforeReset;
      return { ticks, ids, otherTick, afterOlder, marked, afterReset: state.messages.length };
    });
    assert.deepEqual(actual, {
      ticks: [true, false],
      ids: [406, 411],
      otherTick: false,
      afterOlder: [406, 411],
      marked: [
        { peer: 'user:1', max_id: 411 },
        { peer: 'user:2', max_id: 406 },
        { peer: 'user:1', max_id: 411 },
      ],
      afterReset: 0,
    });
    console.log('Chat history ignores stale loads and retains newer read receipts.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
