// A link preview is a card: the page's picture, its title, the site's name and
// a line of description, under the message text and over nothing else.
//
// The card existed as a quiet block of site name and title with no picture at
// all, and the picture is the part a person recognises a page by. The rules
// this file holds the card to are the ones that make it worth having:
//
//   - The whole card is the link, and it opens through the app's own link
//     handler, the same one a link in the text goes through.
//   - No picture is an ordinary page, not a failure: the card is text, and it
//     looks deliberate.
//   - The picture arrives after the card is on screen. When it lands the
//     conversation must not move: the media box is laid out from the card's
//     width and the page's own proportions before any byte arrives.
//   - A page with no metadata draws no empty card.
//
//   node test/ui/link-preview.js
//
// Set LINK_PREVIEW_SHOTS=<dir> to keep the screenshots it takes.
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const SHOTS = process.env.LINK_PREVIEW_SHOTS || '';
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail === undefined ? '' : String(detail) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);

// --- a real PNG, made here ---------------------------------------------------
// The harness must serve bytes the page can decode: a preview image that is
// not a picture would exercise the failure path instead of the card.
let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c;
    }
  }
  let c = 0xffffffff;
  for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([head, body, crc]);
}
function makePNG(width, height, paint) {
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b] = paint(x / width, y / height);
      const at = y * stride + 1 + x * 3;
      raw[at] = r; raw[at + 1] = g; raw[at + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
// A wide frame with a horizon and a few bands: recognisable as a photograph at
// a glance, and different enough from the bubble to see the card's own edges.
const WIDE = makePNG(800, 420, (u, v) => {
  const sky = [38 + u * 60, 96 + v * 40, 168 - u * 40];
  const sun = Math.hypot(u - 0.72, v - 0.28);
  if (sun < 0.1) return [255, 226, 150];
  if (v > 0.72) return [22, 34, 52];
  if (v > 0.62) return [40 + u * 30, 58 + u * 20, 84];
  return sky.map((n) => Math.max(0, Math.min(255, Math.round(n))));
});
// A portrait-ish picture, for the case where the page's own proportions are
// not the wide banner every preview pretends to be.
const TALL = makePNG(480, 640, (u, v) => [120 + v * 90, 70 + u * 40, 150 - v * 60]);

// --- the chat ---------------------------------------------------------------
const pageJSON = (fields) => JSON.stringify({ kind: "page", ...fields });
const linkEntity = (text, url) => {
  const at = text.indexOf(url);
  return JSON.stringify([{ t: 'url', o: at, l: url.length }]);
};
const msg = (id, fields) => ({
  peer_key: 'user:1', msg_id: id, sender_key: 'user:1', ts: NOW - 900 + id,
  text: '', media_kind: 'page', media_json: '', entities: '', out: false,
  reply_to: 0, edit_ts: 0, reactions: '', ...fields,
});

const FULL_URL = 'https://flixprime.example/show/season-2';
const FULL_TEXT = `New season is up ${FULL_URL}`;
const MESSAGES = [
  // The ordinary case: a picture, a site, a title and a line about the page.
  msg(8101, {
    text: FULL_TEXT, entities: linkEntity(FULL_TEXT, FULL_URL),
    media_json: pageJSON({
      name: 'FlixPrime - Season 2', mime: 'FlixPrime', url: FULL_URL,
      description: 'Eight episodes land on Friday, with a new showrunner and the whole cast back.',
      photo_id: 501, access_hash: 77, file_ref: 'AAAA', thumb_type: 'm', preview_type: 'm', w: 800, h: 420,
    }),
  }),
  // A page with no picture at all: the card is text, and that is the whole card.
  msg(8102, {
    text: 'Worth reading https://atlas.example/notes', entities: linkEntity('Worth reading https://atlas.example/notes', 'https://atlas.example/notes'),
    media_json: pageJSON({
      name: 'Notes on quiet software', mime: 'Atlas', url: 'https://atlas.example/notes',
      description: 'A short piece about tools that do not ask for attention.',
    }),
  }),
  // A picture and nothing to say about it: the host is the site name.
  msg(8103, {
    text: 'https://pics.example/album/17', entities: linkEntity('https://pics.example/album/17', 'https://pics.example/album/17'),
    media_json: pageJSON({
      url: 'https://pics.example/album/17',
      photo_id: 502, access_hash: 78, file_ref: 'AAAB', thumb_type: 'm', preview_type: 'm', w: 480, h: 640,
    }),
  }),
  // Nothing but an address, which is still a card that says where it points.
  msg(8104, {
    text: 'https://bare.example/x', entities: linkEntity('https://bare.example/x', 'https://bare.example/x'),
    media_json: pageJSON({ url: 'https://bare.example/x' }),
  }),
  // Telegram is still making the preview: a quiet line, and nothing to click.
  msg(8105, { text: 'https://slow.example/story', entities: linkEntity('https://slow.example/story', 'https://slow.example/story'), media_json: pageJSON({ pending: true }) }),
  // A link I sent: the same card, on my own bubble.
  msg(8106, {
    out: true, text: 'have a look https://flixprime.example/show/season-3',
    entities: linkEntity('have a look https://flixprime.example/show/season-3', 'https://flixprime.example/show/season-3'),
    media_json: pageJSON({
      name: 'FlixPrime - Season 3', mime: 'FlixPrime', url: 'https://flixprime.example/show/season-3',
      description: 'Renewed before the second season even aired.',
      photo_id: 503, access_hash: 79, file_ref: 'AAAC', thumb_type: 'm', preview_type: 'm', w: 800, h: 420,
    }),
  }),
  // A long title, a long description and a long host: the card has to stay a
  // card instead of growing a column of its own.
  msg(8107, {
    text: 'https://very-long-subdomain.example-publications.test/essays/2026/on-the-shape-of-things',
    entities: linkEntity('https://very-long-subdomain.example-publications.test/essays/2026/on-the-shape-of-things', 'https://very-long-subdomain.example-publications.test/essays/2026/on-the-shape-of-things'),
    media_json: pageJSON({
      name: 'On the shape of things, and why the shape of a thing is the thing itself',
      mime: 'Example Publications', url: 'https://very-long-subdomain.example-publications.test/essays/2026/on-the-shape-of-things',
      description: 'An essay that keeps going: ' + 'the same sentence about form and function, repeated to fill the line. '.repeat(6),
    }),
  }),
  // Arabic text and an Arabic title, in a right-to-left chat.
  msg(8108, {
    text: 'شاهد هذا https://flixprime.example/ar', entities: linkEntity('شاهد هذا https://flixprime.example/ar', 'https://flixprime.example/ar'),
    media_json: pageJSON({
      name: 'الموسم الثاني من فلکس برايم', mime: 'فليكس برايم', url: 'https://flixprime.example/ar',
      description: 'ثماني حلقات تصل يوم الجمعة مع فريق كتابة جديد.',
      photo_id: 504, access_hash: 80, file_ref: 'AAAD', thumb_type: 'm', preview_type: 'm', w: 800, h: 420,
    }),
  }),
];
const PICTURES = new Map([[8101, WIDE], [8103, TALL], [8106, WIDE], [8108, WIDE]]);
const FULL = MESSAGES[0];

const PEER = { key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Karim El Yaagoubi', username: 'karim', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: NOW, status: 'online', status_at: NOW };
const dialogs = [{ peer: PEER, dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 8108, read_outbox: 8108, read_inbox: 8108, folder: 0, order_ts: NOW }, last: MESSAGES[0] }];

// --- the server -------------------------------------------------------------
function serve() {
  const streams = new Set();
  const opens = [];
  const mediaRequests = [];
  // The picture is held until the test says so: that is how "it arrives late"
  // is a fact in this harness rather than a hope about timing.
  let hold = 0;
  let held = [];
  const json = (res, obj, code = 200) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (p === '/api/state') return json(res, { state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop', self: { id: 7, first_name: 'Bilal', last_name: '', username: 'bilalmesk', phone: '', photo_id: 0 } });
    if (p === '/api/dialogs') return json(res, { dialogs, chat_folders: { filters: [] } });
    if (p === '/api/messages') return json(res, { messages: MESSAGES, peers: { 'user:1': PEER }, read_outbox: 8108, read_inbox: 8108 });
    if (p === '/api/premium') return json(res, { enabled: false });
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'x' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/open-link') {
      let body = '';
      req.on('data', (part) => { body += part; });
      req.on('end', () => {
        let parsed = {};
        try { parsed = JSON.parse(body || '{}'); } catch { parsed = {}; }
        opens.push(parsed.url || '');
        json(res, { kind: 'external' });
      });
      return;
    }
    if (p === '/api/media-b64') {
      const id = Number(url.searchParams.get('id'));
      const thumb = url.searchParams.get('thumb');
      mediaRequests.push({ id, thumb });
      const picture = PICTURES.get(id);
      if (!picture) { res.writeHead(404); return res.end(); }
      const reply = () => json(res, { mime: 'image/png', size: picture.length, data: picture.toString('base64') });
      // One message's picture is held, and only that one: the queue has two
      // slots and holding both would starve the card under test.
      if (hold === id) { held.push(reply); return; }
      return reply();
    }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      streams.add(res);
      res.on('close', () => streams.delete(res));
      return;
    }
    if (req.method === 'POST') { req.on('data', () => {}); req.on('end', () => json(res, { ok: true })); return; }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
  return {
    server, opens, mediaRequests,
    holdPictures(id) { hold = id; },
    releasePictures() { hold = 0; const waiting = held; held = []; for (const reply of waiting) reply(); },
    arrive(message) {
      const event = `event: message\ndata: ${JSON.stringify({ peer_key: message.peer_key, message })}\n\n`;
      for (const stream of streams) stream.write(event);
    },
  };
}

// --- reading the card -------------------------------------------------------
const cardOf = (page, id) => page.evaluate((msgId) => {
  const row = document.querySelector(`.msg[data-id="${msgId}"]`);
  if (!row) return null;
  const card = row.querySelector('.page-preview');
  if (!card) return null;
  const media = card.querySelector('.page-media');
  const image = card.querySelector('img');
  const body = card.querySelector('.page-body') || card;
  const rect = card.getBoundingClientRect();
  const box = row.getBoundingClientRect();
  // Where the title's own letters sit inside the card: a mirrored card puts
  // them against its right edge in an Arabic chat, whatever language they are.
  const titleEl = card.querySelector('.page-title');
  let ink = null;
  if (titleEl) {
    const range = document.createRange();
    range.selectNodeContents(titleEl);
    const r = range.getBoundingClientRect();
    const b = titleEl.getBoundingClientRect();
    ink = { left: Math.round(r.left - b.left), right: Math.round(b.right - r.right), width: Math.round(r.width) };
  }
  return {
    tag: card.tagName.toLowerCase(),
    sole: card.classList.contains('page-sole'),
    ink,
    href: card.getAttribute('href') || '',
    telegram: card.getAttribute('data-telegram-link') || '',
    target: card.getAttribute('target') || '',
    rel: card.getAttribute('rel') || '',
    site: card.querySelector('.page-site')?.textContent?.trim() || '',
    // A waiting card draws a shape instead of words; the words live on the
    // shape's label so a screen reader still hears them.
    waiting: card.querySelector('.page-site .waiting-shape')?.getAttribute('aria-label') || '',
    title: card.querySelector('.page-title')?.textContent?.trim() || '',
    description: card.querySelector('.page-desc')?.textContent?.trim() || '',
    hasMedia: !!media && !media.hidden,
    mediaHidden: media ? media.hidden || getComputedStyle(media).display === 'none' : null,
    mediaState: media ? media.dataset.state : '',
    mediaHeight: media ? Math.round(media.getBoundingClientRect().height) : 0,
    mediaWidth: media ? Math.round(media.getBoundingClientRect().width) : 0,
    picture: image ? { src: (image.getAttribute('src') || '').slice(0, 24), hidden: image.hidden, natural: image.naturalWidth } : null,
    cardWidth: Math.round(rect.width),
    cardHeight: Math.round(rect.height),
    rowHeight: Math.round(box.height),
    insideRow: rect.left >= box.left - 1 && rect.right <= box.right + 1,
    dir: getComputedStyle(body).direction,
    textAlign: getComputedStyle(body).textAlign,
    siteDir: card.querySelector('.page-site') ? getComputedStyle(card.querySelector('.page-site')).direction : '',
    titleDir: card.querySelector('.page-title') ? getComputedStyle(card.querySelector('.page-title')).direction : '',
    background: getComputedStyle(card).backgroundColor,
    color: getComputedStyle(card).color,
  };
}, id);

async function open(browser, port, lang, width, height) {
  const page = await browser.newPage();
  const errors = [];
  const popups = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/avatar|404|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  // A popup's URL is read after it has loaded, and a runner with no network
  // turns any address into chrome-error://chromewebdata/. So both halves are
  // recorded: the address the popup was asked for, and where it ended up. An
  // error page is only accepted for the card's own address - accepting it on
  // its own would wave through a popup opened somewhere else, which is the bug
  // this row exists to catch.
  page.on('popup', async (p) => {
    const asked = new Promise((resolve) => {
      let seen = false;
      p.on('request', (r) => {
        if (!seen && r.isNavigationRequest()) { seen = true; resolve(r.url()); }
      });
      setTimeout(() => { if (!seen) resolve(''); }, 2000);
    });
    const requested = await asked;
    popups.push({ requested, landed: p.url() });
    await p.close().catch(() => {});
  });
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  if (lang) await page.evaluateOnNewDocument((value) => localStorage.setItem('uno-lang', value), lang);
  await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForSelector('.msg[data-id="8101"]', { timeout: 10000 });
  await sleep(400);
  return { page, errors, popups };
}

// A wait that reports its own failure instead of ending the run: one red row
// is worth more than a stack trace with the rest of the file unrun.
const waitFor = async (page, fn, timeout = 8000) => {
  try {
    await page.waitForFunction(fn, { timeout });
    return true;
  } catch {
    return false;
  }
};

const shoot = async (page, name) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name + '.png') });
};

// --- the checks -------------------------------------------------------------
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
    defaultViewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
  });
  const app = serve();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  try {
    // ---- English, wide ------------------------------------------------------
    app.holdPictures(8101);
    const en = await open(browser, port, 'en', 1440, 900);
    const page = en.page;
    // A chat opens at its newest message, so the first card has to be brought
    // on screen before its picture is anything the page would ask for.
    await page.evaluate(() => document.querySelector('.msg[data-id="8101"]').scrollIntoView({ block: 'center' }));
    const asked = async (id) => {
      for (let i = 0; i < 100 && !app.mediaRequests.some((r) => r.id === id); i++) await sleep(50);
      return app.mediaRequests.some((r) => r.id === id);
    };
    check('the card asks the core for its picture once it is on screen', await asked(8101), JSON.stringify(app.mediaRequests));

    const full = await cardOf(page, 8101);
    check('the preview is drawn at all', !!full, JSON.stringify(full));
    check('the whole card is the link', full?.tag === 'a' && full?.href === FULL_URL, full && JSON.stringify({ tag: full.tag, href: full.href }));
    check('the card keeps the site, the title and the description',
      full?.site === 'FlixPrime' && full?.title === 'FlixPrime - Season 2' && /Eight episodes land on Friday/.test(full?.description || ''),
      full && JSON.stringify({ site: full.site, title: full.title, description: full.description }));
    check('the card reserves the picture box before any byte arrives',
      full?.hasMedia === true && full.mediaWidth > 200 && full.mediaHeight > 80 && full.picture?.hidden === true,
      full && JSON.stringify({ width: full.mediaWidth, height: full.mediaHeight, picture: full.picture }));
    check('the picture is asked for as the message\'s own thumbnail, from the core',
      app.mediaRequests.some((r) => r.id === 8101 && r.thumb === '1'),
      JSON.stringify(app.mediaRequests));
    const before = full?.rowHeight;
    const beforeCard = full?.cardHeight;

    app.releasePictures();
    const arrived = await waitFor(page, () => {
      const img = document.querySelector('.msg[data-id="8101"] .page-media img');
      return img && !img.hidden && img.naturalWidth > 0;
    });
    check('the picture arrives once the core answers', arrived);
    await sleep(200);
    const after = await cardOf(page, 8101);
    check('the picture is on screen', after?.picture?.natural === 800, after && JSON.stringify(after.picture));
    check('the picture landing moves nothing in the conversation',
      after?.rowHeight === before && after?.cardHeight === beforeCard,
      JSON.stringify({ before, after: after && { rowHeight: after.rowHeight, cardHeight: after.cardHeight } }));
    check('the card stays inside its row', after?.insideRow === true, after && JSON.stringify({ width: after.cardWidth, inside: after.insideRow }));
    check('the card\'s words start on the chat\'s own side',
      after?.ink && Math.abs(after.ink.left) <= 1, after && JSON.stringify(after.ink));
    check('the picture fills the reserved box instead of resizing it',
      after?.mediaHeight === full?.mediaHeight && after?.mediaWidth === full?.mediaWidth,
      JSON.stringify({ before: { w: full?.mediaWidth, h: full?.mediaHeight }, after: { w: after?.mediaWidth, h: after?.mediaHeight } }));

    const noPicture = await cardOf(page, 8102);
    check('a page with no picture is a card of words, with no empty box',
      noPicture?.hasMedia === false && noPicture?.title === 'Notes on quiet software' && /tools that do not ask/.test(noPicture?.description || ''),
      noPicture && JSON.stringify({ media: noPicture.hasMedia, title: noPicture.title, description: noPicture.description }));

    const pictureOnly = await cardOf(page, 8103);
    check('a picture with no title still says where it points',
      pictureOnly?.hasMedia === true && pictureOnly?.site === 'pics.example' && pictureOnly?.title === '',
      pictureOnly && JSON.stringify({ media: pictureOnly.hasMedia, site: pictureOnly.site, title: pictureOnly.title }));
    check('a tall picture keeps the card a card', pictureOnly && pictureOnly.mediaHeight <= Math.round(pictureOnly.cardWidth * 0.9),
      pictureOnly && JSON.stringify({ width: pictureOnly.cardWidth, height: pictureOnly.mediaHeight }));

    const bare = await cardOf(page, 8104);
    check('an address alone still names its host and draws no box',
      bare?.site === 'bare.example' && bare?.hasMedia === false && bare?.title === '' && bare?.description === '' && bare?.sole === true,
      bare && JSON.stringify({ site: bare?.site, media: bare?.hasMedia, sole: bare?.sole }));

    const pending = await cardOf(page, 8105);
    // Quiet means quiet: a shape in the card rather than the word "loading"
    // inside a conversation.
    check('a preview Telegram is still making is a quiet shape, not a dead link',
      pending?.tag !== 'a' && pending?.site === '' && /Loading preview/.test(pending?.waiting || ''),
      pending && JSON.stringify({ tag: pending.tag, site: pending.site, waiting: pending.waiting }));

    const sent = await cardOf(page, 8106);
    check('a link I sent gets the same card', sent?.href === 'https://flixprime.example/show/season-3' && sent?.hasMedia === true,
      sent && JSON.stringify({ href: sent.href, media: sent.hasMedia }));

    const long = await cardOf(page, 8107);
    check('a long title and description stay inside the bubble',
      long?.insideRow === true && long.cardWidth <= 560,
      long && JSON.stringify({ width: long.cardWidth, inside: long.insideRow }));
    const clamped = await page.evaluate(() => {
      const el = document.querySelector('.msg[data-id="8107"] .page-desc');
      if (!el) return null;
      const css = getComputedStyle(el);
      return { lines: Math.round(el.getBoundingClientRect().height / parseFloat(css.lineHeight || '18')), overflow: css.overflow, clamp: css.webkitLineClamp };
    });
    check('a description too long to be a card is cut to two lines',
      clamped && clamped.lines <= 2 && (clamped.clamp === '2' || clamped.overflow === 'hidden'),
      JSON.stringify(clamped));

    // The click: the whole card, through the app's own handler.
    await page.click('.msg[data-id="8101"] .page-preview');
    await sleep(300);
    check('pressing the card sends the page address to the app\'s link handler',
      app.opens.length === 1 && app.opens[0] === FULL_URL, JSON.stringify(app.opens));
    // The card's own handler must be the only thing that saw the address. A
    // popup asked for the same address - landing on it, or on the error page
    // where that address failed to load - is not a second navigation. One asked
    // for any other address is. Where the runner cannot report the requested
    // address at all, the popup is judged on where it landed, and only one such
    // popup is allowed: one click opens one browser, so a second popup is a
    // second navigation however it ended.
    const elsewhere = en.popups.filter((popup) => {
      if (popup.requested === FULL_URL) return false;
      if (!popup.requested && (popup.landed === FULL_URL || popup.landed === 'about:blank')) return false;
      if (!popup.requested && /^chrome-error:/.test(popup.landed || '')) return false;
      return true;
    });
    const unexplained = en.popups.filter((popup) => !popup.requested && /^chrome-error:/.test(popup.landed || '')).length;
    check('the browser is not opened behind the app\'s back',
      elsewhere.length === 0 && unexplained <= 1, JSON.stringify(en.popups));

    // A preview with no picture whose picture request fails must not leave a box.
    const broken = msg(8109, {
      text: 'https://gone.example/story', entities: linkEntity('https://gone.example/story', 'https://gone.example/story'),
      media_json: pageJSON({ name: 'A page that will not load', mime: 'Gone', url: 'https://gone.example/story', photo_id: 999, access_hash: 1, thumb_type: 'm', preview_type: 'm', w: 800, h: 420 }),
    });
    app.arrive(broken);
    const drawn = await waitFor(page, () => !!document.querySelector('.msg[data-id="8109"] .page-preview'));
    check('a live preview is drawn when it arrives', drawn);
    if (drawn) {
      await page.evaluate(() => document.querySelector('.msg[data-id="8109"]').scrollIntoView({ block: 'center' }));
      await waitFor(page, () => {
        const box = document.querySelector('.msg[data-id="8109"] .page-media');
        return !box || box.hidden || box.dataset.state === 'failed';
      });
    }
    const failed = await cardOf(page, 8109);
    check('a picture that never arrives leaves the words, not a grey box',
      failed?.hasMedia === false && failed?.title === 'A page that will not load',
      failed && JSON.stringify({ media: failed.hasMedia, title: failed.title }));

    const told = await page.evaluate(() => [...document.querySelectorAll('#toasts .toast')].map((el) => el.textContent));
    check('a picture that will not load says nothing to the person', told.length === 0, JSON.stringify(told));
    check('the page logs no errors while drawing the cards', en.errors.length === 0, JSON.stringify(en.errors));

    // Screenshots, native pixels: what he looks at.
    await page.mouse.move(2, 2);
    await page.evaluate(() => document.activeElement?.blur?.());
    await page.evaluate(() => { document.querySelector('#messages').scrollTop = 0; });
    await sleep(250);
    await shoot(page, 'after-wide-en-top');
    await page.evaluate(() => document.querySelector('.msg[data-id="8106"]').scrollIntoView({ block: 'center' }));
    await sleep(400);
    await shoot(page, 'after-wide-en-more');
    await en.page.close();

    // ---- Arabic, wide ------------------------------------------------------
    const ar = await open(browser, port, 'ar', 1440, 900);
    const arabic = await cardOf(ar.page, 8108);
    check('the Arabic card mirrors its text',
      arabic?.dir === 'rtl' && arabic?.titleDir === 'rtl' && arabic?.siteDir === 'rtl',
      arabic && JSON.stringify({ dir: arabic.dir, title: arabic.titleDir, site: arabic.siteDir }));
    check('the Arabic card keeps its own words',
      arabic?.title === 'الموسم الثاني من فلکس برايم' && arabic?.site === 'فليكس برايم',
      arabic && JSON.stringify({ title: arabic.title, site: arabic.site }));
    check('the Arabic card draws the picture', arabic?.hasMedia === true, arabic && JSON.stringify({ media: arabic.hasMedia }));
    // The mirror is the layout, not the words: an English title in an Arabic
    // chat keeps its own reading order and still sits on the card's right.
    const englishInArabic = await cardOf(ar.page, 8101);
    check('an English title in an Arabic chat sits on the card\'s own side',
      englishInArabic?.titleDir === 'rtl' && !!englishInArabic?.ink && Math.abs(englishInArabic.ink.right) <= 1,
      englishInArabic && JSON.stringify({ dir: englishInArabic.titleDir, ink: englishInArabic.ink }));
    await ar.page.mouse.move(2, 2);
    await ar.page.evaluate(() => document.activeElement?.blur?.());
    await ar.page.evaluate(() => { document.querySelector('#messages').scrollTop = 0; });
    await sleep(250);
    await shoot(ar.page, 'after-wide-ar-top');
    await ar.page.evaluate(() => document.querySelector('.msg[data-id="8108"]').scrollIntoView({ block: 'center' }));
    await sleep(300);
    await shoot(ar.page, 'after-wide-ar-more');
    await ar.page.close();

    // ---- English, narrow ---------------------------------------------------
    const narrow = await open(browser, port, 'en', 420, 780);
    const fits = await narrow.page.evaluate(() => {
      const area = document.querySelector('#messages');
      const cards = [...document.querySelectorAll('#messages .page-preview')];
      const box = area.getBoundingClientRect();
      return {
        scrolls: area.scrollWidth > area.clientWidth + 2,
        outside: cards.filter((c) => {
          const r = c.getBoundingClientRect();
          return r.left < box.left - 1 || r.right > box.right + 1;
        }).length,
        cards: cards.length,
      };
    });
    check('every card fits the narrow window', fits.cards > 0 && fits.outside === 0 && !fits.scrolls, JSON.stringify(fits));
    await narrow.page.mouse.move(2, 2);
    await narrow.page.evaluate(() => document.activeElement?.blur?.());
    await narrow.page.evaluate(() => { document.querySelector('#messages').scrollTop = 0; });
    await sleep(300);
    await shoot(narrow.page, 'after-narrow-en');
    await narrow.page.close();

    // ---- Arabic, narrow ----------------------------------------------------
    const narrowAr = await open(browser, port, 'ar', 420, 780);
    const fitsAr = await narrowAr.page.evaluate(() => {
      const area = document.querySelector('#messages');
      const cards = [...document.querySelectorAll('#messages .page-preview')];
      const box = area.getBoundingClientRect();
      return {
        scrolls: area.scrollWidth > area.clientWidth + 2,
        outside: cards.filter((c) => {
          const r = c.getBoundingClientRect();
          return r.left < box.left - 1 || r.right > box.right + 1;
        }).length,
        cards: cards.length,
        dir: document.documentElement.dir,
      };
    });
    check('every card fits the narrow Arabic window', fitsAr.cards > 0 && fitsAr.outside === 0 && !fitsAr.scrolls && fitsAr.dir === 'rtl', JSON.stringify(fitsAr));
    await narrowAr.page.mouse.move(2, 2);
    await narrowAr.page.evaluate(() => document.activeElement?.blur?.());
    await narrowAr.page.evaluate(() => { document.querySelector('#messages').scrollTop = 0; });
    await sleep(300);
    await shoot(narrowAr.page, 'after-narrow-ar');
    await narrowAr.page.close();

    // ---- the theme ---------------------------------------------------------
    const themed = await open(browser, port, 'en', 1440, 900);
    const themes = await themed.page.evaluate(async () => {
      const card = () => document.querySelector('.msg[data-id="8102"] .page-preview');
      const read = () => ({ card: getComputedStyle(card()).backgroundColor, text: getComputedStyle(card()).color, border: getComputedStyle(card()).borderTopColor });
      const seen = { dark: read() };
      document.documentElement.dataset.theme = 'telegram-light';
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      seen.light = read();
      return seen;
    });
    check('the card takes its surface from the theme rather than a fixed colour',
      themes.dark.card !== themes.light.card && themes.dark.text !== themes.light.text,
      JSON.stringify(themes));
    await themed.page.close();

    const failedRows = results.filter((r) => !r.ok);
    for (const row of results) console.log((row.ok ? 'ok   ' : 'FAIL ') + row.name + (row.ok || !row.detail ? '' : ' :: ' + row.detail));
    if (failedRows.length) {
      console.error(`\n${failedRows.length} of ${results.length} checks failed`);
      process.exitCode = 1;
    } else {
      console.log(`\nLink preview card: ${results.length} checks passed in English and Arabic, wide and narrow.`);
    }
  } finally {
    await browser.close();
    app.server.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
