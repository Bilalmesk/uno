// Albums: several photos Telegram posted as one.
//
// Telegram sends grouped_id on every message of an album. Uno never read it, so
// an album of three photos arrived as three unrelated messages, each stamped with
// its own time and each offering its own actions. The album id is now carried
// through the core and read by the page: the run is recognised, it is timed once,
// on its last tile, and it says how many pieces it holds.
//
// A mixed album is labelled as what it is, not as "photos" it does not contain.
//
//   node test/ui/albums.js
//
// Self-contained, the way contract.js is.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);

const media = (kind, extra = {}) => JSON.stringify({ kind, ...extra });
const msg = (id, kind, extra = {}, text = '') => ({
  peer_key: 'user:1', msg_id: id, sender_key: 'user:1', ts: NOW - 600 + id, text,
  media_kind: kind, media_json: kind ? media(kind, extra) : '',
  entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
});

const MESSAGES = [
  msg(900, ''),
  // An album of three photos, one with its own caption.
  msg(901, 'photo', { photo_id: 901, grouped_id: 777 }, 'the first shot'),
  msg(902, 'photo', { photo_id: 902, grouped_id: 777 }),
  msg(903, 'photo', { photo_id: 903, grouped_id: 777 }),
  // A photo that belongs to no album must keep behaving exactly as before.
  msg(904, 'photo', { photo_id: 904 }),
  // A mixed album: a video and a photo posted together.
  msg(905, 'video', { doc_id: 905, grouped_id: 888, mime: 'video/mp4' }),
  msg(906, 'photo', { photo_id: 906, grouped_id: 888 }),
];

const PEER = { key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Karim El Yaagoubi', username: 'k', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: NOW, status: 'online', status_at: NOW };

function serve() {
  const json = (res, obj) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://127.0.0.1').pathname;
    if (p === '/api/state') return json(res, { state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop', self: { id: 7, first_name: 'Bilal', last_name: '', username: 'b', phone: '', photo_id: 0 } });
    if (p === '/api/dialogs') return json(res, { dialogs: [{ peer: PEER, dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 906, read_outbox: 906, read_inbox: 906, folder: 0, order_ts: NOW }, last: MESSAGES[0] }], chat_folders: { filters: [] } });
    if (p === '/api/messages') return json(res, { messages: MESSAGES, peers: { 'user:1': PEER }, read_outbox: 906, read_inbox: 906 });
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'x' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/media') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(': open\n\n'); return; }
    if (req.method === 'POST') { req.on('data', () => {}); req.on('end', () => json(res, { ok: true })); return; }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
  return { server };
}

const rows = (page) => page.$$eval('#messages .msg[data-id]', (els) => els.map(function (el) {
  return {
    id: Number(el.dataset.id),
    album: el.classList.contains('album'),
    first: el.classList.contains('album-first'),
    last: el.classList.contains('album-last'),
    shotTimeShown: el.querySelector('.shot-time') ? getComputedStyle(el.querySelector('.shot-time')).display !== 'none' : null,
    albumCount: (el.querySelector('.album-count') || {}).textContent ? el.querySelector('.album-count').textContent.trim() : null,
    body: (el.querySelector('.body') || {}).textContent ? el.querySelector('.body').textContent.trim() : null,
  };
}));

async function open(browser, port, lang) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/avatar|404|media/.test(m.text())) errors.push(m.text()); });
  if (lang) await page.evaluateOnNewDocument((value) => localStorage.setItem('uno-lang', value), lang);
  await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForSelector('.msg[data-id="906"]', { timeout: 8000 });
  await sleep(600);
  return { page, errors };
}
const byId = (rows, id) => rows.find((r) => r.id === id);

// The chip's ink and its glass, and the contrast between them with the glass laid
// over the brightest picture it can sit on - the glass is translucent, so a white
// photo is the worst case, not an average one.
function rgbOf(css) {
  const n = (css.match(/[0-9.]+/g) || []).map(Number);
  return { r: n[0] || 0, g: n[1] || 0, b: n[2] || 0, a: n.length > 3 ? n[3] : 1 };
}
function luminance(rgb) {
  const [r, g, b] = rgb.map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrastOn(ink, glass, photo) {
  const bg = [0, 1, 2].map((i) => Math.round([glass.r, glass.g, glass.b][i] * glass.a + photo[i] * (1 - glass.a)));
  const [hi, lo] = [luminance([ink.r, ink.g, ink.b]), luminance(bg)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--window-size=1440,900'],
    defaultViewport: { width: 1440, height: 900 },
  });
  const app = serve();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  try {
    const { page, errors } = await open(browser, port);
    const r = await rows(page);

    // 1. The three photos posted together are recognised as one album.
    const album = [901, 902, 903].map((id) => byId(r, id));
    check('the three photos posted together are read as one album',
      album.every((row) => row && row.album), JSON.stringify(album.map((x) => x && x.album)));
    check('the album knows where it starts and ends',
      byId(r, 901).first && byId(r, 903).last && !byId(r, 902).first && !byId(r, 902).last,
      JSON.stringify(album.map((x) => ({ first: x.first, last: x.last }))));

    // 2. An album is timed once, on its last tile.
    check('only the last tile of an album carries the time',
      byId(r, 901).shotTimeShown === false && byId(r, 902).shotTimeShown === false &&
      byId(r, 903).shotTimeShown === true,
      JSON.stringify(album.map((x) => x.shotTimeShown)));

    // 3. The album says how many pieces it holds.
    check('the album announces its size',
      byId(r, 903).albumCount === '3 photos' && !byId(r, 901).albumCount && !byId(r, 902).albumCount,
      JSON.stringify(album.map((x) => x.albumCount)));

    // 4. A photo that belongs to no album is untouched by any of this.
    const single = byId(r, 904);
    check('a photo in no album is not treated as an album',
      single.album === false && single.shotTimeShown === true && !single.albumCount, JSON.stringify(single));

    // 5. A mixed album is labelled as what it actually contains.
    const mixed = [905, 906].map((id) => byId(r, id));
    check('a video and a photo posted together are one album too',
      mixed.every((row) => row.album) && byId(r, 905).first && byId(r, 906).last,
      JSON.stringify(mixed.map((x) => ({ album: x.album, first: x.first, last: x.last }))));
    check('a mixed album is not labelled as photos it does not contain',
      byId(r, 906).albumCount === '2 in this album', byId(r, 906).albumCount);

    // 6. Being grouped must not swallow what each member said.
    check('each album member keeps its own caption',
      byId(r, 901).body === 'the first shot', byId(r, 901).body);
    check('a plain text message in the same chat is not drawn as an album',
      byId(r, 900).album === false, JSON.stringify(byId(r, 900)));

    // 7. The time on a picture is read against the picture, not against the
    // theme. In a light window the theme's muted ink painted it dark grey on the
    // chip's dark glass, and every photo carried a smudge in its corner.
    await page.evaluate(() => { document.documentElement.dataset.theme = 'telegram-light'; });
    await sleep(300);
    const chip = await page.evaluate(() => {
      const el = document.querySelector('.msg[data-id="904"] .shot-time');
      if (!el) return null;
      const cs = getComputedStyle(el);
      return { color: cs.color, bg: cs.backgroundColor };
    });
    const chipContrast = chip ? contrastOn(rgbOf(chip.color), rgbOf(chip.bg), [255, 255, 255]) : 0;
    check('the time on a picture stays readable in a light window',
      chipContrast >= 4.5,
      chip ? `${chipContrast.toFixed(2)}:1 ${chip.color} on ${chip.bg} over white` : 'no chip found');
    await page.evaluate(() => { document.documentElement.dataset.theme = 'uno-mint'; });
    await sleep(150);

    // 8. Arabic.
    await page.close();
    const ar = await open(browser, port, 'ar');
    const arRows = await rows(ar.page);
    check('the album size is announced in Arabic',
      byId(arRows, 903).albumCount === '3 صور', byId(arRows, 903).albumCount);
    check('a mixed album is announced in Arabic',
      byId(arRows, 906).albumCount === '2 في هذا الألبوم', byId(arRows, 906).albumCount);
    check('no uncaught page errors', errors.length === 0 && ar.errors.length === 0,
      [...errors, ...ar.errors].slice(0, 2).join(' | '));
    await ar.page.close();
  } catch (err) {
    check('the harness itself completed', false, String(err && err.message || err).slice(0, 300));
  } finally {
    await browser.close();
    app.server.close();
  }

  let bad = 0;
  for (const x of results) {
    console.log(`${x.ok ? 'PASS' : 'FAIL'}  ${x.name}${x.detail ? '  [' + x.detail + ']' : ''}`);
    if (!x.ok) bad++;
  }
  process.exit(bad ? 1 : 0);
})().catch((err) => { console.error(err); process.exitCode = 1; });
