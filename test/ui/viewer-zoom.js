// A photo in the viewer can be looked at closer: double-click zooms, the wheel and
// the + and - keys step, a zoomed photo drags, and closing puts it back to fitted.
// PARITY called this "no zoom control".
//
//   node test/ui/viewer-zoom.js
//
// Self-contained like chat-hover-preview.js: it serves web/static itself and
// answers the media route with a real image, so the viewer goes through its own
// load path rather than being handed an <img> by the test.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);

// A real 1x1 PNG: the app decodes what it fetches, so the bytes have to be a
// valid image or the viewer reports the photo unavailable.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB1sAAAAASUVORK5CYII=',
  'base64');

const peer = { key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Karim El Yaagoubi',
  username: '', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false,
  updated_at: NOW, status: 'online', status_at: NOW };

const MESSAGE = {
  peer_key: 'user:1', msg_id: 900, sender_key: 'user:1', ts: NOW - 30,
  text: 'a photo', media_kind: 'photo', media_json: '{"kind":"photo","photo_id":900}',
  entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
};

const DIALOGS = [{
  peer,
  dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 900, read_outbox: 900,
    read_inbox: 900, folder: 0, order_ts: MESSAGE.ts },
  last: MESSAGE,
}];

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
    if (p === '/api/messages') return json(res, { messages: [MESSAGE], peers: { 'user:1': peer }, read_outbox: 999, read_inbox: 999 });
    if (p === '/api/media-b64') return json(res, { data: PNG.toString('base64'), mime: 'image/png' });
    // The inline preview asks for the binary route first; both are answered so the
    // viewer's own load path is what the test exercises.
    if (p === '/api/media') {
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(PNG.length) });
      return res.end(PNG);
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

    const openViewer = async () => {
      // The app's own open path, called directly: the inline preview's opener sits
      // under the preview image, and the preview's own load is covered by
      // photo-viewer-recovery.js. What is under test here is the zoom.
      await page.evaluate(() => openViewer(state.messages[0]));
      await page.waitForFunction(() => document.querySelector('#viewer').open && document.querySelector('#viewer-img').hidden === false);
      await sleep(200);
    };
    const zoom = () => page.evaluate(() => {
      const img = document.querySelector('#viewer-img');
      const badge = document.querySelector('#viewer-zoom');
      const m = /scale\(([\d.]+)\)/.exec(img.style.transform || '');
      return {
        scale: m ? Number(m[1]) : 1,
        transform: img.style.transform || '',
        badgeHidden: badge.hidden,
        badge: badge.textContent.trim(),
        zoomedClass: img.classList.contains('zoomed'),
      };
    });

    await openViewer();
    const atOpen = await zoom();
    check('a photo opens fitted, with no zoom badge', atOpen.scale === 1 && atOpen.badgeHidden === true, JSON.stringify(atOpen));

    // Double-click zooms, and again fits it back.
    const stage = await page.$('#viewer-stage');
    const box = await stage.boundingBox();
    // A dispatched double-click, because Chrome's own click synthesis in a headless
    // run is not what decides this handler - the event is.
    await page.evaluate(() => {
      const el = document.querySelector('#viewer-stage');
      el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    });
    await sleep(250);
    const doubled = await zoom();
    check('double-click zooms the photo', doubled.scale === 2 && doubled.badgeHidden === false && doubled.badge === '200%', JSON.stringify(doubled));
    await page.evaluate(() => {
      const el = document.querySelector('#viewer-stage');
      el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    });
    await sleep(250);
    const fitted = await zoom();
    check('double-click again fits it back', fitted.scale === 1 && fitted.badgeHidden === true, JSON.stringify(fitted));

    // The wheel steps the zoom, and the keys do the same.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel({ deltaY: -120 });
    await sleep(200);
    const wheeled = await zoom();
    check('the wheel zooms in', wheeled.scale > 1, JSON.stringify(wheeled));
    await page.keyboard.press('Equal');
    await sleep(200);
    const keyed = await zoom();
    check('the + key steps further in', keyed.scale > wheeled.scale, JSON.stringify({ wheeled: wheeled.scale, keyed: keyed.scale }));
    await page.keyboard.press('0');
    await sleep(200);
    const reset = await zoom();
    check('0 fits the photo back', reset.scale === 1, JSON.stringify(reset));

    // A zoomed photo can be dragged. The zoom is set again here so the drag is not
    // measured against a state a previous click may have toggled.
    await page.keyboard.press('Equal');
    await page.keyboard.press('Equal');
    await sleep(250);
    const beforeDrag = await zoom();
    // Pointer events rather than a synthetic mouse drag: a headless mouse drag on
    // an image can be read as a click pair, and what is under test is the pan.
    const pan = await page.evaluate(() => {
      const stage = document.querySelector('#viewer-stage');
      const img = document.querySelector('#viewer-img');
      const fire = (name, x, y) => stage.dispatchEvent(new PointerEvent(name, {
        bubbles: true, cancelable: true, pointerType: 'mouse', button: 0, buttons: 1,
        clientX: x, clientY: y, pointerId: 3, isPrimary: true,
      }));
      fire('pointerdown', 300, 300);
      fire('pointermove', 420, 360);
      fire('pointerup', 420, 360);
      const m = /scale\(([\d.]+)\)/.exec(img.style.transform || '');
      return { transform: img.style.transform, scale: m ? Number(m[1]) : 1 };
    });
    // A drag cannot throw the photo off the stage: the pan stops at the edge of
    // what the zoomed image covers.
    const clamp = await page.evaluate(() => {
      const stage = document.querySelector('#viewer-stage');
      const img = document.querySelector('#viewer-img');
      const fire = (name, x, y) => stage.dispatchEvent(new PointerEvent(name, {
        bubbles: true, cancelable: true, pointerType: 'mouse', button: 0, buttons: 1,
        clientX: x, clientY: y, pointerId: 4, isPrimary: true,
      }));
      fire('pointerdown', 300, 300);
      fire('pointermove', 3000, 3000);
      fire('pointerup', 3000, 3000);
      const m = /translate\((-?\d+)px, (-?\d+)px\) scale\(([\d.]+)\)/.exec(img.style.transform || '');
      const limit = Math.max(0, (stage.clientWidth * ((m ? Number(m[3]) : 1) - 1)) / 2);
      return { x: m ? Number(m[1]) : 0, y: m ? Number(m[2]) : 0, limit: Math.round(limit) };
    });
    check('a drag stops at the edge of the zoomed photo',
      Math.abs(clamp.x) <= clamp.limit + 1 && Math.abs(clamp.y) <= clamp.limit + 1, JSON.stringify(clamp));

    check('a zoomed photo can be dragged',
      beforeDrag.scale > 1 && pan.scale === beforeDrag.scale
        && /translate\((-?\d+)px, (-?\d+)px\)/.test(pan.transform) && pan.transform !== beforeDrag.transform,
      JSON.stringify({ before: beforeDrag.transform, after: pan }));

    // Closing and reopening starts fitted again.
    await page.keyboard.press('Escape');
    await sleep(300);
    await openViewer();
    const reopened = await zoom();
    check('the next photo opens fitted, not where the last one was left', reopened.scale === 1 && reopened.badgeHidden === true, JSON.stringify(reopened));

    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
    app.server.close();
    const failed = results.filter((r) => !r.ok);
    for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ' :: ' + r.detail : ''}`);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    if (failed.length) process.exitCode = 1;
  }
})();
