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

// A real PNG of an exact size, generated here so the fixture needs no binary
// file: 600x900 is portrait, so its aspect ratio differs from the stage's and an
// axis where the zoomed photo still does not fill the stage can be tested.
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
const PNG = makePng(600, 900, [90, 140, 200]);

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
    // The badge says the size, and it has to be on screen: it sits over the photo
    // when the photo is zoomed, which is exactly when it is needed.
    const badge = await page.evaluate(() => {
      const b = document.querySelector('#viewer-zoom');
      const s = document.querySelector('#viewer-stage').getBoundingClientRect();
      const r = b.getBoundingClientRect();
      return {
        hidden: b.hidden,
        text: b.textContent.trim(),
        inside: r.left >= s.left - 1 && r.right <= s.right + 1 && r.top >= s.top - 1 && r.bottom <= s.bottom + 1,
        size: { w: Math.round(r.width), h: Math.round(r.height) },
      };
    });
    check('the zoom badge is on screen while the photo is zoomed',
      badge.hidden === false && badge.inside && badge.size.w > 0, JSON.stringify(badge));

    // The pan stops where the zoomed photo stops covering the stage, measured from
    // the image's own edges rather than from the code's idea of them.
    const geometry = () => page.evaluate(() => {
      const stage = document.querySelector('#viewer-stage');
      const img = document.querySelector('#viewer-img');
      const sb = stage.getBoundingClientRect();
      const ib = img.getBoundingClientRect();
      return {
        stage: { w: Math.round(sb.width), h: Math.round(sb.height) },
        image: { w: Math.round(ib.width), h: Math.round(ib.height) },
        edges: {
          left: Math.round(ib.left - sb.left), right: Math.round(sb.right - ib.right),
          top: Math.round(ib.top - sb.top), bottom: Math.round(sb.bottom - ib.bottom),
        },
        covers: ib.left <= sb.left + 1 && ib.right >= sb.right - 1 && ib.top <= sb.top + 1 && ib.bottom >= sb.bottom - 1,
        transform: img.style.transform || '',
      };
    });
    const drag = (dx, dy, id) => page.evaluate((x, y, pid) => {
      const stage = document.querySelector('#viewer-stage');
      const fire = (name, cx, cy) => stage.dispatchEvent(new PointerEvent(name, {
        bubbles: true, cancelable: true, pointerType: 'mouse', button: 0, buttons: 1,
        clientX: cx, clientY: cy, pointerId: pid, isPrimary: true,
      }));
      fire('pointerdown', 300, 300);
      fire('pointermove', 300 + x, 300 + y);
      fire('pointerup', 300 + x, 300 + y);
    }, dx, dy, id);

    // At 200% the portrait photo is wider and taller than the stage, so both axes
    // can pan - and both have to stop with the photo's edge on the stage's edge.
    await page.keyboard.press('Equal');
    await page.keyboard.press('Equal');
    await sleep(250);
    await drag(4000, 4000, 5);
    await sleep(200);
    const corner = await geometry();
    // The photo is portrait in a landscape stage, so sideways it may not fill the
    // stage at every zoom: what has to hold is that no edge shows background on an
    // axis the photo does fill, and that an unfilled axis stays centred.
    check('a hard drag stops with the photo on the stage edge',
      Math.abs(corner.edges.top) <= 1 && Math.abs(corner.edges.left) <= 1, JSON.stringify(corner));

    await drag(-8000, -8000, 6);
    await sleep(200);
    const otherCorner = await geometry();
    check('and the same at the other corner',
      Math.abs(otherCorner.edges.bottom) <= 1 && Math.abs(otherCorner.edges.right) <= 1, JSON.stringify(otherCorner));

    // One axis can be centred while the other moves: at 150% the portrait photo is
    // still narrower than the stage, so sideways there is nowhere to go.
    await page.keyboard.press('0');
    await sleep(150);
    await page.keyboard.press('Equal');
    await sleep(250);
    const beforeSideways = await geometry();
    await drag(4000, 0, 7);
    await sleep(200);
    const sideways = await geometry();
    check('an axis the zoomed photo does not fill stays centred',
      beforeSideways.image.w < beforeSideways.stage.w && /translate\(0px/.test(sideways.transform)
        && sideways.edges.top <= 0 && sideways.edges.bottom <= 0,
      JSON.stringify({ before: beforeSideways, after: sideways }));

    // Shrinking the window changes the room available, so the pan is put back
    // inside it rather than left showing background.
    await page.keyboard.press('0');
    await sleep(150);
    await page.keyboard.press('Equal');
    await page.keyboard.press('Equal');
    await sleep(200);
    await drag(4000, 4000, 8);
    await sleep(200);
    const beforeResize = await geometry();
    await page.setViewport({ width: 760, height: 620 });
    await sleep(500);
    const afterResize = await geometry();
    const balanced = (g) => Math.abs(g.edges.left - g.edges.right) <= 1;
    check('a resize re-clamps the pan so no background shows on the axis the photo fills',
      afterResize.edges.top <= 1 && afterResize.edges.bottom <= 1 && balanced(afterResize),
      JSON.stringify({ before: beforeResize, after: afterResize }));
    await page.setViewport({ width: 1200, height: 900 });
    await sleep(400);

    // The photo is clipped to the stage, and the viewer's own controls stay on top
    // of it: at maximum zoom the close control has to be what a click there hits.
    const hit = await page.evaluate(() => {
      const stage = document.querySelector('#viewer-stage');
      const close = document.querySelector('#viewer-close');
      const c = close.getBoundingClientRect();
      const at = document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2);
      const s = stage.getBoundingClientRect();
      const img = document.querySelector('#viewer-img').getBoundingClientRect();
      return {
        overflow: getComputedStyle(stage).overflow,
        closeOnTop: at === close || close.contains(at),
        stage: { w: Math.round(s.width), h: Math.round(s.height) },
        imageAtMax: { w: Math.round(img.width), h: Math.round(img.height) },
      };
    });
    check('the stage clips the photo rather than letting it paint over the window',
      hit.overflow === 'hidden', JSON.stringify(hit));
    check('the close control is what a click there hits at maximum zoom',
      hit.closeOnTop === true, JSON.stringify(hit));

    // A real click on it closes the viewer at maximum zoom.
    const closeBox = await page.$eval('#viewer-close', (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.click(closeBox.x, closeBox.y);
    await sleep(300);
    check('a click on the close control closes the viewer at maximum zoom',
      (await page.evaluate(() => document.querySelector('#viewer').open)) === false, 'still open');

    // Closing and reopening starts fitted again.
    await page.keyboard.press('Escape');
    await sleep(300);
    await openViewer();
    const reopened = await zoom();
    check('the next photo opens fitted, not where the last one was left', reopened.scale === 1 && reopened.badgeHidden === true, JSON.stringify(reopened));

    await page.click('#viewer-rotate');
    await sleep(200);
    const turned = await geometry();
    check('rotate left fits the landscape image', turned.image.w > turned.image.h &&
      turned.image.w <= turned.stage.w && turned.image.h <= turned.stage.h &&
      turned.transform.includes('rotate(-90deg)'), JSON.stringify(turned));
    await page.click('#viewer-in');
    await page.click('#viewer-in');
    await drag(5000, 5000, 11);
    const rotatedPan = await geometry();
    check('pan bounds follow the rotated axes', Math.abs(rotatedPan.edges.left) <= 1 &&
      Math.abs(rotatedPan.edges.top) <= 1, JSON.stringify(rotatedPan));
    await page.click('#viewer-out');
    check('zoom out steps back', (await zoom()).scale === 1.5);
    await page.click('#viewer-fit');
    await sleep(200);
    check('fit preserves rotation', (await zoom()).scale === 1 && (await geometry()).image.w === turned.image.w);
    await page.setViewport({ width: 460, height: 720 });
    await sleep(200);
    const narrow = await geometry();
    check('rotated image fits a narrow window', Math.abs(narrow.image.w - narrow.stage.w) <= 1 &&
      Math.abs(narrow.image.w / narrow.image.h - 1.5) < .01, JSON.stringify(narrow));
    await page.keyboard.down('Control');
    await page.keyboard.press('r');
    await page.keyboard.up('Control');
    check('Ctrl+R turns left again', (await zoom()).transform.includes('rotate(-180deg)'));
    await page.keyboard.press('Escape');
    await page.setViewport({ width: 1200, height: 900 });
    await openViewer();
    check('rotation is local to the open image', !(await zoom()).transform);
    await page.keyboard.down('Control');
    await page.keyboard.press('BracketRight');
    await page.keyboard.press('NumpadMultiply');
    await page.keyboard.up('Control');
    check('desktop keyboard aliases both zoom in', (await zoom()).scale === 2);
    await page.keyboard.press('0');
    await sleep(200);
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    await page.mouse.move(cx, cy + 120);
    await page.mouse.wheel({ deltaY: -120 });
    await sleep(200);
    const anchored = await geometry();
    check('wheel holds the point under the cursor', Math.abs(anchored.edges.top - anchored.edges.bottom + 120) <= 2,
      JSON.stringify(anchored));
    await page.mouse.down();
    await page.mouse.move(cx, cy + 40, { steps: 5 });
    await page.mouse.up();
    const dragged = await geometry();
    check('a real mouse drag pans without closing the viewer',
      await page.$eval('#viewer', el => el.open) && Math.abs(dragged.edges.top - anchored.edges.top + 80) <= 1,
      JSON.stringify(dragged));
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
