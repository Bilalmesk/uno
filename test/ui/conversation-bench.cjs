// Manual benchmark. Start test/ui/stub.py in app mode and pass its URL.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--disable-gpu', '--no-sandbox'],
    defaultViewport: {width: 1200, height: 800},
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(process.argv[2], {waitUntil: 'networkidle2'});
    await page.waitForSelector('#chatlist .row');
    const sample = await page.evaluate(async () => {
      const peer = 'user:1';
      const kinds = ['photo', 'photo', 'video', 'voice', 'round', 'file', 'sticker', 'webpage', 'gif'];
      const history = Array.from({length: 100008}, (_, i) => {
        const kind = kinds[i % 24] || '';
        return {peer_key: peer, sender_key: peer, msg_id: i + 1, ts: 1700000000 + 60 * i,
          out: i % 4 === 0, text: kind ? '' : (i % 2 ? 'لقاء الفريق يوم الجمعة 10 AM' : 'Photo notes ' + i),
          media_kind: kind, media_json: kind ? JSON.stringify({w: 320, h: 200, duration: 12,
            name: 'notes.txt', size: 3200, grouped_id: i % 24 < 2 ? 1 + Math.floor(i / 24) : 0}) : ''};
      });
      const row = state.dialogs.find(d => d.peer.key === peer);
      Object.assign(row.dialog, {top_message: history.length, read_inbox: history.length, unread: 0, unread_mark: false});
      const original = window.fetch;
      const wait = ms => new Promise(r => setTimeout(r, ms));
      const frame = () => new Promise(requestAnimationFrame);
      window.fetch = async (input, init) => {
        const u = new URL(input, location.href);
        if (u.pathname === '/api/read') return Response.json({});
        if (u.pathname !== '/api/messages') return original(input, init);
        const before = +u.searchParams.get('before');
        const end = before ? before - 1 : history.length;
        const messages = history.slice(Math.max(0, end - 50), end);
        if (!u.searchParams.has('cached')) await wait(before ? 45 : 350);
        return Response.json({messages, next_before: messages[0]?.msg_id || 0, read_inbox: history.length});
      };
      const box = document.querySelector('#messages');
      const open = [];
      for (let i = 0; i < 5; i++) {
        await frame();
        const start = performance.now();
        const live = openPeer(peer, 0, null, {latest: true});
        while (!box.querySelector('.msg') && performance.now() - start < 3000) await frame();
        await frame();
        open.push(performance.now() - start);
        await live;
      }
      const frames = [];
      let last = await frame();
      for (let i = 0; i < 240; i++) {
        box.scrollTop += i < 180 ? -140 : 110;
        const now = await frame();
        frames.push(now - last);
        last = now;
      }
      const percentile = (v, q) => +v.sort((a,b) => a-b)[Math.ceil(q * v.length) - 1].toFixed(2);
      return {total: history.length, openMs: open.map(Math.round), openMedian: percentile(open, .5),
        frameMedian: percentile(frames,.5), frameP95: percentile(frames,.95), frameMax: percentile(frames,1),
        over16: frames.filter(x => x > 16).length, loaded: state.messages.length,
        mounted: box.querySelectorAll('.msg').length, unique: new Set(state.messages.map(m => m.msg_id)).size};
    });
    const metrics = await page.metrics();
    console.log(JSON.stringify({...sample, heapMiB: +(metrics.JSHeapUsedSize / 1048576).toFixed(2)}));
    assert.equal(sample.loaded, sample.unique);
    assert.ok(sample.loaded > 50 && sample.mounted <= 250);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
})();
