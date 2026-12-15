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
          if (target.searchParams.has('cached')) return Promise.resolve(Response.json({ messages: [] }));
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
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');
    const preview = await page.evaluate(async () => {
      const held = new Map();
      const marked = [];
      const original = window.fetch;
      const message = (peer_key, msg_id, text) => ({ peer_key, msg_id, sender_key: peer_key, text, ts: 1700000000 });
      const data = (...messages) => ({ messages });
      const respond = (peer, cached, body, status = 200) => {
        held.get(peer + ':' + cached).shift()(Response.json(body, { status }));
      };
      window.fetch = (url, init) => {
        const target = new URL(url, location.href);
        if (target.pathname === '/api/messages') {
          const key = target.searchParams.get('peer') + ':' + target.searchParams.has('cached');
          return new Promise((resolve) => {
            if (!held.has(key)) held.set(key, []);
            held.get(key).push(resolve);
          });
        }
        if (target.pathname === '/api/read') {
          marked.push(JSON.parse(init.body));
          return Promise.resolve(Response.json({}));
        }
        return original(url, init);
      };
      const waitForBubble = async (id) => {
        const until = Date.now() + 1000;
        while (!document.querySelector(`#messages .msg[data-id="${id}"]`) && Date.now() < until) {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      };
      const previewA = openPeer('user:1');
      const a = message('user:1', 301, 'A from cache');
      respond('user:1', true, data(a));
      await waitForBubble(a.msg_id);
      const beforeNetwork = document.querySelector('#messages .msg')?.textContent.includes('A from cache');
      const readBeforeNetwork = marked.length;
      const bubbleA = document.querySelector('#messages .msg');
      respond('user:1', false, data(a));
      await previewA;
      const unchangedBubble = bubbleA === document.querySelector('#messages .msg');

      const slowB = openPeer('user:2');
      const expiredA = openPeer('user:1');
      const b = message('user:2', 302, 'B from cache');
      respond('user:2', true, data(b));
      respond('user:1', true, data(a));
      await waitForBubble(a.msg_id);
      const wrongChat = document.querySelector('#messages').textContent.includes('B from cache');
      respond('user:2', false, data(b));
      await slowB;
      respond('user:1', false, { error: 'Synthetic offline' }, 502);
      await expiredA;
      return {
        beforeNetwork, readBeforeNetwork, unchangedBubble, wrongChat,
        afterFailure: document.querySelector('#messages .msg')?.textContent.includes('A from cache'),
        retryHint: [...document.querySelectorAll('.toast')].some((node) => node.textContent.includes('Reload history')),
        marked,
      };
    });
    assert.deepEqual(preview, {
      beforeNetwork: true,
      readBeforeNetwork: 0,
      unchangedBubble: true,
      wrongChat: false,
      afterFailure: true,
      retryHint: true,
      marked: [{ peer: 'user:1', max_id: 301 }],
    });
    console.log('Chat history previews local messages, skips identical redraws, and ignores stale loads without marking previews read.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
