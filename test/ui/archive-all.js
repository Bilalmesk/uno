// Archive all / Unarchive all. The action follows the view: the chat list
// archives every chat it shows, the Archive unarchives every chat it holds, and
// the label says which before it is pressed.
//
// The parts worth proving are the ones a bulk action gets wrong: that it moves
// only the chats the view shows, that cancelling moves nothing, that a refusal
// stops the run instead of half-moving the list and calling it done, and that
// the control disappears when there is nothing left to move.
//
//   node test/ui/archive-all.js
//
// Self-contained: it serves web/static and its own five-chat fixture, so no
// stub and no fixed port.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const NOW = Math.floor(Date.UTC(2026, 11, 19, 10, 0) / 1000);
const peer = (id, title) => ({ key: `user:${id}`, kind: 'user', id, access_hash: 0, title, username: '', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: 0 });

// Three in the chat list, two in the archive. Which one the fixture refuses is
// set by the harness before a run.
const state = {
  refused: '',
  posts: [],
  dialogs: [
    { peer: peer(1, 'Hamza Amrani'), dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 11, read_outbox: 11, read_inbox: 11, folder: 0, order_ts: NOW } },
    { peer: peer(2, 'Sara Bennani'), dialog: { peer_key: 'user:2', pinned: false, unread: 0, top_message: 21, read_outbox: 21, read_inbox: 21, folder: 0, order_ts: NOW - 60 } },
    { peer: peer(3, 'Youssef Idrissi'), dialog: { peer_key: 'user:3', pinned: false, unread: 0, top_message: 31, read_outbox: 31, read_inbox: 31, folder: 0, order_ts: NOW - 120 } },
    { peer: peer(4, 'Karim El Yaagoubi'), dialog: { peer_key: 'user:4', pinned: false, unread: 0, top_message: 41, read_outbox: 41, read_inbox: 41, folder: 1, order_ts: NOW - 180 } },
    { peer: peer(5, 'Nadia Chraibi'), dialog: { peer_key: 'user:5', pinned: false, unread: 0, top_message: 51, read_outbox: 51, read_inbox: 51, folder: 1, order_ts: NOW - 240 } },
  ],
};
const lastMessage = (d) => ({ peer_key: d.peer.key, msg_id: d.dialog.top_message, sender_key: d.peer.key, ts: d.dialog.order_ts, media_kind: '', media_json: '', text: 'message', out: false, reply_to: 0, edit_ts: 0, reactions: '' });

function serve() {
  const json = (res, obj) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (p === '/api/state') {
      return json(res, { state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop', self: { id: 5012345678, first_name: 'Bilal', last_name: '', username: 'Bilalmesk', phone: '', photo_id: 0 } });
    }
    if (p === '/api/dialogs') {
      return json(res, { dialogs: state.dialogs.map((d) => ({ ...d, last: lastMessage(d) })) });
    }
    if (p === '/api/messages') {
      const key = url.searchParams.get('peer') || 'user:1';
      const d = state.dialogs.find((row) => row.peer.key === key);
      return json(res, { messages: d ? [lastMessage(d)] : [], peers: {}, read_outbox: 0, read_inbox: 0 });
    }
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'This app uses the Telegram API.' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    // Anything else the page asks for on the way up answers with an empty body,
    // so a missing route here never turns into a toast the rows have to filter.
    if (req.method === 'GET' && p.startsWith('/api/')) return json(res, {});
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      return;
    }
    if (req.method === 'POST') {
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        if (p === '/api/dialog/action') {
          const body = JSON.parse(raw || '{}');
          state.posts.push(body);
          if (body.peer === state.refused) return json(res, { error: 'refused' });
          const d = state.dialogs.find((row) => row.peer.key === body.peer);
          if (d && ['archive', 'unarchive'].includes(body.action)) d.dialog.folder = body.action === 'archive' ? 1 : 0;
          if (d && ['mute', 'unmute'].includes(body.action)) d.dialog.mute_until = body.action === 'mute' ? 2147483647 : 0;
          if (d && ['mark_read', 'mark_unread'].includes(body.action)) d.dialog.unread_mark = body.action === 'mark_unread';
          return json(res, { ok: true });
        }
        json(res, { ok: true });
      });
      return;
    }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
}

(async () => {
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok, detail: detail || '' });
  const server = serve();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/#peer=user:1`;
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--window-size=1200,900'],
    defaultViewport: { width: 1200, height: 900 },
  });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    let answer = 'accept';
    let question;
    page.on('dialog', (d) => {
      question = d.message();
      return answer === 'accept' ? d.accept() : d.dismiss();
    });
    await page.goto(base, { waitUntil: 'networkidle2' });
    await page.waitForSelector('.row[data-peer]');

    const control = () => page.evaluate(() => {
      const button = document.querySelector('#archive-all');
      return {
        hidden: button.hidden,
        label: button.getAttribute('aria-label'),
        title: button.getAttribute('title'),
        rows: Array.from(document.querySelectorAll('.row[data-peer]')).map((row) => row.dataset.peer),
      };
    });
    const toasts = () => page.evaluate(() => Array.from(document.querySelectorAll('.toast')).map((el) => el.textContent.trim()));
    // Pressed in the page, not through the mouse, so a control that has gone
    // away reports as a row instead of throwing "not clickable" and losing the
    // rows that had already been decided.
    const press = async (why) => {
      const pressed = await page.evaluate(() => {
        const button = document.querySelector('#archive-all');
        if (!button || button.hidden) return false;
        button.click();
        return true;
      });
      check(`the control is there to be pressed ${why}`, pressed, '');
      return pressed;
    };

    // The chat list: three chats to archive, and a label that says so.
    let seen = await control();
    check('the chat list offers the action and names it', seen.hidden === false && seen.label === 'Archive all chats',
      JSON.stringify({ hidden: seen.hidden, label: seen.label }));
    // The Saved Messages row is drawn above the chats before that chat exists
    // (#418), and it is not a chat the bulk action can move.
    check('the list shows the three unarchived chats and the Saved Messages row',
      seen.rows.length === 4 && seen.rows[0] === 'user:5012345678' &&
      seen.rows.slice(1).every((key) => ['user:1', 'user:2', 'user:3'].includes(key)), JSON.stringify(seen.rows));

    // Only one confirmed, still reversible move may be undone. This is an
    // inverse core request, never a cosmetic change to the list.
    const moveOne = action => page.evaluate(value =>
      runArchive({ peer: 'user:1', scope: chatMenuScope() }, value), action);
    const undoHidden = () => page.$eval('#archive-undo', el => el.hidden);
    await moveOne('archive');
    check('a confirmed archive offers undo for the named chat', !await undoHidden() &&
      (await page.$eval('#archive-undo-name', el => el.textContent)) === 'Hamza Amrani');
    await page.click('#archive-undo-action');
    await page.waitForFunction(() => !pendingChatMenuActions.size);
    check('undo unarchives once and restores the original chat',
      state.posts.map(p => p.action + '/' + p.peer).join() === 'archive/user:1,unarchive/user:1' &&
      await undoHidden() && (await control()).rows.includes('user:1'), JSON.stringify(state.posts));
    await moveOne('archive');
    await moveOne('unarchive');
    check('unarchive can be reversed too', !await undoHidden());
    const beforeStaleUndo = state.posts.length;
    await page.evaluate(() => { accountView.snapshot = { scope: 'other-profile' }; });
    await page.click('#archive-undo-action');
    await page.evaluate(() => { accountView.snapshot = null; });
    check('a stale undo cannot change another account', await undoHidden() && state.posts.length === beforeStaleUndo);
    state.refused = 'user:1';
    await moveOne('archive');
    check('a refused move offers no undo', await undoHidden() && (await control()).rows.includes('user:1'));
    state.refused = '';
    state.posts.length = 0;

    // Keyboard and pointer selection must not open a chat or mutate the list.
    const chat = id => '#chatlist .row[data-peer="user:' + id + '"]';
    const selected = () => page.$$eval('#chatlist .row[aria-pressed="true"]', nodes => nodes.map(n => n.dataset.peer).sort());
    const pick = async id => {
      await page.keyboard.down('Control');
      try { await page.click(chat(id)); } finally { await page.keyboard.up('Control'); }
    };
    const submit = async slot => {
      await page.click('#chat-batch-' + slot);
      await page.waitForSelector('#action-confirm[open]');
      await page.click('#action-confirm-approve');
      await page.waitForSelector('#chat-batch[hidden]');
    };
    await page.focus(chat(1));
    await page.keyboard.down('Control');
    await page.keyboard.press('Space');
    await page.keyboard.up('Control');
    await page.keyboard.down('Shift');
    await page.click(chat(3));
    await page.keyboard.up('Shift');
    check('Shift selects an inclusive range without the Saved placeholder',
      (await selected()).join() === 'user:1,user:2,user:3', JSON.stringify(await selected()));
    await page.click(chat(2));
    await page.evaluate(() => { state.dialogs[0].dialog.unread_mentions = 1; renderDialogs(); });
    check('mentions alone cannot be cleared by a chat read', await page.$eval('#chat-batch-read', el => el.dataset.batchAction === 'mark_unread'));
    check('selection survives a row replacement without opening a chat',
      (await selected()).join() === 'user:1,user:3' && await page.evaluate(() => state.active === 'user:1'));
    await page.click('#chat-batch-archive');
    await page.waitForSelector('#action-confirm[open]');
    await page.click('#action-confirm-cancel');
    await page.waitForFunction(() => !confirmingAction);
    check('cancel keeps the selection without sending anything', (await selected()).length === 2 && !state.posts.length);
    await page.keyboard.press('Escape');
    check('Escape restores the ordinary list', !(await selected()).length && await page.$eval('#chat-batch', b => b.hidden));

    await page.click(chat(1), { button: 'right' });
    await page.click('[data-chat-action="select_chats"]');
    await page.click(chat(3));
    await submit('mute');
    await page.waitForFunction(() => !pendingDialogSnapshot && state.dialogs.filter(d => d.dialog.mute_until).length === 2);
    check('only the two selected chats are muted', state.posts.map(p => p.action + p.peer).sort().join() === 'muteuser:1,muteuser:3');
    state.posts.length = 0;
    await pick(1);
    await page.click(chat(2));
    await submit('mute');
    await page.waitForFunction(() => !pendingDialogSnapshot && state.dialogs.filter(d => d.dialog.mute_until).length === 3);
    check('mixed selection skips already muted chats', state.posts.length === 1 && state.posts[0].peer === 'user:2');
    state.posts.length = 0;
    await pick(1);
    await page.click(chat(2));
    await page.click(chat(3));
    await submit('mute');
    await page.waitForFunction(() => !pendingDialogSnapshot && !state.dialogs.some(d => d.dialog.mute_until));
    check('all muted offers unmute', state.posts.length === 3 && state.posts.every(p => p.action === 'unmute'));
    state.posts.length = 0;
    await pick(2);
    await page.evaluate(() => { state.folder = 'archive'; renderDialogs(); });
    check('folder change drops the selection', await page.$eval('#chat-batch', b => b.hidden));
    await page.evaluate(() => { state.folder = 'all'; renderDialogs(); });
    await pick(2);
    await submit('read');
    await page.waitForFunction(() => !pendingDialogSnapshot && state.dialogs.some(d => d.dialog.unread_mark));
    await pick(2);
    await submit('read');
    await page.waitForFunction(() => !pendingDialogSnapshot && !state.dialogs.some(d => d.dialog.unread_mark));
    check('read and unread only target the selection', state.posts.map(p => p.action + p.peer).join() === 'mark_unreaduser:2,mark_readuser:2');
    state.posts.length = 0;
    state.refused = 'user:2';
    await pick(1);
    await page.click(chat(2));
    await page.click(chat(3));
    await submit('archive');
    await page.waitForFunction(() => !pendingDialogSnapshot && !document.querySelector('#chatlist [data-peer="user:1"]'));
    check('partial refusal stops before the third chat and reports the confirmed count',
      state.posts.map(p => p.peer).join() === 'user:1,user:2' && (await toasts()).some(s => s.includes('Chats updated: 1 of 3.')));
    state.posts.length = 0;
    state.refused = '';
    await page.evaluate(() => { state.folder = 'archive'; renderDialogs(); });
    await pick(1);
    await submit('archive');
    await page.waitForFunction(() => !pendingDialogSnapshot && !document.querySelector('#chatlist [data-peer="user:1"]'));
    check('unarchive leaves unselected archived chats alone',
      state.posts.length === 1 && state.posts[0].action === 'unarchive' && state.posts[0].peer === 'user:1');
    state.posts.length = 0;
    await page.evaluate(() => { state.folder = 'all'; renderDialogs(); });

    // Cancelling moves nothing: a bulk action that ignores its own question is
    // the one that loses a chat list to a stray Enter.
    answer = 'dismiss';
    await press('for the question that gets cancelled');
    await sleep(400);
    check('cancelling the question moves nothing', state.posts.length === 0, JSON.stringify(state.posts));

    // Accepting archives exactly the chats the list shows, and says how many.
    answer = 'accept';
    await press('to archive the list');
    await sleep(800);
    const archived = state.posts.map((post) => `${post.action}:${post.peer}`);
    check('accepting archives the three chats the list shows, and only those',
      archived.length === 3 && archived.every((one) => one.startsWith('archive:user:')) &&
      ['user:1', 'user:2', 'user:3'].every((key) => archived.includes(`archive:${key}`)),
      JSON.stringify(archived));
    seen = await control();
    // Everything archivable is archived, so the row left is the one that is not
    // a chat with an archive state at all.
    check('only the Saved Messages row is left once every chat is archived',
      seen.rows.length === 1 && seen.rows[0] === 'user:5012345678', JSON.stringify(seen.rows));
    check('the control disappears when there is nothing left to move', seen.hidden === true, JSON.stringify(seen));
    const said = await toasts();
    check('it says how many chats it moved', said.some((line) => line === 'Archived 3 chats.'), JSON.stringify(said));

    // The Archive: the same control, the other meaning, and every chat in it.
    state.posts.length = 0;
    await page.evaluate(() => { state.folder = 'archive'; renderDialogs(); });
    await sleep(300);
    seen = await control();
    check('the Archive offers the other meaning of the same control',
      seen.hidden === false && seen.label === 'Unarchive all', JSON.stringify({ hidden: seen.hidden, label: seen.label }));
    await press('to unarchive the archive');
    await sleep(900);
    const unarchived = state.posts.map((post) => `${post.action}:${post.peer}`);
    check('accepting unarchives every chat in the Archive',
      unarchived.length === 5 && unarchived.every((one) => one.startsWith('unarchive:user:')),
      JSON.stringify(unarchived));

    // A refusal stops the run and says so, rather than reporting a clean sweep.
    state.posts.length = 0;
    state.refused = 'user:2';
    await page.evaluate(() => { state.folder = 'all'; renderDialogs(); });
    await sleep(300);
    await press('after a chat has been refused');
    await sleep(900);
    const attempted = state.posts.map((post) => post.peer);
    check('a refusal stops the run at the chat that was refused',
      attempted.length === 2 && attempted[1] === 'user:2', JSON.stringify(attempted));
    const refusedSaid = await toasts();
    check('a refusal is reported as a failure, with the count that did move',
      refusedSaid.some((line) => line === 'Could not archive all chats. 1 moved.'), JSON.stringify(refusedSaid));

    // Two presses in the same breath: a second loop would post the same peers
    // again and report its own count, and the list would end up disagreeing with
    // the core about what moved.
    state.posts.length = 0;
    state.refused = '';
    await page.evaluate(() => { state.folder = 'all'; renderDialogs(); });
    await sleep(300);
    const before = state.dialogs.filter((d) => d.dialog.folder !== 1).length;
    const pressedTwice = await page.evaluate(() => {
      const button = document.querySelector('#archive-all');
      if (!button || button.hidden) return false;
      button.click();
      button.click();
      return true;
    });
    await sleep(1200);
    check('a second press while the run is out starts nothing',
      pressedTwice && state.posts.length === before,
      JSON.stringify({ expected: before, posted: state.posts.map((post) => post.peer) }));

    // A Telegram folder can pin an already archived chat alongside an
    // ordinary one. Neither that pin nor chats outside the tab should move.
    state.posts.length = 0;
    for (const row of state.dialogs) row.dialog.folder = row.peer.id > 3 ? 1 : 0;
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('.row[data-peer]');
    await page.evaluate(() => { state.folder = 'unread'; renderDialogs(); });
    check('an empty Unread tab offers no bulk action', (await control()).hidden);
    await page.evaluate(async () => {
      state.chatFolders.filters = [{ id: 7, title: 'Work', pinned: ['user:4'], include: ['user:2'] }];
      state.folder = 'telegram:7';
      renderDialogs();
      await archiveAllInView();
    });
    check('only the visible unarchived chat is confirmed and moved',
      question === 'Archive 1 chat?' && state.posts.length === 1 &&
      state.posts[0].peer === 'user:2' && state.posts[0].action === 'archive',
      JSON.stringify({ question, posts: state.posts }));
    check('archived pins alone do not enable archiving', (await control()).hidden);

    await page.evaluate(() => {
      state.folder = 'all';
      renderDialogs();
      const original = window.fetch;
      window.batchCalls = 0;
      window.fetch = async (url, options) => {
        if (!String(url).includes('/api/dialog/action')) return original(url, options);
        window.batchCalls++;
        accountView.snapshot = { ...accountView.snapshot, scope: 'changed-during-selection' };
        window.fetch = original;
        return new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json' } });
      };
    });
    await pick(1);
    await page.click(chat(3));
    await submit('archive');
    check('account change after the first selected chat stops dispatch and drops the old selection',
      await page.evaluate(() => window.batchCalls === 1 && !chatBatch && !state.dialogs.find(d => d.peer.key === 'user:1').dialog.folder));

    // A response can arrive after the user switches accounts. The new
    // account may have a dialog with the very same peer key.
    const afterSwitch = await page.evaluate(async () => {
      state.folder = 'all';
      renderDialogs();
      const original = window.fetch;
      let calls = 0;
      window.fetch = async (url, options) => {
        if (!String(url).includes('/api/dialog/action')) return original(url, options);
        calls++;
        accountView.snapshot = { ...accountView.snapshot, scope: 'other' };
        return new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json' } });
      };
      try {
        await archiveAllInView();
        return { calls, folder: state.dialogs.find(d => d.peer.key === 'user:1').dialog.folder };
      } finally {
        window.fetch = original;
      }
    });
    check('a late response leaves the next account alone', afterSwitch.calls === 1 && afterSwitch.folder === 0,
      JSON.stringify(afterSwitch));

    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
    server.close();
  }
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ` [${r.detail}]` : ''}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
})();
