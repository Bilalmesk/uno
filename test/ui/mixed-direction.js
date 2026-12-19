// A message that mixes Arabic and Latin must start each line on the side its
// own text reads from. It already does: `unicode-bidi: plaintext` on the inline
// body makes each line choose its own side, measured here in both orders. These
// rows guard that, and pin the Arabic window, where the bubble's own direction
// is what a short Latin line follows.
//
// The other half is the entity renderer: two entities that meet at one offset
// must nest rather than cross, and must not leave an empty span carrying a
// style. The shorter-entity-first row is what gives that ordering its teeth.
//
//   node test/ui/mixed-direction.js
//
// Self-contained: it serves web/static itself and measures where each line's
// glyphs actually start, rather than trusting a class name or a computed style.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);

const peer = { key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Karim El Yaagoubi',
  username: '', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false,
  updated_at: NOW, status: 'online', status_at: NOW };

const message = (id, text, extra = {}) => ({
  peer_key: 'user:1', msg_id: id, sender_key: 'user:1', ts: NOW - 400 + id, text,
  media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  ...extra,
});

// Line one Arabic, line two Latin: with one inline box both lines take the
// Arabic direction and the Latin line starts at the right edge.
const MIXED = message(900, 'النتيجة النهائية للمباراة كانت اثنين مقابل واحد\nOK');
// The mirror case: Latin first, Arabic second.
const MIXED_REVERSED = message(901, 'OK\nالنتيجة النهائية للمباراة كانت اثنين مقابل واحد');
// An ordinary one-line message must keep the layout it has today.
const SINGLE = message(902, 'رسالة قصيرة');
// Two entities that start at the same offset, which used to be emitted close
// after open and could leave an empty styled span behind.
const SAME_START = message(903, 'abcdef', { entities: JSON.stringify([
  { t: 'bold', o: 0, l: 6 }, { t: 'italic', o: 0, l: 3 },
]) });
// One entity ends exactly where the next begins. Emitting the opening tag
// before the closing one at that shared offset leaves an empty styled span,
// which is what "adjacent formatting on empty spans" looked like.
const ADJACENT = message(904, 'abcdef', { entities: JSON.stringify([
  { t: 'bold', o: 0, l: 3 }, { t: 'italic', o: 3, l: 3 },
]) });
// The same two entities the other way round in the array: the shorter one
// first. Without ordering by start then length these cross instead of nesting,
// so this is the row that gives the sort its teeth.
const SHORT_FIRST = message(905, 'abcdef', { entities: JSON.stringify([
  { t: 'italic', o: 0, l: 3 }, { t: 'bold', o: 0, l: 6 },
]) });

const MESSAGES = [MIXED, MIXED_REVERSED, SINGLE, SAME_START, ADJACENT, SHORT_FIRST];
const DIALOGS = [{ peer, dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 905,
  read_outbox: 905, read_inbox: 905, folder: 0, order_ts: MESSAGES[0].ts }, last: MESSAGES[0] }];

function serve() {
  const json = (res, obj) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  return http.createServer((req, res) => {
    const p = new URL(req.url, 'http://127.0.0.1').pathname;
    if (p === '/api/state') return json(res, { state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop',
      self: { id: 5012345678, first_name: 'Bilal', last_name: 'Meskine', username: 'bilalmesk', phone: '', photo_id: 0 } });
    if (p === '/api/dialogs') return json(res, { dialogs: DIALOGS, chat_folders: { filters: [] } });
    if (p === '/api/messages') return json(res, { messages: MESSAGES, peers: { 'user:1': peer }, read_outbox: 999, read_inbox: 999 });
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'x' });
    if (p === '/api/events') { res.writeHead(200, { 'content-type': 'text/event-stream' }); return; }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript'
      : file.endsWith('.html') ? 'text/html' : 'application/octet-stream';
    res.writeHead(200, { 'content-type': type });
    fs.createReadStream(file).pipe(res);
  });
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
    defaultViewport: { width: 1200, height: 900 } });
  const server = serve();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#messages .msg[data-id="900"]');
    await sleep(700);

    // Where each line's glyphs start, measured from the body's own box. A line
    // that reads right-to-left starts within a few pixels of the right edge;
    // one that reads left-to-right starts at the left edge.
    // Where each line starts, measured on the line's first visible character.
    // A range over the whole body returns one rect per bidi run, not per line,
    // so the line starts are read from the characters themselves.
    const lines = (id) => page.evaluate((wanted) => {
      const row = document.querySelector(`#messages .msg[data-id="${wanted}"]`);
      const body = row ? row.querySelector('.body') : null;
      if (!body) return { missing: true };
      const box = body.getBoundingClientRect();
      // Walk the body's text nodes to find the offset of each line's first
      // non-space character.
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      const starts = [];
      let offset = 0;
      let node;
      let atLineStart = true;
      while ((node = walker.nextNode())) {
        const text = node.nodeValue || '';
        for (let i = 0; i < text.length; i += 1) {
          const ch = text[i];
          if (ch === '\n') { atLineStart = true; offset += 1; continue; }
          if (atLineStart && ch.trim() !== '') {
            starts.push({ node, index: i, offset });
            atLineStart = false;
          }
          offset += 1;
        }
      }
      const rects = starts.map((start) => {
        const range = document.createRange();
        range.setStart(start.node, start.index);
        range.setEnd(start.node, Math.min(start.index + 1, (start.node.nodeValue || '').length));
        const r = range.getBoundingClientRect();
        return { left: Math.round(r.left - box.left), right: Math.round(box.right - r.right), width: Math.round(r.width) };
      });
      return {
        display: getComputedStyle(body).display,
        multiline: body.classList.contains('multiline'),
        bidi: getComputedStyle(body).unicodeBidi,
        bodyWidth: Math.round(box.width),
        rects,
      };
    }, id);

    const mixed = await lines(900);
    check('a two-line message renders as two measured lines',
      mixed.rects.length === 2, JSON.stringify(mixed));
    check('the Arabic line starts on the right and the Latin line on the left',
      mixed.rects.length === 2 && mixed.rects[0].right <= 2 && mixed.rects[1].left <= 2,
      JSON.stringify(mixed));
    // The block body this branch first carried turned out to be unnecessary:
    // with `unicode-bidi: plaintext` the inline body already starts each line on
    // its own side, measured above on both orders. The rows stay as a guard.
    const reversed = await lines(901);
    check('and the other way round: Latin first, Arabic second',
      reversed.rects.length === 2 && reversed.rects[0].left <= 2 && reversed.rects[1].right <= 2,
      JSON.stringify(reversed));

    const single = await lines(902);
    check('an ordinary one-line message keeps its inline body',
      single.display === 'inline' && single.multiline === false, JSON.stringify(single));

    // Two entities opening at the same offset must nest rather than cross, and
    // must not leave an empty span carrying a style.
    const nesting = await page.evaluate(() => {
      const row = document.querySelector('#messages .msg[data-id="903"]');
      const body = row ? row.querySelector('.body') : null;
      if (!body) return { missing: true };
      const empty = Array.from(body.querySelectorAll('b, i, u, s, code, span')).filter((el) => el.textContent.trim() === '');
      return {
        html: body.innerHTML,
        text: body.textContent,
        empty: empty.length,
        bold: !!body.querySelector('b'),
        italic: !!body.querySelector('i'),
      };
    });
    check('two entities that start together nest without an empty styled span',
      nesting.empty === 0 && nesting.text === 'abcdef' && nesting.bold && nesting.italic, JSON.stringify(nesting));

    const adjacent = await page.evaluate(() => {
      const row = document.querySelector('#messages .msg[data-id="904"]');
      const body = row ? row.querySelector('.body') : null;
      if (!body) return { missing: true };
      const empty = Array.from(body.querySelectorAll('b, i, u, s, code, span')).filter((el) => el.textContent.trim() === '');
      return { html: body.innerHTML, text: body.textContent, empty: empty.length };
    });
    check('an entity that ends where the next begins leaves no empty styled span',
      adjacent.empty === 0 && adjacent.text === 'abcdef' && /<b>abc<\/b>|<b>abc<\/b><i>def<\/i>/.test(adjacent.html),
      JSON.stringify(adjacent));

    const shortFirst = await page.evaluate(() => {
      const row = document.querySelector('#messages .msg[data-id="905"]');
      const body = row ? row.querySelector('.body') : null;
      if (!body) return { missing: true };
      const empty = Array.from(body.querySelectorAll('b, i, u, s, code, span')).filter((el) => el.textContent.trim() === '');
      return { html: body.innerHTML, text: body.textContent, empty: empty.length };
    });
    check('the longer entity opens first even when it is listed second',
      shortFirst.empty === 0 && shortFirst.html === '<b><i>abc</i>def</b>' && shortFirst.text === 'abcdef',
      JSON.stringify(shortFirst));

    // In an Arabic window the bubble starts on the right, and a short Latin line
    // sits there too: the line follows the bubble, not its own script. Pinned so
    // nobody later "fixes" it toward a left-aligned Latin line.
    const rtl = await page.evaluate(() => {
      LANG = 'ar';
      applyLocale();
      renderMessages();
      const row = document.querySelector('#messages .msg[data-id="900"]');
      const body = row ? row.querySelector('.body') : null;
      if (!body) return { missing: true };
      const box = body.getBoundingClientRect();
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      const starts = [];
      let node;
      let atLineStart = true;
      while ((node = walker.nextNode())) {
        const text = node.nodeValue || '';
        for (let i = 0; i < text.length; i += 1) {
          if (text[i] === '\n') { atLineStart = true; continue; }
          if (atLineStart && text[i].trim() !== '') { starts.push({ node, index: i }); atLineStart = false; }
        }
      }
      const rects = starts.map((start) => {
        const range = document.createRange();
        range.setStart(start.node, start.index);
        range.setEnd(start.node, Math.min(start.index + 1, (start.node.nodeValue || '').length));
        const r = range.getBoundingClientRect();
        return { left: Math.round(r.left - box.left), right: Math.round(box.right - r.right) };
      });
      return { dir: document.documentElement.dir, width: Math.round(box.width), rects };
    });
    await page.evaluate(() => { LANG = 'en'; applyLocale(); renderMessages(); });
    check('in an Arabic window both lines start on the bubble\'s right side',
      rtl.dir === 'rtl' && rtl.rects.length === 2 && rtl.rects[0].right <= 2 &&
      rtl.rects[1].left > rtl.width / 2,
      JSON.stringify(rtl));

    check('no page errors', errors.length === 0, JSON.stringify(errors));
  } catch (err) {
    check('the run reached its end', false, String(err && err.message ? err.message : err));
  } finally {
    await browser.close();
    server.close();
  }
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ' :: ' + r.detail : ''}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
