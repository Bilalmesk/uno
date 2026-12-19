// Ctrl+K searches the local cache. Two things were missing from it that every
// other menu in the window already has: a way to narrow the results by what
// they carry, and a way to walk them with the arrow keys. The rows only had
// click handlers, so the keyboard could Tab through them one at a time with no
// sense of where it was, or press the Menu key and get nothing.
//
// `SearchHit` already carries media_kind, so the filters here narrow rows the
// palette already has: no new endpoint, no extra request. The core caps a
// search at 40 rows, so a filter narrows the newest 40 matches, and the palette
// says that instead of presenting a narrowed list as the whole answer.
//
//   node test/ui/search-filters.js
//
// Self-contained: it serves web/static itself, so no Python stub and no fixed
// port.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PEER = {
  key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Karim El Yaagoubi',
  username: 'karimel', photo_id: 0, photo_dc: 0, bot: false, self: false,
  verified: false, updated_at: 0, status: 'online', status_at: 0,
};

const PEER2 = {
  key: 'user:2', kind: 'user', id: 2, access_hash: 0, title: 'Hamza Amrani',
  username: 'hamza', photo_id: 0, photo_dc: 0, bot: false, self: false,
  verified: false, updated_at: 0, status: 'online', status_at: 0,
};

// Five cached matches, one per shape the filters claim to separate.
const HITS = [
  { peer_key: 'user:1', msg_id: 701, sender_key: 'user:1', ts: 1700000701, title: 'Karim El Yaagoubi', text: 'match: the plain text one', media_kind: '', out: false, reply_to: 0, edit_ts: 0 },
  { peer_key: 'user:1', msg_id: 702, sender_key: 'user:1', ts: 1700000702, title: 'Karim El Yaagoubi', text: 'match: a photo of the build', media_kind: 'photo', out: false, reply_to: 0, edit_ts: 0 },
  { peer_key: 'user:1', msg_id: 703, sender_key: 'user:1', ts: 1700000703, title: 'Karim El Yaagoubi', text: 'match: another photo', media_kind: 'photo', out: false, reply_to: 0, edit_ts: 0 },
  { peer_key: 'user:1', msg_id: 704, sender_key: 'user:1', ts: 1700000704, title: 'Karim El Yaagoubi', text: 'match: a video', media_kind: 'video', out: false, reply_to: 0, edit_ts: 0 },
  { peer_key: 'user:1', msg_id: 705, sender_key: 'user:1', ts: 1700000705, title: 'Karim El Yaagoubi', text: 'match: a document', media_kind: 'file', out: false, reply_to: 0, edit_ts: 0 },
];

function dayStartSeconds() {
  const now = new Date();
  return Math.floor(new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000);
}

const LONG_QUERY = 'long cached list';
const LONG_HITS = Array.from({length: 40}, (_, i) => ({
  ...HITS[0], msg_id: 801 + i, ts: dayStartSeconds() + i, text: 'Synthetic long result ' + (i + 1),
}));

// Identity cases the sender row has to get right: a group member the page has
// no peer for, and two people who share a display name. Both used to end up
// attributed to the chat or to each other.
const IDENTITY_QUERY = 'identity cases';
const EMPTY_QUERY = 'nothing matches this at all';
const GROUP = { key: 'chat:9', kind: 'group', id: 9, access_hash: 0, title: 'Team Chat', photo_id: 0, photo_dc: 0 };
const PEER3 = { ...PEER2, key: 'user:3', id: 3, title: 'Hamza Amrani', username: 'hamza_a' };
const PEER4 = { ...PEER2, key: 'user:4', id: 4, title: 'Hamza Amrani', username: '' };
const IDENTITY_HITS = [
  // A member with no peer object: the key still says which account it was.
  { peer_key: 'chat:9', msg_id: 951, ts: dayStartSeconds() + 1, sender_key: 'user:4242', title: 'Team Chat', text: 'identity: a member nobody loaded', media_kind: '', out: false, reply_to: 0, edit_ts: 0 },
  // Two senders with one display name, one with a username and one without.
  { peer_key: 'chat:9', msg_id: 952, ts: dayStartSeconds() + 2, sender_key: 'user:3', title: 'Team Chat', text: 'identity: the first Hamza', media_kind: '', out: false, reply_to: 0, edit_ts: 0 },
  { peer_key: 'chat:9', msg_id: 953, ts: dayStartSeconds() + 3, sender_key: 'user:4', title: 'Team Chat', text: 'identity: the second Hamza', media_kind: '', out: false, reply_to: 0, edit_ts: 0 },
  // The chat's own voice: no sender line, because the chat is the sender.
  { peer_key: 'chat:9', msg_id: 954, ts: dayStartSeconds() + 4, sender_key: 'chat:9', title: 'Team Chat', text: 'identity: the channel itself', media_kind: '', out: false, reply_to: 0, edit_ts: 0 },
];

// Sender and date narrowing need matches from more than one person, spread over
// time. The timestamps are worked out per request so "Today" means today
// whenever this file runs, not the day it was written.
const MIXED_QUERY = 'mixed senders';
function mixedHits() {
  const today = dayStartSeconds();
  const hit = (msg_id, sender_key, ts, text, out) => ({
    peer_key: 'user:1', msg_id, sender_key, ts, title: 'Karim El Yaagoubi',
    text, media_kind: '', out, reply_to: 0, edit_ts: 0,
  });
  return [
    hit(901, 'user:1', today + 5, 'match: karim today', false),
    hit(902, 'user:2', today + 4, 'match: hamza today', false),
    hit(903, 'user:2', today - 3 * 86400, 'match: hamza three days ago', false),
    hit(904, 'user:1', today - 40 * 86400, 'match: mine forty days ago', true),
  ];
}

const MESSAGES = [{
  peer_key: 'user:1', msg_id: 701, sender_key: 'user:1', ts: 1700000701,
  text: 'the chat as it loads', media_kind: '', media_json: '', entities: '',
  out: false, reply_to: 0, edit_ts: 0, reactions: '',
}];

function serve() {
  const seen = { around: [], search: [] };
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
        state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop',
        self: { id: 5012345678, first_name: 'Bilal', last_name: '', username: 'Bilalmesk', phone: '', photo_id: 0 },
      });
    }
    if (p === '/api/dialogs') {
      return json(res, {
        dialogs: [{
          peer: PEER,
          dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 701, read_outbox: 701, read_inbox: 701, folder: 0, order_ts: 1700000701 },
          last: MESSAGES[0],
        }, {
          // The forward picker offers every chat except the open one, so a
          // second chat is needed to prove the filter row leaves rather than
          // sitting over a list it cannot apply.
          peer: PEER2,
          dialog: { peer_key: 'user:2', pinned: false, unread: 1, top_message: 711, read_outbox: 0, read_inbox: 0, folder: 0, order_ts: 1700000711 },
          last: { peer_key: 'user:2', msg_id: 711, sender_key: 'user:2', ts: 1700000711, text: 'the other chat', media_kind: '', media_json: '', out: false, reply_to: 0, edit_ts: 0 },
        }],
      });
    }
    if (p === '/api/messages') {
      const around = url.searchParams.get('around');
      if (around) seen.around.push(around);
      return json(res, { messages: MESSAGES, peers: { 'user:1': PEER, 'user:2': PEER2, 'user:3': PEER3, 'user:4': PEER4 }, read_outbox: 701, read_inbox: 701 });
    }
    if (p === '/api/search') {
      seen.search.push(url.searchParams.get('q'));
      const q = url.searchParams.get('q');
      return json(res, { hits: q === LONG_QUERY ? LONG_HITS
        : q === MIXED_QUERY ? mixedHits()
        : q === IDENTITY_QUERY ? IDENTITY_HITS
        : q === EMPTY_QUERY ? [] : HITS });
    }
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'This app uses the Telegram API.' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      return;
    }
    if (req.method === 'POST') {
      req.on('data', () => {});
      req.on('end', () => json(res, { ok: true }));
      return;
    }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      return res.end();
    }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
  return { server, seen };
}

const snapshot = (page) => page.evaluate(() => ({
  chips: [...document.querySelectorAll('#palette-filters .palette-chip')].map((c) => c.dataset.filter),
  chipsHidden: document.querySelector('#palette-filters').hidden,
  pressed: [...document.querySelectorAll('#palette-filters .palette-chip[aria-pressed="true"]')].map((c) => c.dataset.filter),
  hits: [...document.querySelectorAll('#palette-results .hit')].map((h) => h.dataset.message),
  count: document.querySelector('#palette-count').textContent,
  activeId: document.activeElement.getAttribute('data-message') || document.activeElement.id,
  activeFilter: document.activeElement.dataset.filter || null,
  senders: [...document.querySelectorAll('#palette-senders .palette-chip')].map((c) => c.dataset.sender),
  senderNames: [...document.querySelectorAll('#palette-senders .palette-chip')].map((c) => c.textContent.trim()),
  sendersHidden: document.querySelector('#palette-senders').hidden,
  senderPressed: [...document.querySelectorAll('#palette-senders .palette-chip[aria-pressed="true"]')].map((c) => c.dataset.sender),
  meta: Object.fromEntries([...document.querySelectorAll('#palette-results .hit')].map((h) =>
    [h.dataset.message, h.querySelector('.hit-meta')?.textContent || ''])),
  titles: Object.fromEntries([...document.querySelectorAll('#palette-results .hit')].map((h) =>
    [h.dataset.message, h.querySelector('.hit-title')?.textContent || ''])),
  windows: [...document.querySelectorAll('#palette-dates .palette-chip')].map((c) => c.dataset.window),
  datesHidden: document.querySelector('#palette-dates').hidden,
  windowPressed: [...document.querySelectorAll('#palette-dates .palette-chip[aria-pressed="true"]')].map((c) => c.dataset.window),
}));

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
  const errors = [];
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/avatar|404/.test(m.text())) errors.push(m.text()); });
    await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForSelector('.msg', { timeout: 8000 });
    await sleep(300);

    await page.keyboard.down('Control');
    await page.keyboard.press('k');
    await page.keyboard.up('Control');
    await page.waitForFunction(() => !document.querySelector('#overlay').hidden);
    await page.type('#palette-input', 'match');
    await page.waitForSelector('#palette-results .hit', { timeout: 6000 });
    await sleep(250);

    // 1. The filter row is there, and it starts on everything.
    const all = await snapshot(page);
    check('the palette offers attachment filters',
      !all.chipsHidden && all.chips.join(',') === 'all,photo,video,audio,file,link', all.chips.join(','));
    check('the results are counted', /5/.test(all.count) && /All/.test(all.count), all.count);
    check('All is the pressed filter', all.pressed.join(',') === 'all', all.pressed.join(','));

    // 1b. The chip row is painted above the rows it narrows, even though the
    //     markup writes it after them so Tab from the field reaches a result.
    //     Paint and tab order are separate promises; both are kept on purpose.
    const paint = await page.evaluate(() => {
      const top = (sel) => document.querySelector(sel).getBoundingClientRect().top;
      return {
        field: top('.palette-field'), chips: top('#palette-filters'),
        count: top('#palette-count'), results: top('#palette-results'),
      };
    });
    check('the filters are painted above the results they narrow',
      paint.field < paint.chips && paint.chips < paint.count && paint.count < paint.results,
      `field=${paint.field} chips=${paint.chips} count=${paint.count} results=${paint.results}`);

    // 2. A filter narrows the rows the palette already has.
    await page.click('#palette-filters [data-filter="photo"]');
    await sleep(250);
    const photos = await snapshot(page);
    check('Photos leaves only the photo matches', photos.hits.join(',') === '702,703', photos.hits.join(','));
    check('the pressed filter is announced to assistive technology',
      photos.pressed.join(',') === 'photo', photos.pressed.join(','));
    check('the count follows the filter', /2/.test(photos.count) && /Photos/.test(photos.count), photos.count);

    await page.click('#palette-filters [data-filter="file"]');
    await sleep(250);
    const files = await snapshot(page);
    check('Files leaves only the document match', files.hits.join(',') === '705', files.hits.join(','));

    await page.click('#palette-filters [data-filter="audio"]');
    await sleep(250);
    const none = await snapshot(page);
    check('a filter with nothing to show says so without losing the query',
      none.hits.length === 0 && await page.$eval('#palette-input', (el) => el.value) === 'match' &&
      await page.$('#palette-results .hit-empty') !== null,
      `hits=${none.hits.length} empty=${await page.$eval('#palette-results .hit-empty', (el) => el.textContent) || 'none'}`);
    await page.click('#palette-filters [data-filter="all"]');
    await sleep(250);

    // 3. Keyboard entry. Tab from the field has to reach the first result, not
    //    the filter row painted above it, and the chips must stay reachable.
    await page.focus('#palette-input');
    await page.keyboard.press('Tab');
    await sleep(150);
    const tabbed = await snapshot(page);
    check('Tab from the field enters the first result, not the filter row',
      tabbed.activeId === tabbed.hits[0], `active=${tabbed.activeId}, first hit=${tabbed.hits[0]}`);
    await page.evaluate(() => {
      const rows = document.querySelectorAll('#palette-results .hit');
      rows[rows.length - 1].focus();
    });
    await page.keyboard.press('Tab');
    await sleep(150);
    const pastRows = await snapshot(page);
    check('the filter chips are still a tab stop after the results',
      pastRows.activeFilter !== null, `active=${pastRows.activeFilter || pastRows.activeId}`);

    // Arrow keys walk the results. Before this the only way in was Tab,
    // with nothing on screen saying where the keyboard stood.
    await page.focus('#palette-input');
    await page.keyboard.press('ArrowDown');
    await sleep(150);
    const first = await snapshot(page);
    check('ArrowDown from the field enters the first result',
      first.activeId === first.hits[0], `active=${first.activeId}, first hit=${first.hits[0]}`);
    await page.keyboard.press('ArrowDown');
    await sleep(150);
    const second = await snapshot(page);
    check('ArrowDown moves to the next result',
      second.activeId === second.hits[1], `active=${second.activeId}`);
    await page.keyboard.press('ArrowUp');
    await sleep(150);
    check('ArrowUp moves back', (await snapshot(page)).activeId === second.hits[0]);
    await page.keyboard.press('ArrowUp');
    await sleep(150);
    check('ArrowUp from the first result returns to the field',
      (await snapshot(page)).activeId === 'palette-input', (await snapshot(page)).activeId);
    // Text editing stays native until focus moves into the result list.
    const setCaret = () => page.$eval('#palette-input', input => {
      input.focus();
      input.setSelectionRange(2, 2);
    });
    const textSelection = () => page.$eval('#palette-input', input => ({
      focused: document.activeElement === input, start: input.selectionStart, end: input.selectionEnd,
    }));
    await setCaret();
    await page.keyboard.press('Home');
    let selection = await textSelection();
    check('Home in the query moves the caret without leaving the field',
      selection.focused && selection.start === 0 && selection.end === 0, JSON.stringify(selection));
    await setCaret();
    await page.keyboard.press('End');
    selection = await textSelection();
    check('End in the query moves the caret without leaving the field',
      selection.focused && selection.start === 5 && selection.end === 5, JSON.stringify(selection));
    await setCaret();
    await page.keyboard.down('Shift');
    await page.keyboard.press('End');
    await page.keyboard.up('Shift');
    selection = await textSelection();
    check('Shift+End in the query keeps native text selection',
      selection.focused && selection.start === 2 && selection.end === 5, JSON.stringify(selection));
    await page.focus('#palette-input');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('End');
    await sleep(150);
    const last = await snapshot(page);
    check('End from a result jumps to the last result', last.activeId === last.hits[last.hits.length - 1], `active=${last.activeId}`);
    await page.keyboard.press('Home');
    await sleep(150);
    check('Home from a result jumps to the first result', (await snapshot(page)).activeId === first.hits[0]);

    // 4. The rows are still real buttons: Enter on the focused one navigates.
    await page.keyboard.press('ArrowDown');
    await sleep(150);
    await page.keyboard.press('Enter');
    await sleep(700);
    check('Enter on the focused result opens that message',
      app.seen.around.length > 0 && await page.$eval('#overlay', (el) => el.hidden) === true,
      `around=${app.seen.around.join(',') || 'none'}`);

    // 5. The forward picker shares this overlay. An attachment filter means
    //    nothing over a list of chats, so it has to leave.
    await page.evaluate(() => startForward(701));
    await sleep(300);
    const forward = await snapshot(page);
    check('the forward picker hides the attachment filters',
      forward.chipsHidden && forward.chips.length === 0 && forward.hits.length > 0 &&
      forward.sendersHidden && forward.datesHidden,
      `hidden=${forward.chipsHidden} chips=${forward.chips.length} hits=${forward.hits.length} senders=${forward.sendersHidden} dates=${forward.datesHidden}`);
    await page.evaluate(() => closeOverlays());

    // 6. Reopening search starts clean: a filter left over from the last query
    //    must not silently narrow the next one.
    await page.keyboard.down('Control');
    await page.keyboard.press('k');
    await page.keyboard.up('Control');
    await sleep(250);
    await page.type('#palette-input', 'match');
    await page.waitForSelector('#palette-results .hit', { timeout: 6000 });
    await sleep(250);
    const reopened = await snapshot(page);
    check('reopening search resets the filter to All',
      reopened.pressed.join(',') === 'all' && reopened.hits.length === 5,
      `pressed=${reopened.pressed.join(',')} hits=${reopened.hits.join(',')}`);

    await page.focus('#palette-input');
    await page.keyboard.down('Control');
    await page.keyboard.press('a');
    await page.keyboard.up('Control');
    await page.type('#palette-input', LONG_QUERY);
    await page.waitForSelector('#palette-results [data-message="840"]');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('End');
    const focusedPosition = () => page.evaluate(() => {
      const list = document.querySelector('#palette-results');
      const item = document.activeElement;
      const row = item.getBoundingClientRect(), view = list.getBoundingClientRect();
      return {
        id: item.dataset.message, scroll: list.scrollTop,
        inside: row.top >= view.top - 1 && row.bottom <= view.bottom + 1,
      };
    });
    const farEnd = await focusedPosition();
    check('End scrolls the focused last match into view',
      farEnd.id === '840' && farEnd.scroll > 0 && farEnd.inside, JSON.stringify(farEnd));
    await page.keyboard.press('Home');
    const farStart = await focusedPosition();
    check('Home brings the focused first match back into view',
      farStart.id === '801' && farStart.scroll < farEnd.scroll && farStart.inside, JSON.stringify(farStart));

    // 7. Sender and date narrowing. Both narrow the rows the palette already
    //    has, and both are built from what is actually in the window: a sender
    //    chip is never offered for someone with no row left, and one sender is
    //    not a choice so the row stays away.
    await page.focus('#palette-input');
    await page.keyboard.down('Control');
    await page.keyboard.press('a');
    await page.keyboard.up('Control');
    await page.type('#palette-input', 'match');
    await page.waitForSelector('#palette-results [data-message="701"]');
    await sleep(250);
    const oneSender = await snapshot(page);
    check('one sender in the window offers no sender row',
      oneSender.sendersHidden && oneSender.senders.length === 0,
      `hidden=${oneSender.sendersHidden} senders=${oneSender.senders.join(',')}`);
    check('the date row is there and starts on any time',
      !oneSender.datesHidden && oneSender.windows.join(',') === '0,1,7,30' &&
      oneSender.windowPressed.join(',') === '0',
      `windows=${oneSender.windows.join(',')} pressed=${oneSender.windowPressed.join(',')}`);

    await page.focus('#palette-input');
    await page.keyboard.down('Control');
    await page.keyboard.press('a');
    await page.keyboard.up('Control');
    await page.type('#palette-input', MIXED_QUERY);
    await page.waitForSelector('#palette-results [data-message="901"]');
    await sleep(250);
    const mixed = await snapshot(page);
    check('every sender in the window gets a chip, named',
      !mixed.sendersHidden && mixed.senders.slice().sort().join(',') === 'me,user:1,user:2' &&
      mixed.senderNames.some((n) => n.startsWith('Hamza Amrani')) &&
      mixed.senderNames.some((n) => n.startsWith('You')),
      `senders=${mixed.senders.join(',')} names=${mixed.senderNames.join('|')}`);

    check('a match from someone other than the chat says From them, the chat\u2019s own sender does not',
      mixed.meta['902'] === 'From Hamza Amrani' && mixed.meta['901'] === '', JSON.stringify(mixed.meta));

    await page.click('#palette-senders [data-sender="user:2"]');
    await sleep(250);
    const bySender = await snapshot(page);
    check('a sender chip leaves only that sender\u2019s matches',
      bySender.hits.join(',') === '902,903', bySender.hits.join(','));
    check('the chosen sender is pressed and named in the count',
      bySender.senderPressed.join(',') === 'user:2' && /Hamza Amrani/.test(bySender.count), bySender.count);

    await page.click('#palette-dates [data-window="1"]');
    await sleep(250);
    const today = await snapshot(page);
    check('Today narrows the same matches to today', today.hits.join(',') === '902', today.hits.join(','));
    check('the count says which window it narrowed to', /Today/.test(today.count), today.count);
    await page.click('#palette-dates [data-window="7"]');
    await sleep(250);
    check('a week keeps today and three days ago',
      (await snapshot(page)).hits.join(',') === '902,903');

    await page.click('#palette-dates [data-window="0"]');
    await sleep(250);
    await page.click('#palette-senders [data-sender="me"]');
    await sleep(250);
    const mine = await snapshot(page);
    check('the sender row keeps its other names while one is chosen',
      mine.senders.slice().sort().join(',') === 'me,user:1,user:2', mine.senders.join(','));
    check('your own messages are one sender, not the chat title',
      mine.senderPressed.join(',') === 'me' && /You/.test(mine.count) &&
      mine.hits.join(',') === '904', `pressed=${mine.senderPressed.join(',')} hits=${mine.hits.join(',')} count=${mine.count}`);

    await page.click('#palette-dates [data-window="1"]');
    await sleep(250);
    const noneLeft = await snapshot(page);
    check('a sender and a window with nothing between them says so',
      noneLeft.hits.length === 0 && await page.$('#palette-results .hit-empty') !== null,
      `hits=${noneLeft.hits.length}`);
    check('a chosen sender whose rows are gone can still be taken back',
      noneLeft.senders.includes('me'), noneLeft.senders.join(','));

    // 8. Reopening search starts clean again: neither the sender nor the
    //    window may carry over into the next query.
    await page.keyboard.press('Escape');
    await sleep(200);
    await page.keyboard.down('Control');
    await page.keyboard.press('k');
    await page.keyboard.up('Control');
    await sleep(250);
    await page.type('#palette-input', MIXED_QUERY);
    await page.waitForSelector('#palette-results [data-message="901"]');
    await sleep(250);
    const fresh = await snapshot(page);
    check('reopening search resets the sender and the window',
      fresh.senderPressed.length === 0 && fresh.windowPressed.join(',') === '0' &&
      fresh.hits.length === 4,
      `sender=${fresh.senderPressed.join(',')} window=${fresh.windowPressed.join(',')} hits=${fresh.hits.join(',')}`);

    // 9. The scope note stays in the palette itself, not only in PARITY: a
    //    narrowed list over the capped window says so next to the count.
    await page.focus('#palette-input');
    await page.keyboard.down('Control');
    await page.keyboard.press('a');
    await page.keyboard.up('Control');
    await page.type('#palette-input', LONG_QUERY);
    await page.waitForSelector('#palette-results [data-message="801"]');
    await page.click('#palette-dates [data-window="7"]');
    await sleep(250);
    const capped = await snapshot(page);
    check('a narrowed list over the capped window still says so in the palette',
      capped.hits.length === 40 && /Filtered from the newest cached matches only\./.test(capped.count),
      `${capped.hits.length} hits, count=${capped.count}`);

    // 10. Sender identity. The chat is never the sender: a member nobody
    //     loaded keeps its account id, two people with one display name are
    //     told apart by username or by id, and the row says which is which.
    await page.focus('#palette-input');
    await page.keyboard.down('Control');
    await page.keyboard.press('a');
    await page.keyboard.up('Control');
    await page.type('#palette-input', IDENTITY_QUERY);
    await page.waitForSelector('#palette-results [data-message="951"]');
    await page.click('#palette-dates [data-window="0"]');
    await sleep(250);
    const ids = await snapshot(page);
    check('a sender nobody loaded is named by its account id, never by the chat',
      ids.senders.includes('user:4242') &&
      ids.senderNames.some((n) => n.startsWith('User 4242')) &&
      !ids.senderNames.some((n) => n.startsWith('Team Chat')),
      `senders=${ids.senders.join(',')} names=${ids.senderNames.join('|')}`);
    check('the row keeps the chat as the title and puts the sender on a From line',
      ids.titles['951'] === 'Team Chat' && ids.meta['951'] === 'From User 4242',
      `title=${ids.titles['951']} meta=${ids.meta['951']}`);
    check('a chat that speaks for itself carries no From line', ids.meta['954'] === '', ids.meta['954']);
    check('two people with one display name are told apart by username and by id',
      ids.senderNames.some((n) => n.startsWith('Hamza Amrani @hamza_a')) &&
      ids.senderNames.some((n) => n.startsWith('Hamza Amrani #4')) &&
      ids.meta['952'] === 'From Hamza Amrani @hamza_a' && ids.meta['953'] === 'From Hamza Amrani #4',
      `names=${ids.senderNames.join('|')} meta=${ids.meta['952']} | ${ids.meta['953']}`);

    // 11. A filter that hides every match must not hide itself. Choosing a
    //     sender, then changing the query to matches from other people, has to
    //     leave the chip on screen and name it in the count, or the results
    //     look empty with no way to find out why.
    await page.focus('#palette-input');
    await page.keyboard.down('Control');
    await page.keyboard.press('a');
    await page.keyboard.up('Control');
    await page.type('#palette-input', MIXED_QUERY);
    await page.waitForSelector('#palette-results [data-message="901"]');
    await page.click('#palette-senders [data-sender="user:2"]');
    await sleep(250);
    await page.focus('#palette-input');
    await page.keyboard.down('Control');
    await page.keyboard.press('a');
    await page.keyboard.up('Control');
    await page.type('#palette-input', IDENTITY_QUERY);
    await page.waitForSelector('#palette-results .hit-empty');
    await sleep(250);
    const hidden = await snapshot(page);
    check('a filter that hides every match keeps its chip',
      hidden.hits.length === 0 && hidden.senders.includes('user:2') && hidden.senderPressed.join(',') === 'user:2',
      `hits=${hidden.hits.length} senders=${hidden.senders.join(',')} pressed=${hidden.senderPressed.join(',')}`);
    check('the empty count names the filter that emptied it',
      /Hamza Amrani/.test(hidden.count) && /^0\b/.test(hidden.count), hidden.count);
    await page.click('#palette-senders [data-sender="user:2"]');
    await sleep(300);
    const restored = await snapshot(page);
    check('clearing the chip brings the matches back',
      restored.hits.slice().sort().join(',') === '951,952,953,954' && restored.senderPressed.length === 0,
      `hits=${restored.hits.join(',')} pressed=${restored.senderPressed.join(',')}`);

    // 12. A query with nothing at all keeps the chip too, so a filter chosen
    //     earlier is never stranded off screen.
    await page.click('#palette-senders [data-sender="user:3"]');
    await sleep(250);
    await page.focus('#palette-input');
    await page.keyboard.down('Control');
    await page.keyboard.press('a');
    await page.keyboard.up('Control');
    await page.type('#palette-input', EMPTY_QUERY);
    await page.waitForSelector('#palette-results .hit-empty');
    await sleep(250);
    const nothing = await snapshot(page);
    check('a query with no matches at all still offers the chosen sender back',
      nothing.senders.includes('user:3') && nothing.senderPressed.join(',') === 'user:3' &&
      nothing.senderNames.some((n) => n.startsWith('Hamza Amrani @hamza_a')),
      `senders=${nothing.senders.join(',')} names=${nothing.senderNames.join('|')}`);

    // 13. Contrast. Measured twice: once with the rows and the count on
    //     screen, once with the empty state, because a selector that is not
    //     drawn measures nothing and a check that reads null as a pass would
    //     be worthless.
    const contrastPass = (selectors) => page.evaluate((list) => {
      const parse = (c) => {
        const m = /rgba?\(([^)]+)\)/.exec(c || '');
        if (!m) return null;
        const p = m[1].split(',').map((x) => parseFloat(x));
        return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
      };
      const lum = ({ r, g, b }) => {
        const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const blend = (top, bottom) => ({
        r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a),
        b: top.b * top.a + bottom.b * (1 - top.a), a: 1,
      });
      const surface = (el) => {
        const stack = [];
        for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
          const bg = parse(getComputedStyle(node).backgroundColor);
          if (!bg || bg.a === 0) continue;
          stack.push(bg);
          if (bg.a === 1) break;
        }
        let base = { r: 255, g: 255, b: 255, a: 1 };
        for (let i = stack.length - 1; i >= 0; i--) base = stack[i].a === 1 ? stack[i] : blend(stack[i], base);
        return base;
      };
      const ratio = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const bg = surface(el);
        const fg = blend(parse(getComputedStyle(el).color), bg);
        const l1 = lum(fg), l2 = lum(bg);
        return Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 100) / 100;
      };
      const themes = ['telegram-dark', 'telegram-light', 'daylight', 'uno', 'midnight', 'graphite', 'parchment', 'tideline', 'fern'];
      const before = document.documentElement.dataset.theme;
      // The chips animate their colour, so a value read during a theme change
      // is a blend of both themes and measures nothing real.
      const still = document.createElement('style');
      still.textContent = '*,*::before,*::after{transition:none!important;animation:none!important}';
      document.head.appendChild(still);
      const out = {};
      for (const theme of themes) {
        document.documentElement.dataset.theme = theme;
        const row = {};
        for (const [key, sel] of Object.entries(list)) row[key] = ratio(sel);
        out[theme] = row;
      }
      document.documentElement.dataset.theme = before;
      still.remove();
      return out;
    }, selectors);

    // Pass one: results on screen, with a count, a From line and a snippet.
    // A sender chosen above would hide some of them, so clear it first.
    const pressedChip = await page.$('#palette-senders .palette-chip[aria-pressed="true"]');
    if (pressedChip) { await pressedChip.click(); await sleep(250); }
    await page.focus('#palette-input');
    await page.keyboard.down('Control');
    await page.keyboard.press('a');
    await page.keyboard.up('Control');
    await page.type('#palette-input', IDENTITY_QUERY);
    await page.waitForSelector('#palette-results [data-message="951"]');
    await sleep(250);
    const rowsPass = await contrastPass({
      chip: '#palette-filters .palette-chip',
      chipIdle: '#palette-filters .palette-chip[data-filter="photo"]',
      count: '#palette-senders .palette-chip-count',
      scope: '#palette-count',
      meta: '#palette-results .hit-meta',
      snippet: '#palette-results .hit-text',
    });
    // Pass two: the empty state, still with a chosen sender on screen.
    await page.click('#palette-senders [data-sender="user:3"]');
    await sleep(300);
    await page.focus('#palette-input');
    await page.keyboard.down('Control');
    await page.keyboard.press('a');
    await page.keyboard.up('Control');
    await page.type('#palette-input', EMPTY_QUERY);
    await page.waitForSelector('#palette-results .hit-empty');
    await sleep(250);
    const emptyPass = await contrastPass({
      empty: '#palette-results .hit-empty',
      scope: '#palette-count',
    });

    const measured = {};
    for (const pass of [rowsPass, emptyPass]) {
      for (const [theme, values] of Object.entries(pass)) {
        measured[theme] = { ...(measured[theme] || {}), ...Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null)) };
      }
    }
    const ratios = Object.entries(measured).flatMap(([theme, v]) => Object.entries(v).map(([k, r]) => ({ theme, k, r })));
    const under = ratios.filter((x) => !(x.r >= 4.5));
    const lowest = ratios.reduce((a, b) => (b.r < a.r ? b : a));
    const keys = new Set(ratios.map((x) => x.k));
    check('the labels, counts, empty state and scope copy clear 4.5:1 in every theme',
      under.length === 0 && ['chip', 'chipIdle', 'count', 'scope', 'meta', 'snippet', 'empty'].every((k) => keys.has(k)),
      `lowest ${lowest.theme}.${lowest.k}=${lowest.r}, keys=${[...keys].join(',')}${under.length ? ' under: ' + under.map((x) => `${x.theme}.${x.k}=${x.r}`).join(', ') : ''}`);

    // 12b. The filter belongs to the account and the palette scope it was
    //      chosen in: the same id is a different person on another account.
    const switched = await page.evaluate(async () => {
      const account = state.status.self.id;
      state.status.self.id = account + 1;
      const view = beginSearch('identity cases');
      const after = { sender: state.searchSender, days: state.searchDays, entry: state.searchSenderEntry };
      state.status.self.id = account;
      return after;
    });
    check('a different account starts the filters clean',
      switched.sender === '' && switched.days === 0 && switched.entry === null,
      JSON.stringify(switched));
    const scoped = await page.evaluate(async () => {
      // The palette's scope is the chat it searches in: the same sender id in
      // another chat is another conversation's business.
      const before = state.searchPeer;
      state.searchPeer = 'user:2';
      state.searchSender = 'user:3';
      state.searchDays = 7;
      beginSearch('identity cases');
      const after = { sender: state.searchSender, days: state.searchDays };
      state.searchPeer = before;
      return after;
    });
    check('a different palette scope starts the filters clean',
      scoped.sender === '' && scoped.days === 0, JSON.stringify(scoped));

    check('no uncaught page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
    await page.close();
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
