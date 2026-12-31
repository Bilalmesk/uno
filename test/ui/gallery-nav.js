// A photo opens with its chat's other pictures beside it: previous and next
// buttons, a counter, and the arrow keys, with the ends stopping rather than
// wrapping and a one-time, removed or no-forwards item left out of the run.
//
//   node test/ui/gallery-nav.js
//
// Self-contained like viewer-zoom.js: it serves web/static itself and answers
// the media routes with a real image, so each step goes through the viewer's own
// load path instead of being handed an <img> by the test.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);

const zlib = require('zlib');
function makePng(w, h, rgb) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y += 1) {
    const row = y * (w * 3 + 1);
    for (let x = 0; x < w; x += 1) {
      raw[row + 1 + x * 3] = rgb[0];
      raw[row + 2 + x * 3] = rgb[1];
      raw[row + 3 + x * 3] = rgb[2];
    }
  }
  const table = [];
  for (let n = 0; n < 256; n += 1) { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    let crc = 0xffffffff;
    for (const b of body) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
    const crcBuf = Buffer.alloc(4); crcBuf.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([len, body, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}
// Each picture gets its own colour, so the image the viewer is showing can be
// told apart by its bytes rather than by a caption the test wrote itself.
const PNG_A = makePng(320, 240, [200, 60, 60]);
const PNG_B = makePng(320, 240, [60, 160, 90]);
const PNG_C = makePng(240, 240, [70, 90, 200]);

const peer = { key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Karim El Yaagoubi',
  username: '', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false,
  updated_at: NOW, status: 'online', status_at: NOW };
const lonePeer = { ...peer, key: 'user:2', id: 2, title: 'Sara', status: 'last seen recently' };

const photo = (id, extra = {}) => ({
  peer_key: 'user:1', msg_id: id, sender_key: 'user:1', ts: NOW - 300 + id,
  text: extra.text || '', media_kind: extra.kind || 'photo',
  media_json: JSON.stringify({ kind: extra.kind || 'photo', photo_id: id, thumb_type: 'm', ...extra.json }),
  entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  ttl: extra.ttl ? 60 : 0, noforwards: extra.noforwards ? 'protected' : 'unknown', deleted: !!extra.deleted,
});
const textMessage = (id, text) => ({
  peer_key: 'user:1', msg_id: id, sender_key: 'user:1', ts: NOW - 300 + id, text,
  media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
});

// The run this chat should offer: 900 (photo), 902 (photo), 905 (sticker).
// Left out on purpose: 901 text, 903 a one-time photo, 904 a no-forwards photo,
// 906 a video sticker whose payload is not a still image.
const A = photo(900, { text: 'first' });
A.photo_revision = 'rev-900';
const MESSAGES = [
  A,
  textMessage(901, 'between them'),
  photo(902, { text: 'second' }),
  photo(903, { text: 'one-time', ttl: true }),
  photo(904, { text: 'no forwards', noforwards: true }),
  photo(905, { text: 'a sticker', kind: 'sticker' }),
  photo(906, { text: 'video sticker', kind: 'sticker', json: { mime: 'video/webm' } }),
];
const STALE = { ...photo(907, { text: 'replaced', json: { photo_id: 9070 } }), photo_revision: 'stale-rev' };

const LONE = { ...photo(950, { text: 'only one' }), peer_key: 'user:2', sender_key: 'user:2' };
// The stale photo lives in its own chat so it cannot change the run counts above.
STALE.peer_key = 'user:3';
STALE.sender_key = 'user:3';
const stalePeer = { ...peer, key: 'user:3', id: 3, title: 'Youssef' };

const DIALOGS = [
  { peer, dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 906, read_outbox: 906,
    read_inbox: 906, folder: 0, order_ts: MESSAGES[0].ts }, last: MESSAGES[0] },
  { peer: lonePeer, dialog: { peer_key: 'user:2', pinned: false, unread: 0, top_message: 950, read_outbox: 950,
    read_inbox: 950, folder: 0, order_ts: LONE.ts }, last: LONE },
  { peer: stalePeer, dialog: { peer_key: 'user:3', pinned: false, unread: 0, top_message: 907, read_outbox: 907,
    read_inbox: 907, folder: 0, order_ts: STALE.ts }, last: STALE },
];

const requests = [];

function serve() {
  const json = (res, obj) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(obj));
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (p === '/api/state') {
      return json(res, { state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop',
        self: { id: 5012345678, first_name: 'Bilal', last_name: 'Meskine', username: 'bilalmesk', phone: '', photo_id: 0 } });
    }
    if (p === '/api/dialogs') return json(res, { dialogs: DIALOGS, chat_folders: { filters: [] } });
    if (p === '/api/messages') {
      const which = url.searchParams.get('peer');
      const rows = which === 'user:2' ? [LONE] : which === 'user:3' ? [STALE] : MESSAGES;
      const peers = which === 'user:2' ? { 'user:2': lonePeer }
        : which === 'user:3' ? { 'user:3': stalePeer } : { 'user:1': peer };
      return json(res, { messages: rows, peers, read_outbox: 999, read_inbox: 999 });
    }
    if (p === '/api/media-b64') {
      const id = Number(url.searchParams.get('id'));
      requests.push(`${id}:${url.searchParams.get('rev') || ''}`);
      // A revision the message no longer holds answers the way a replaced photo
      // does: the old bytes are refused, and the page has to ask again.
      if (url.searchParams.get('rev') === 'stale-rev') {
        res.writeHead(404, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: 'This photo changed.' }));
      }
      // A replaced picture is served as different bytes, which is how the row
      // below can tell the new photo from the old one on screen.
      const png = id === 902 || url.searchParams.get('rev') === 'rev-9100' ? PNG_B
        : id === 905 || id === 950 ? PNG_C : PNG_A;
      return json(res, { data: png.toString('base64'), mime: 'image/png' });
    }
    if (p === '/api/media') {
      const png = PNG_A;
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(png.length) });
      return res.end(png);
    }
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'x' });
    if (p === '/api/events') { res.writeHead(200, { 'content-type': 'text/event-stream' }); return; }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript'
      : file.endsWith('.html') ? 'text/html' : 'application/octet-stream';
    res.writeHead(200, { 'content-type': type });
    fs.createReadStream(file).pipe(res);
  });
  return { server };
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
    defaultViewport: { width: 1200, height: 900 },
  });
  const app = serve();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#messages .msg[data-id="900"]');
    await sleep(700);

    const openMessage = async (id) => {
      await page.evaluate((wanted) => openViewer(state.messages.find((m) => m.msg_id === wanted)), id);
      await page.waitForFunction(() => document.querySelector('#viewer').open && document.querySelector('#viewer-img').hidden === false);
      await sleep(250);
    };
    // Which picture is on screen is read from the bytes: the data URL is decoded
    // and matched against the PNG this fixture serves for each id, so the caption
    // or the counter cannot stand in for the image itself.
    const colours = { a: PNG_A.toString('base64'), b: PNG_B.toString('base64'), c: PNG_C.toString('base64') };
    const nav = () => page.evaluate((palette) => {
      const prev = document.querySelector('#viewer-prev');
      const next = document.querySelector('#viewer-next');
      const count = document.querySelector('#viewer-count');
      const img = document.querySelector('#viewer-img');
      const data = (img.getAttribute('src') || '').replace(/^data:[^,]*,/, '');
      const showing = data === palette.a ? 900 : data === palette.b ? 902 : data === palette.c ? 'c' : null;
      return {
        open: document.querySelector('#viewer').open,
        showing,
        prevHidden: prev.hidden, nextHidden: next.hidden, countHidden: count.hidden,
        prevDisabled: prev.disabled, nextDisabled: next.disabled,
        count: count.textContent.trim(),
        prevLabel: prev.getAttribute('aria-label'), nextLabel: next.getAttribute('aria-label'),
        src: (img.getAttribute('src') || '').slice(-40),
        name: document.querySelector('#viewer-name').textContent,
        zoomBadgeHidden: document.querySelector('#viewer-zoom').hidden,
      };
    }, colours);

    await openMessage(900);
    const first = await nav();
    check('a photo with neighbours shows the run controls',
      first.prevHidden === false && first.nextHidden === false && first.countHidden === false, JSON.stringify(first));
    check('the counter names the position in the chat, not a list the page made up',
      first.count === 'Photo 1 of 3', JSON.stringify(first.count));
    check('the run starts at the first picture, so previous is there but disabled',
      first.prevDisabled === true && first.nextDisabled === false, JSON.stringify(first));
    check('the run leaves out text, one-time, no-forwards and video-sticker rows',
      first.count === 'Photo 1 of 3', JSON.stringify(first.count));

    // One step forward, by keyboard.
    const srcA = first.src;
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('#viewer-count').textContent.trim() === 'Photo 2 of 3');
    await sleep(300);
    const second = await nav();
    check('the right arrow steps to the next picture in the chat',
      second.showing === 902 && second.name === 'second', JSON.stringify(second));
    check('the picture itself changed, not only the caption',
      second.src !== srcA && second.src.length > 0, JSON.stringify({ before: srcA, after: second.src }));
    check('the counter follows the step', second.count === 'Photo 2 of 3', JSON.stringify(second.count));
    check('both directions are available in the middle of the run',
      second.prevDisabled === false && second.nextDisabled === false, JSON.stringify(second));

    // A step resets the zoom, so the next picture opens fitted.
    await page.click('#viewer-rotate');
    await page.evaluate(() => { stepViewerZoom(1); });
    await sleep(150);
    const zoomed = await nav();
    // A real click, not a dispatched one: the viewer ignores events the browser
    // did not produce, which is what stops a page script from driving it.
    await page.click('#viewer-next');
    await page.waitForFunction(() => document.querySelector('#viewer-count').textContent.trim() === 'Sticker 3 of 3');
    await sleep(300);
    const third = await nav();
    check('the button steps too, and a step opens the next picture fitted',
      !(await page.$eval('#viewer-img', img => img.style.transform)) &&
      third.showing === 'c' && third.zoomBadgeHidden === true && zoomed.zoomBadgeHidden === false,
      JSON.stringify({ zoomed, third }));

    // The last picture: next is disabled and a further step does nothing.
    check('the end of the run disables next rather than wrapping',
      third.nextDisabled === true && third.prevDisabled === false, JSON.stringify(third));
    await page.keyboard.press('ArrowRight');
    await sleep(300);
    const atEnd = await nav();
    check('a further step at the end leaves the viewer where it is',
      atEnd.showing === 'c' && atEnd.count === 'Sticker 3 of 3', JSON.stringify(atEnd));

    // Backwards to the start, then stop.
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await sleep(400);
    const back = await nav();
    check('stepping back reaches the first picture and stops there',
      back.showing === 900 && back.prevDisabled === true && back.count === 'Photo 1 of 3', JSON.stringify(back));

    // A chat with one picture gets no run at all.
    await page.evaluate(() => closeViewer(false));
    await sleep(200);
    await page.evaluate(() => openPeer('user:2'));
    await page.waitForSelector('#messages .msg[data-id="950"]');
    await sleep(600);
    await openMessage(950);
    const lone = await nav();
    check('one picture in the chat means no run and no counter',
      lone.prevHidden === true && lone.nextHidden === true && lone.countHidden === true && lone.count === '',
      JSON.stringify(lone));

    // The page names the picture it is showing, and a revision the message no
    // longer holds must fail without accepting unversioned bytes for that target.
    // The page's own memory of the last response is emptied, so the picture is
    // fetched again and the request it makes can be read.
    await page.evaluate(() => closeViewer(false));
    await sleep(200);
    await page.evaluate(() => { mediaCache.clear(); openPeer('user:1'); });
    await page.waitForSelector('#messages .msg[data-id="900"]');
    await sleep(600);
    requests.length = 0;
    await openMessage(900);
    check('the page names the revision of the picture it is showing',
      requests.includes('900:rev-900'), JSON.stringify(requests));

    await page.evaluate(() => closeViewer(false));
    await sleep(200);
    await page.evaluate(() => openPeer('user:3'));
    await page.waitForSelector('#messages .msg[data-id="907"]');
    await sleep(600);
    requests.length = 0;
    await page.evaluate(() => openViewer(state.messages.find(m => m.msg_id === 907)));
    await page.waitForFunction(() => document.querySelector('#viewer').dataset.state === 'failed');
    const stale = await nav();
    const staleAsks = requests.filter((r) => r.startsWith('907:'));
    check('a stale stamped revision never falls back to unversioned bytes',
      staleAsks.length > 0 && staleAsks.every(value => value === '907:stale-rev') &&
      stale.showing === null && stale.zoomBadgeHidden === true && stale.name === 'replaced',
      JSON.stringify({ staleAsks, stale }));

    // In a right-to-left page the buttons swap sides, and the keys follow them:
    // the left arrow steps forward.
    await page.evaluate(() => closeViewer(false));
    await sleep(200);
    await page.evaluate(() => { document.documentElement.dir = 'rtl'; openPeer('user:1'); });
    await page.waitForSelector('#messages .msg[data-id="900"]');
    await sleep(600);
    await openMessage(900);
    await page.keyboard.press('ArrowLeft');
    await sleep(400);
    const rtlForward = await nav();
    await page.keyboard.press('ArrowRight');
    await sleep(400);
    const rtlBack = await nav();
    await page.evaluate(() => { document.documentElement.dir = 'ltr'; });
    check('in a right-to-left page the left arrow steps forward, as the swapped buttons do',
      rtlForward.count === 'Photo 2 of 3' && rtlBack.count === 'Photo 1 of 3',
      JSON.stringify({ forward: rtlForward.count, back: rtlBack.count }));

    // The counter and the button names are part of the interface, so they are
    // translated with the rest of it rather than left in English.
    const arabic = await page.evaluate(() => {
      LANG = 'ar';
      applyLocale();
      updateViewerNav();
      return {
        rotate: document.querySelector('#viewer-rotate').getAttribute('aria-label'),
        counter: document.querySelector('#viewer-count').textContent.trim(),
        prev: document.querySelector('#viewer-prev').getAttribute('aria-label'),
        next: document.querySelector('#viewer-next').getAttribute('aria-label'),
      };
    });
    await page.evaluate(() => { LANG = 'en'; applyLocale(); updateViewerNav(); });
    check('the counter and the button names are translated with the rest of the interface',
      arabic.rotate === 'تدوير لليسار' && arabic.counter === 'الصورة 1 من 3' && arabic.prev === 'الصورة السابقة' && arabic.next === 'الصورة التالية',
      JSON.stringify(arabic));

    // A photo replaced under the open viewer is shown as the new picture, with
    // the bytes that go with it: the revision is what notices the replacement.
    await page.evaluate(() => closeViewer(false));
    await sleep(200);
    await page.evaluate(() => openPeer('user:1'));
    await page.waitForSelector('#messages .msg[data-id="900"]');
    await sleep(600);
    await page.evaluate(() => mediaCache.clear());
    requests.length = 0;
    await openMessage(900);
    const beforeReplace = await nav();
    // The old picture is being looked at closer when it is replaced.
    await page.evaluate(() => { stepViewerZoom(1); });
    await sleep(150);
    const zoomedBeforeReplace = await nav();
    await page.evaluate(() => {
      const row = state.messages.find((m) => m.msg_id === 900);
      // A revision-only replacement must be recognized even if metadata is unchanged.
      row.photo_revision = 'rev-9100';
      row.text = 'first, replaced';
      renderMessages();
    });
    await sleep(700);
    const afterReplace = await nav();
    check('a photo replaced under the open viewer shows the new picture, not the old bytes',
      zoomedBeforeReplace.zoomBadgeHidden === false && afterReplace.zoomBadgeHidden === true &&
      afterReplace.name === 'first, replaced' && afterReplace.src !== beforeReplace.src &&
      requests.includes('900:rev-9100'),
      JSON.stringify({ before: beforeReplace.src, after: afterReplace.src, requests, name: afterReplace.name,
        zoomedBefore: zoomedBeforeReplace.zoomBadgeHidden, zoomedAfter: afterReplace.zoomBadgeHidden }));

    check('no page errors', errors.length === 0, JSON.stringify(errors));
  } catch (err) {
    // A harness that dies mid-run must still say which rows it had proved and
    // which one it was on, or the next person cannot tell the two apart.
    check('the run reached its end', false, String(err && err.message ? err.message : err));
  } finally {
    await browser.close();
    app.server.close();
  }
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ' :: ' + r.detail : ''}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
