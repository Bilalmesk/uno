// "Jump to the beginning" in the chat header menu: a long chat that opens on
// its newest page is walked all the way back through the same older-history
// loader the scroll uses, and the reader lands on the oldest message.
//
// The rows below cover both what the walk does with a healthy connection and
// what it costs when one page fails (dot33's probe: a failing older-history
// request must cost one failed request, not sixty, and must show the failure
// rather than the cap sentence). Also: an empty page with an advancing cursor
// still continues, a chat switch mid-walk stops the walk and leaves the new
// chat alone, the cap stops at 60 pages and says so, and the action is not
// offered where there is nothing older or in a single-message window.
//
//   node test/ui/jump-beginning.js
//
// Self-contained: it serves web/static itself and answers /api/* from the
// fixture below, so every page and failure can be scripted exactly.
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const NOW = Math.floor(Date.now() / 1000);
const P = {
  'user:1': { key: 'user:1', kind: 'user', id: 1, title: 'Long History', username: '', photo_id: 0 },
  'user:2': { key: 'user:2', kind: 'user', id: 2, title: 'Other Chat', username: '', photo_id: 0 },
};

// Every message is a one-line text bubble for user:1.
function historyMessage(id) {
  return { peer_key: 'user:1', msg_id: id, sender_key: 'user:1', ts: NOW - (5000 - id), text: `history ${id}`,
    media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '' };
}

function serve() {
  const state = {
    pages: [],           // queue of custom {messages, next_before, status} responses for /api/messages older pages
    history: [],         // ids 300..421
    initialPage: null,   // override for the first /api/messages call
    held: [],            // pending responses for chat-switch test (resolver functions)
    holdNext: false,
    requests: [],        // every /api/messages?before=... query seen
    calls: 0,
  };
  const json = (res, obj, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (p === '/api/state') return json(res, { state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop',
      self: { id: 5012345678, first_name: 'Bilal', last_name: 'Meskine', username: 'bilalmesk', phone: '', photo_id: 0 } });
    if (p === '/api/accounts/bootstrap') return json(res, { active: 'primary', scope: 'a'.repeat(32), profiles: [{ id: 'primary', label: 'Fixture' }] });
    if (p === '/api/ghost') return json(res, { hide_online: false, hide_read: false, hide_typing: false });
    if (p === '/api/keep') return json(res, { keep_deleted: false, keep_edits: false });
    if (p === '/api/premium') return json(res, { enabled: false });
    if (p === '/api/bot/intro') return json(res, { bot: false });
    if (p === '/api/peer-profile') {
      const peer = url.searchParams.get('peer') || '';
      return json(res, { peer, kind: 'user', name: P[peer]?.title || 'Peer', live: true, peer_id: (peer.split(':')[1] || '') });
    }
    if (p === '/api/scheduled') return json(res, { peer: url.searchParams.get('peer') || '', items: [], partial: false });
    if (p === '/api/read' || p === '/api/read-partial') return json(res, { ok: true });
    if (p === '/api/dialogs') return json(res, { dialogs: [
      { peer: P['user:1'], dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 421, read_outbox: 421, read_inbox: 421, folder: 0, order_ts: NOW }, last: historyMessage(421) },
      { peer: P['user:2'], dialog: { peer_key: 'user:2', pinned: false, unread: 0, top_message: 12, read_outbox: 12, read_inbox: 12, folder: 0, order_ts: NOW - 10 },
        last: { peer_key: 'user:2', msg_id: 12, sender_key: 'user:2', ts: NOW - 10, text: 'other chat line', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '' } },
    ], chat_folders: { filters: [] } });
    if (p === '/api/messages') {
      const peer = url.searchParams.get('peer') || 'user:1';
      const before = Number(url.searchParams.get('before') || '0');
      if (peer === 'user:2') {
        return json(res, { messages: [{ peer_key: 'user:2', msg_id: 12, sender_key: 'user:2', ts: NOW - 10, text: 'other chat line',
          media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '' }], peers: { 'user:2': P['user:2'] }, read_outbox: 12, read_inbox: 12, next_before: 0 });
      }
      state.calls++;
      state.requests.push(before);
      const answer = (body, status = 200) => { if (state.holdNext) { state.holdNext = false; state.held.push(() => json(res, body, status)); } else json(res, body, status); };
      if (!before) {
        // First page: newest 50 of 300..421.
        const ids = state.history.slice(-50);
        return answer({ messages: ids.map(historyMessage), peers: { 'user:1': P['user:1'] }, read_outbox: 421, read_inbox: 421, next_before: ids[0] });
      }
      if (state.pages.length) {
        const next = state.pages.shift();
        return answer(next, next.status || 200);
      }
      // Default: the real fixture paging over history 300..421.
      const older = state.history.filter((id) => id < before);
      const page = older.slice(-50);
      return answer({ messages: page.map(historyMessage), peers: { 'user:1': P['user:1'] }, read_outbox: 421, read_inbox: 421,
        next_before: page.length ? page[0] : 0 });
    }
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'x' });
    if (p === '/api/avatar' || p === '/api/avatar-b64' || p === '/api/media-b64') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(': open\n\n'); return; }
    if (req.method === 'POST') { req.on('data', () => {}); req.on('end', () => json(res, { ok: true })); return; }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.html') ? 'text/html' : 'application/octet-stream';
    res.writeHead(200, { 'content-type': type });
    fs.createReadStream(file).pipe(res);
  });
  return { server, state };
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-prefers-reduced-motion'],
    defaultViewport: { width: 1200, height: 800 },
  });
  const { server, state } = serve();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });

  const openHeaderMenu = async (page) => {
    await page.keyboard.press('Escape').catch(() => {});
    await sleep(100);
    const box = await page.$eval('.chat-head', (el) => {
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + Math.min(60, r.width / 2)), y: Math.round(r.top + r.height / 2) };
    });
    await page.mouse.click(box.x, box.y, { button: 'right' });
    await page.waitForFunction(() => document.querySelector('#chat-header-menu')?.hidden === false, { timeout: 5000 });
    return page.evaluate(() => Array.from(document.querySelectorAll('#chat-header-menu [data-chat-header-action]')).map((el) => el.dataset.chatHeaderAction));
  };
  const oldestId = (page) => page.evaluate(() => Math.min(...state.messages.filter((m) => m.msg_id > 0).map((m) => m.msg_id)));
  const toasts = (page) => page.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent.trim()));

  const fresh = async (view = null) => {
    state.history = Array.from({ length: 122 }, (_, i) => 300 + i); // 300..421
    state.pages = []; state.held = []; state.holdNext = false; state.requests = []; state.calls = 0;
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    return { page, errors, close: async () => { await page.close(); } };
  };

  try {
    // 1. Healthy walk: offers the action while history remains, walks back to 300,
    //    lands on it on screen with focus in the history, hides the action at the start.
    {
      const { page, errors, close } = await fresh();
      await page.goto(`${base}/#peer=user:1`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#messages .msg');
      await sleep(400);
      const actions = await openHeaderMenu(page);
      check('the header menu offers Jump to the beginning while older history remains', actions.includes('jump_start'), JSON.stringify(actions));
      check('the item is labelled Jump to the beginning',
        (await page.$eval('#chat-header-menu [data-chat-header-action="jump_start"]', (el) => el.textContent.trim())) === 'Jump to the beginning');
      const firstOldest = await oldestId(page);
      check('the chat opens on a page that does not include the first message', firstOldest > 300, String(firstOldest));
      const before = state.calls;
      await openHeaderMenu(page);
      await page.click('#chat-header-menu [data-chat-header-action="jump_start"]');
      await page.waitForFunction(() => state.messages.some((m) => m.msg_id === 300), { timeout: 15000 });
      await page.waitForFunction(() => !state.loadingOlder, { timeout: 5000 });
      await sleep(300);
      const after = await page.evaluate(() => {
        const box = document.querySelector('#messages');
        const row = document.querySelector('#messages .msg[data-id="300"]');
        const b = box.getBoundingClientRect(), r = row.getBoundingClientRect();
        return { oldestLoaded: Math.min(...state.messages.filter((m) => m.msg_id > 0).map((m) => m.msg_id)),
          hasMore: state.hasMore, rowVisible: r.bottom > b.top && r.top < b.bottom, focus: document.activeElement.id,
          menuClosed: document.querySelector('#chat-header-menu').hidden };
      });
      check('the walk reaches the first message and knows there is nothing older', after.oldestLoaded === 300 && after.hasMore === false, JSON.stringify(after));
      check('the first message is on screen after the jump, with focus in the history and the menu closed',
        after.rowVisible && after.focus === 'messages' && after.menuClosed, JSON.stringify(after));
      check('it walked through the real history endpoint', state.calls - before >= 2, `${state.calls - before} requests`);
      check('a complete walk shows no cap message', !(await toasts(page)).some((t) => /Stopped at the oldest/.test(t)), JSON.stringify(await toasts(page)));
      const atStart = await openHeaderMenu(page);
      check('once everything is loaded the action is no longer offered', !atStart.includes('jump_start'), JSON.stringify(atStart));
      await page.keyboard.press('Escape').catch(() => {});
      const searchModel = await page.evaluate(() => {
        state.searchTarget = 305;
        const model = chatHeaderMenuModel();
        return model ? model.actions : null;
      });
      check('a single-message search window does not offer the jump', searchModel && !searchModel.includes('jump_start'), JSON.stringify(searchModel));
      check('healthy walk: no page errors', errors.length === 0, JSON.stringify(errors));
      await close();
    }

    // 2. dot33's probe: the first older page advances, the next request fails.
    //    The walk must stop after that failure: a handful of requests, the
    //    failure toast, and NOT the cap sentence.
    {
      const { page, errors, close } = await fresh();
      await page.goto(`${base}/#peer=user:1`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#messages .msg');
      await sleep(400);
      // First older request (before=372): a real page 322..371.
      const firstPage = state.history.filter((id) => id < 372).slice(-50);
      state.pages = [
        { messages: firstPage.map(historyMessage), peers: { 'user:1': P['user:1'] }, read_outbox: 421, read_inbox: 421, next_before: 322 },
        { error: 'Telegram did not answer.', status: 502 },
      ];
      // Everything after that also fails, so a runaway loop would be visible.
      const failing = setInterval(() => {
        if (!state.pages.length) state.pages.push({ error: 'Telegram did not answer.', status: 502 });
      }, 0);
      const before = state.calls;
      await openHeaderMenu(page);
      await page.click('#chat-header-menu [data-chat-header-action="jump_start"]');
      await page.waitForFunction(() => !state.loadingOlder && state.messages.some((m) => m.msg_id === 322), { timeout: 15000 });
      await sleep(800);
      clearInterval(failing);
      const requests = state.calls - before;
      const shown = await toasts(page);
      const oldest = await oldestId(page);
      check('a failed older page stops the walk after one failed request (not up to 60)', requests <= 4, `${requests} /api/messages requests`);
      check('the failed page shows the failure, not the cap sentence',
        shown.some((t) => /did not answer|Could not load/i.test(t)) && !shown.some((t) => /Stopped at the oldest/.test(t)), JSON.stringify(shown));
      check('the reader keeps the page that did arrive', oldest === 322, String(oldest));
      check('failure walk: no page errors', errors.length === 0, JSON.stringify(errors));
      await close();
    }

    // 3. An empty page with an advancing cursor is progress: the walk continues
    //    past it to the older page.
    {
      const { page, errors, close } = await fresh();
      await page.goto(`${base}/#peer=user:1`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#messages .msg');
      await sleep(400);
      const page322 = state.history.filter((id) => id < 322).slice(-50); // 272..? keep in range: ids 300..321
      state.pages = [
        { messages: [], peers: { 'user:1': P['user:1'] }, read_outbox: 421, read_inbox: 421, next_before: 322 },
        { messages: page322.map(historyMessage), peers: { 'user:1': P['user:1'] }, read_outbox: 421, read_inbox: 421, next_before: 0 },
      ];
      const before = state.calls;
      await openHeaderMenu(page);
      await page.click('#chat-header-menu [data-chat-header-action="jump_start"]');
      await page.waitForFunction(() => state.messages.some((m) => m.msg_id === 300) && !state.loadingOlder, { timeout: 15000 });
      await sleep(300);
      const oldest = await oldestId(page);
      check('an empty page whose cursor advanced is not treated as the end', state.calls - before >= 2 && oldest === 300, `${state.calls - before} requests, oldest ${oldest}`);
      check('empty-page walk lands on the first message and shows no failure',
        !(await toasts(page)).some((t) => /did not answer|Stopped at the oldest/.test(t)), JSON.stringify(await toasts(page)));
      check('empty-page walk: no page errors', errors.length === 0, JSON.stringify(errors));
      await close();
    }

    // 4. A chat switch while a page is in flight ends the walk and leaves the
    //    new chat alone.
    {
      const { page, errors, close } = await fresh();
      await page.goto(`${base}/#peer=user:1`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#messages .msg');
      await sleep(400);
      state.holdNext = true; // the first older request will hang until released
      const before = state.calls;
      await openHeaderMenu(page);
      await page.click('#chat-header-menu [data-chat-header-action="jump_start"]');
      await page.waitForFunction(() => window.__nothing || true);
      // Wait until the held request exists.
      for (let i = 0; i < 100 && !state.held.length; i++) await sleep(20);
      check('the walk started and is waiting on a page', state.held.length === 1, `held=${state.held.length}`);
      // Switch to the other chat while the page is still in flight.
      await page.evaluate(() => openPeer('user:2'));
      await page.waitForFunction(() => state.active === 'user:2' && state.messages.some((m) => m.msg_id === 12), { timeout: 5000 });
      // Release the held page for the old chat.
      state.held.shift()();
      await sleep(600);
      const after = await page.evaluate(() => ({ active: state.active, ids: state.messages.map((m) => m.msg_id),
        oldest: Math.min(...state.messages.map((m) => m.msg_id)), loading: state.loadingOlder, hasMore: state.hasMore }));
      check('a chat switch mid-walk stops the walk and the new chat keeps only its own message',
        after.active === 'user:2' && after.ids.length === 1 && after.ids[0] === 12 && after.loading === false, JSON.stringify(after));
      // And the old walk issued no further pages after the switch.
      await sleep(300);
      const settled = state.calls;
      await sleep(500);
      check('no further older pages are requested for the chat that was left', state.calls === settled, `${state.calls} vs ${settled}`);
      check('chat switch: no page errors', errors.length === 0, JSON.stringify(errors));
      await close();
    }

    // 5. The cap: every older page returns one message and advances the cursor
    //    by one, so the walk can never reach a start in 60 pages; it must stop
    //    at JUMP_BEGINNING_PAGES and say so.
    {
      const { page, errors, close } = await fresh();
      await page.goto(`${base}/#peer=user:1`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#messages .msg');
      await sleep(400);
      await page.evaluate(() => {
        // A synthetic loader for this row only: each call returns the message
        // just older than the cursor and advances it by one; hasMore stays on.
        state.messages = [state.messages[0]];
        state.historyBefore = 400;
        state.hasMore = true;
        state.memFrom = 0;
        loadOlder = async function syntheticOlder() {
          const id = (state.historyBefore ?? 400) - 1;
          state.messages.unshift({ peer_key: 'user:1', msg_id: id, sender_key: 'user:1', ts: 1000 + id, text: `history ${id}`,
            media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '' });
          state.historyBefore = id;
          state.hasMore = true;
        };
        window.__olderCalls = 0;
        const original = loadOlder;
        loadOlder = async function counted() { window.__olderCalls++; return original(); };
      });
      await openHeaderMenu(page);
      await page.click('#chat-header-menu [data-chat-header-action="jump_start"]');
      await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /Stopped at the oldest/.test(t.textContent)), { timeout: 30000 });
      const olderCalls = await page.evaluate(() => window.__olderCalls);
      const shown = await toasts(page);
      // The walk itself asks for 60 pages; a scroll-triggered page may add one
      // more, so the bound is the cap plus a small margin, never unbounded.
      check('a chat that never reaches its start stops at the page cap and says so', olderCalls >= 60 && olderCalls <= 62, `${olderCalls} older pages`);
      check('the cap message tells the reader to reload for older history',
        shown.some((t) => /Stopped at the oldest message loaded so far/.test(t)), JSON.stringify(shown));
      check('cap walk: no page errors', errors.length === 0, JSON.stringify(errors));
      await close();
    }

    // 6. dot33's follow-up: a failure on the LAST allowed attempt (the page
    //    budget is used up by that same page) is still a failure, not the cap.
    //    59 pages advance; the 60th attempt fails with the real load error.
    {
      const { page, errors, close } = await fresh();
      await page.goto(`${base}/#peer=user:1`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#messages .msg');
      await sleep(400);
      await page.evaluate(() => {
        state.messages = [state.messages[0]];
        state.historyBefore = 400;
        state.hasMore = true;
        state.memFrom = 0;
        window.__olderCalls = 0;
        loadOlder = async function lastAttemptFails() {
          window.__olderCalls++;
          if (window.__olderCalls >= 60) {
            // Same failure shape the real loader shows: an error toast and no
            // page advanced (cursor, count and oldest stay exactly as they were).
            toast('Telegram did not answer.', true);
            return;
          }
          const id = (state.historyBefore ?? 400) - 1;
          state.messages.unshift({ peer_key: 'user:1', msg_id: id, sender_key: 'user:1', ts: 1000 + id, text: `history ${id}`,
            media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '' });
          state.historyBefore = id;
          state.hasMore = true;
        };
      });
      await openHeaderMenu(page);
      await page.click('#chat-header-menu [data-chat-header-action="jump_start"]');
      await page.waitForFunction(() => window.__olderCalls >= 60 && [...document.querySelectorAll('.toast')].some((t) => /Telegram did not answer\./.test(t.textContent)), { timeout: 30000 });
      await sleep(400);
      const olderCalls = await page.evaluate(() => window.__olderCalls);
      const shown = await toasts(page);
      // The walk itself uses its 60 attempts; a scroll-triggered page may add
      // one more after landing, so the bound is the cap plus that one, never
      // the old storm.
      check('a failure on the 60th (last allowed) attempt uses 60 attempts and stops (not 61 by the walk, not 2)',
        olderCalls >= 60 && olderCalls <= 62, `${olderCalls} older pages`);
      check('the last-attempt failure shows the load error and never the cap sentence',
        shown.some((t) => /Telegram did not answer\./.test(t)) && !shown.some((t) => /Stopped at the oldest/.test(t)), JSON.stringify(shown));
      check('last-attempt failure: no page errors', errors.length === 0, JSON.stringify(errors));
      await close();
    }

    // 7. An early break that is not the page budget — a scroll load already in
    //    progress (`loadingOlder`) when the jump starts — must not claim the
    //    chat is too large: the cap toast is only for a spent budget.
    {
      const { page, errors, close } = await fresh();
      await page.goto(`${base}/#peer=user:1`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#messages .msg');
      await sleep(400);
      const before = state.calls;
      // A concurrent older-history load is in flight when the reader clicks.
      await page.evaluate(() => { state.loadingOlder = true; });
      await openHeaderMenu(page);
      await page.click('#chat-header-menu [data-chat-header-action="jump_start"]');
      await sleep(800);
      const shown = await toasts(page);
      const requests = state.calls - before;
      await page.evaluate(() => { state.loadingOlder = false; });
      check('an early break for a load in progress does not show the cap sentence',
        !shown.some((t) => /Stopped at the oldest/.test(t)), JSON.stringify(shown));
      check('and it asks for no pages while that load is in progress', requests === 0, `${requests} requests`);
      check('early-break row: no page errors', errors.length === 0, JSON.stringify(errors));
      await close();
    }
    // The existing “jump to latest” button follows the current OS motion
    // preference, even when it changes while the conversation is open.
    {
      const { page, errors, close } = await fresh();
      await page.goto(`${base}/#peer=user:1`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#messages .msg');
      await page.evaluate(() => {
        const box = document.querySelector('#messages');
        const nativeScrollTo = box.scrollTo.bind(box);
        window.__jumpScroll = [];
        box.scrollTo = (options) => {
          nativeScrollTo(options);
          const remaining = box.scrollHeight - box.clientHeight - box.scrollTop;
          window.__jumpScroll.push({ motion: options.behavior, remaining });
        };
      });
      for (const [preference, behavior] of [['no-preference', 'smooth'], ['reduce', 'instant']]) {
        await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: preference }]);
        await page.evaluate(() => {
          const box = document.querySelector('#messages');
          box.scrollTop = (box.scrollHeight - box.clientHeight) / 2;
          window.__jumpScroll.length = 0;
        });
        await page.waitForSelector('#jump:not([hidden])', { visible: true });
        await page.click('#jump');
        const scroll = await page.evaluate(() => window.__jumpScroll[0]);
        check(`jump to latest respects ${preference}`, scroll?.motion === behavior, JSON.stringify(scroll));
        if (preference === 'reduce') {
          check('reduced-motion jump reaches latest before the handler returns', scroll?.remaining <= 1, JSON.stringify(scroll));
        }
        await page.waitForFunction(() => {
          const box = document.querySelector('#messages');
          return box.scrollHeight - box.clientHeight - box.scrollTop <= 1;
        });
      }
      check('jump to latest motion: no page errors', errors.length === 0, JSON.stringify(errors));
      await close();
    }
  } catch (err) {
    check('the run reached its end', false, String(err && err.stack ? err.stack : err));
  } finally {
    await browser.close();
    server.close();
  }
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ' :: ' + r.detail : ''}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
