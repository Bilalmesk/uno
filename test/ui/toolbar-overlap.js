// A message's action toolbar is drawn on the bubble's top edge, so it can sit
// over the message above it. When something inside a message holds focus the row
// keeps the toolbar on screen even with the pointer somewhere else, and a
// toolbar that is drawn is a toolbar that takes the click: the link in the
// message above stops answering the mouse while looking perfectly normal.
//
// That happened for real - a link kept focus after a dialog closed and the next
// link could not be clicked - and it was fixed for links. This asks the same
// question of every other focusable thing a bubble can hold, because the fix is
// three lines of CSS that name one selector and could be narrowed again by
// anyone.
//
//   node test/ui/toolbar-overlap.js
//
// Self-contained: it serves web/static itself and answers the few calls the
// window makes before it draws.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);

const PEER = {
  key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Karim El Yaagoubi', username: 'karim',
  photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: NOW,
};

const LINKED = 'https://example.com/notes';
const LINKED_TEXT = 'the notes are at example.com/notes';
// The span the link covers, worked out rather than counted by hand: Telegram's
// offsets are UTF-16 units and a hand-counted offset is how a fixture ends up
// with no link in it at all.
const LINK_SPAN = 'example.com/notes';
const LINK_START = LINKED_TEXT.indexOf(LINK_SPAN);

// Messages come in pairs: a linked message with a row carrying one kind of
// focusable thing directly under it. That adjacency is the whole subject - a
// toolbar reaches only the message above it - so each kind gets its own pair
// rather than sharing one and measuring geometry instead of the defect.
function linked(id, ts) {
  return {
    peer_key: 'user:1', msg_id: id, sender_key: 'user:1', ts,
    text: LINKED_TEXT, media_kind: '', media_json: '',
    entities: JSON.stringify([{ t: 'texturl', u: LINKED, o: LINK_START, l: LINK_SPAN.length }]),
    out: false, reply_to: 0, edit_ts: 0, reactions: '',
  };
}
function plain(id, ts, text, extra) {
  return {
    peer_key: 'user:1', msg_id: id, sender_key: 'user:1', ts,
    text, media_kind: '', media_json: '', entities: '',
    out: false, reply_to: 0, edit_ts: 0, reactions: '', ...extra,
  };
}

const MESSAGES = [
  linked(401, NOW - 800),
  plain(402, NOW - 790, 'a line with a reaction on it',
    { reactions: JSON.stringify([{ emoji: '👍', count: 2, chosen: false }]) }),
  linked(403, NOW - 700),
  plain(404, NOW - 690, 'the hidden part',
    { entities: JSON.stringify([{ t: 'spoiler', o: 4, l: 6 }]) }),
  linked(405, NOW - 600),
  // A video's play control is a real button in the bubble, and the one
  // focusable thing here that is not text at all.
  {
    peer_key: 'user:1', msg_id: 406, sender_key: 'user:1', ts: NOW - 590,
    text: '', media_kind: 'video', media_json: JSON.stringify({ duration: 12, w: 320, h: 180, size: 1024 }),
    entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  linked(407, NOW - 500),
  plain(408, NOW - 490, 'another line, also with a reaction',
    { reactions: JSON.stringify([{ emoji: '🔥', count: 1, chosen: false }]) }),
];

// Each kind of thing a bubble can hold that takes keyboard focus, and the row
// it lives in. The row below 401 is the one whose toolbar can reach 401.
const KINDS = [
  { name: 'a reaction pill', row: 402, selector: '.bubble button.reaction' },
  { name: 'a spoiler', row: 404, selector: '.bubble .spoiler' },
  { name: 'a video control', row: 406, selector: '.bubble button.play.video' },
  { name: 'a reaction pill two rows down', row: 408, selector: '.bubble button.reaction' },
];

function serve() {
  const streams = [];
  const json = (res, obj) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (p === '/api/state') {
      return json(res, {
        state: 'ready', has_api_id: true, configured: true,
        self: { id: 5012345678, first_name: 'Bilal', last_name: '', username: 'bilalmesk', phone: '', photo_id: 0 },
      });
    }
    if (p === '/api/dialogs') {
      return json(res, {
        dialogs: [{
          peer: PEER,
          dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 404, read_outbox: 404, read_inbox: 404, folder: 0, order_ts: NOW },
          last: MESSAGES[0],
        }],
        chat_folders: { filters: [] },
      });
    }
    if (p === '/api/messages') {
      return json(res, { messages: MESSAGES, peers: { 'user:1': PEER }, read_outbox: 404, read_inbox: 404 });
    }
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'x' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      streams.push(res);
      return;
    }
    if (req.method === 'POST') { req.on('data', () => {}); req.on('end', () => json(res, { ok: true })); return; }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
  server.on('close', () => streams.forEach((s) => s.end()));
  return { server };
}

async function showRow(page, id) {
  await page.evaluate((rowID) => {
    const row = document.querySelector(`.msg[data-id="${rowID}"]`);
    if (row) row.scrollIntoView({ block: 'center' });
  }, id);
  await sleep(150);
}

// reachability focuses the thing in the lower row and then asks, of every point
// across the link's own box, which element is on top. A link that is half
// covered is a link a person misses half the time, so the answer is a fraction
// and not a yes.
async function reachability(page, row, selector) {
  return page.evaluate((rowID, sel) => {
    const link = document.querySelector(`.msg[data-id="${rowID - 1}"] .bubble a`);
    if (!link) return { error: `the message above ${rowID} has no link to aim at` };
    const holder = document.querySelector(`.msg[data-id="${rowID}"]`);
    const target = holder ? (sel === ':row' ? holder : holder.querySelector(sel)) : null;
    if (target && sel === ':row') target.tabIndex = -1;
    if (!target) return { error: `no ${sel} in row ${rowID}` };
    target.focus({ preventScroll: true });
    const box = link.getBoundingClientRect();
    let reachable = 0;
    let total = 0;
    let coveredBy = '';
    // What matters is which thing is in the way: a toolbar taking the click is
    // this harness's subject, while the next bubble's own edge clipping a
    // couple of pixels of a link's box is a different question about geometry
    // and would be there on any branch.
    let toolbarCovered = 0;
    let otherCovered = 0;
    for (let ix = 0; ix <= 8; ix += 1) {
      for (let iy = 0; iy <= 4; iy += 1) {
        const x = box.left + (box.width * ix) / 8;
        const y = box.top + (box.height * iy) / 4;
        if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
        total += 1;
        const top = document.elementFromPoint(x, y);
        if (top && (top === link || link.contains(top))) {
          reachable += 1;
        } else {
          if (top && top.closest('.msg-actions')) toolbarCovered += 1;
          else otherCovered += 1;
          if (top && !coveredBy) {
            coveredBy = top.tagName.toLowerCase() +
              (typeof top.className === 'string' && top.className.trim() ? '.' + top.className.trim().split(/\s+/).join('.') : '');
          }
        }
      }
    }
    const pill = holder.querySelector('.msg-actions');
    const style = pill ? getComputedStyle(pill) : null;
    const focused = document.activeElement === target || (target.contains && target.contains(document.activeElement));
    return {
      reachable, total, coveredBy, toolbarCovered, otherCovered,
      fraction: total ? reachable / total : 0,
      toolbarDrawn: Boolean(style && style.display !== 'none' && style.opacity !== '0'),
      toolbarPointer: style ? style.pointerEvents : null,
      focused,
      rowFocused: holder.matches(':focus-within'),
      rowSelfFocused: document.activeElement === holder,
    };
  }, row, selector);
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--window-size=1100,700'],
    defaultViewport: { width: 1100, height: 700 },
  });
  const app = serve();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForSelector('.msg[data-id="401"] .bubble a', { timeout: 15000 });
    await sleep(500);

    // 0. The case is real: the toolbar of the row below really does reach the
    // link above it when nothing is done to stop it. Measured by taking the
    // pointer away and letting the row keep the toolbar, which is the state a
    // focused control leaves behind.
    await showRow(page, 401);
    const baseline = await page.evaluate(() => {
      const link = document.querySelector('.msg[data-id="401"] .bubble a');
      const box = link.getBoundingClientRect();
      const row = document.querySelector('.msg[data-id="402"]');
      const pill = row.querySelector('.msg-actions');
      // Force the state the CSS fix prevents, so the geometry is measured rather
      // than assumed: the toolbar shown and taking the pointer.
      pill.style.display = 'flex';
      pill.style.opacity = '1';
      pill.style.pointerEvents = 'auto';
      const rect = pill.getBoundingClientRect();
      const overlaps = rect.top < box.bottom && rect.bottom > box.top;
      const reaches = rect.left < box.right && rect.right > box.left;
      pill.style.removeProperty('display');
      pill.style.removeProperty('opacity');
      pill.style.removeProperty('pointer-events');
      return { pillTop: Math.round(rect.top), pillBottom: Math.round(rect.bottom), linkTop: Math.round(box.top), linkBottom: Math.round(box.bottom), overlaps, reaches };
    });
    check('the toolbar of the row below reaches the message above it',
      baseline.overlaps && baseline.reaches, JSON.stringify(baseline));

    // 1. Nothing focused: the link answers the mouse.
    await page.evaluate(() => document.activeElement?.blur());
    await showRow(page, 401);
    const idle = await page.evaluate(() => {
      const link = document.querySelector('.msg[data-id="401"] .bubble a');
      const box = link.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return { hit: Boolean(top && (top === link || link.contains(top))), by: top ? top.tagName.toLowerCase() : null };
    });
    check('an untouched conversation leaves the link clickable', idle.hit, JSON.stringify(idle));

    // 2. Every other kind of focusable thing: the link must still answer.
    for (const kind of KINDS) {
      const found = await page.evaluate((rowID, sel) => Boolean(document.querySelector(`.msg[data-id="${rowID}"] ${sel}`)), kind.row, kind.selector);
      if (!found) {
        check(`${kind.name} is in the fixture`, false, `nothing matched ${kind.selector} in row ${kind.row}`);
        continue;
      }
      await showRow(page, kind.row - 1);
      const state = await reachability(page, kind.row, kind.selector);
      check(`${kind.name} does not take the click from the message above`,
        state.toolbarCovered === 0,
        `${state.toolbarCovered} of ${state.total} points covered by the toolbar` +
        `${state.coveredBy ? ' (topmost was ' + state.coveredBy + ')' : ''}, reachable ${state.reachable}/${state.total}, ` +
        `toolbar drawn ${state.toolbarDrawn}, pointer-events ${state.toolbarPointer}`);
      await page.evaluate(() => document.activeElement?.blur());
      await sleep(100);
    }

    // 2b. A selection/menu restore can focus the message row itself, not
    // a descendant. Match the app's row.tabIndex=-1 and row.focus sequence.
    await showRow(page, 401);
    await page.mouse.move(2, 2);
    const rowFocus = await reachability(page, 402, ':row');
    check('row-self focus does not take the click from the message above',
      rowFocus.rowSelfFocused && rowFocus.rowFocused && rowFocus.toolbarCovered === 0 &&
      rowFocus.toolbarPointer === 'none',
      JSON.stringify(rowFocus));
    await page.evaluate(() => document.activeElement?.blur());

    // 3. A link holding focus, which is the case that was fixed: kept as a guard
    // so the three lines that fixed it cannot be narrowed away silently.
    const linkFocus = await page.evaluate(() => {
      const link = document.querySelector('.msg[data-id="401"] .bubble a');
      link.focus({ preventScroll: true });
      const row = document.querySelector('.msg[data-id="401"]');
      const pill = row.querySelector('.msg-actions');
      const style = pill ? getComputedStyle(pill) : null;
      return { focused: document.activeElement === link, pointer: style ? style.pointerEvents : null, opacity: style ? style.opacity : null };
    });
    check('a focused link keeps its own row\'s toolbar out of the pointer',
      linkFocus.focused && (linkFocus.pointer === 'none' || linkFocus.opacity === '0'),
      JSON.stringify(linkFocus));
    await page.evaluate(() => document.activeElement?.blur());

    // 4. The other side of the same rule: a keyboard user who has tabbed into the
    // toolbar is working the actions, so the toolbar must stay visible and
    // clickable. This is the case a lazy `:focus-within` on the row would break,
    // and the reason the rule names where the focus is rather than that there is
    // some.
    const toolbarFocus = await page.evaluate(() => {
      const row = document.querySelector('.msg[data-id="402"]');
      const pill = row.querySelector('.msg-actions');
      const button = pill ? pill.querySelector('button') : null;
      if (!button) return { error: 'the row has no toolbar button' };
      // Hover is what draws the toolbar, and the pointer is then taken away, so
      // the state measured is the keyboard's alone.
      return { has: true };
    });
    if (toolbarFocus.error) {
      check('a keyboard user can work the toolbar', false, toolbarFocus.error);
    } else {
      await showRow(page, 402);
      const row = await page.$('.msg[data-id="402"]');
      const box = await row.boundingBox();
      await page.mouse.move(box.x + 20, box.y + 10);
      await sleep(150);
      const button = await page.$('.msg[data-id="402"] .msg-actions button');
      await button.focus();
      await page.mouse.move(2, 2);
      await sleep(200);
      const state = await page.evaluate(() => {
        const row = document.querySelector('.msg[data-id="402"]');
        const pill = row.querySelector('.msg-actions');
        const style = getComputedStyle(pill);
        const button = pill.querySelector('button');
        const rect = button.getBoundingClientRect();
        const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return {
          focused: pill.contains(document.activeElement),
          display: style.display, opacity: style.opacity, pointer: style.pointerEvents,
          buttonHit: Boolean(top && (top === button || button.contains(top))),
          buttonInView: rect.width > 0 && rect.height > 0,
        };
      });
      check('a keyboard user can work the toolbar',
        state.focused && state.display !== 'none' && state.opacity !== '0' &&
          state.pointer !== 'none' && state.buttonHit && state.buttonInView,
        JSON.stringify(state));
      await page.evaluate(() => document.activeElement?.blur());
      await page.mouse.move(2, 2);
      await sleep(150);
    }

    check('no uncaught page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
    await page.close();
  } catch (err) {
    check('the harness itself completed', false, String(err && err.message || err).slice(0, 300));
  } finally {
    await browser.close();
    app.server.close();
  }

  let bad = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  [' + r.detail + ']' : ''}`);
    if (!r.ok) bad++;
  }
  process.exit(bad ? 1 : 0);
})().catch((err) => { console.error(err); process.exitCode = 1; });
