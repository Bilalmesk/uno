// The stream stops and comes back: what the page shows has to catch up with the
// world it missed, without disturbing what the reader was doing.
//
// The gap is real, not synthetic: the fixture closes its event streams and keeps
// them closed, the world changes on the server while they are down, and then the
// stream comes back. Nothing is published to the page during the gap, so only a
// resync can find the change - which is the claim this harness measures.
//
//   node test/ui/resync-after-gap.js http://127.0.0.1:PORT/#peer=user:1
//
// The fixture is test/ui/stub.py in `app` mode, which serves /test/stream-kill,
// /test/stream-restore, /test/resync-world and /test/fail-state.
const puppeteer = require('puppeteer-core');

const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Measured, not chosen: a normal reconnect in this fixture takes 3010-3050ms
// (the browser's own EventSource retry), so a banner that appears before 4s
// would flash on every ordinary hiccup. See the commit message.
const GAP_BANNER_AFTER_MS = 4000;

(async () => {
  const url = process.argv[2] || 'http://127.0.0.1:8970/#peer=user:1';
  const root = new URL(url).origin;
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  let page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 800 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  const post = (path, body) => page.evaluate(({ root, path, body }) =>
    fetch(root + path, { method: 'POST', body: JSON.stringify(body || {}) }).then((r) => r.json()),
    { root, path, body });

  const kill = () => post('/test/stream-kill');
  const restore = () => post('/test/stream-restore');
  const world = (body) => post('/test/resync-world', body);

  const row = (id) => page.evaluate((id) => {
    const el = document.querySelector(`#messages .msg[data-id="${id}"]`);
    return el ? { text: el.textContent, connected: el.isConnected } : null;
  }, id);

  const dotOff = () => page.evaluate(() => document.querySelector('#sync-dot').classList.contains('off'));
  const banner = () => page.evaluate(() => {
    const el = document.querySelector('#list-banner');
    if (!el || el.hidden) return { shown: false, text: '' };
    return { shown: true, text: el.textContent.trim(), classes: [...el.classList] };
  });

  const waitFor = async (fn, ms, label) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await fn()) return true;
      await sleep(100);
    }
    return false;
  };

  const open = async () => {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { visible: true });
    await page.click('#chatlist .row[data-peer="user:1"]');
    await page.waitForSelector('#messages .msg', { visible: true });
    await sleep(600);
  };

  try {
    // ---- 1. a message that arrives while the stream is down -----------------
    await open();
    const before = await page.evaluate(() => Math.max(...state.messages.map((m) => m.msg_id)));
    await kill();
    const added = await world({ add: true, text: 'while you were away' });
    await sleep(1200);
    const staleBeforeRestore = await row(added.added);
    // The fixture serves the gap world to the window the page is showing and the
    // world before the gap to any older page. That is what makes the row's
    // appearance evidence of the RIGHT read: a chat-list refresh or a history
    // prefetch cannot produce it, so no request count is needed to tell them
    // apart. Checked here, against the fixture, so a fixture that stopped
    // discriminating would be caught by this case rather than hidden by it.
    const windows = await page.evaluate(async (id) => {
      const latest = await fetch('/api/messages?peer=user:1&limit=50').then((r) => r.json());
      const older = await fetch('/api/messages?peer=user:1&before=999999&limit=50').then((r) => r.json());
      const has = (view) => (view.messages || []).some((m) => m.msg_id === id);
      return { latest: has(latest), older: has(older) };
    }, added.added);
    await restore();
    const arrived = await waitFor(async () => !!(await row(added.added)), 10000);
    check('the fixture serves the gap world only to the window the page is showing',
      windows.latest === true && windows.older === false,
      `latest page has it: ${windows.latest}, older page has it: ${windows.older}`);
    check('a message that arrived while the stream was down is on screen after the resync',
      added.added > before && staleBeforeRestore === null && arrived,
      `id ${added.added}, on screen before restore: ${!!staleBeforeRestore}, after: ${arrived}`);
    await post('/test/resync-world-clear');

    // ---- 2. a message deleted while the stream is down ----------------------
    const doomed = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#messages .msg[data-id]')].map((el) => Number(el.dataset.id));
      return rows.length > 2 ? rows[Math.floor(rows.length / 2)] : 0;
    });
    await kill();
    const gone = await world({ delete: [doomed] });
    await sleep(1200);
    const staleRow = await row(doomed);
    const deleteWindows = await page.evaluate(async (id) => {
      const latest = await fetch('/api/messages?peer=user:1&limit=50').then((r) => r.json());
      const older = await fetch('/api/messages?peer=user:1&before=999999&limit=50').then((r) => r.json());
      const has = (view) => (view.messages || []).some((m) => m.msg_id === id);
      return { latest: has(latest), older: has(older) };
    }, doomed);
    await restore();
    const removed = await waitFor(async () => !(await row(doomed)), 10000);
    check('a deleted row is gone only in the window the page is showing',
      deleteWindows.latest === false && deleteWindows.older === true,
      `latest page has it: ${deleteWindows.latest}, older page has it: ${deleteWindows.older}`);
    check('a message deleted while the stream was down leaves the page after the resync',
      gone.deleted.includes(doomed) && !!staleRow && removed,
      `id ${doomed}, still on screen before restore: ${!!staleRow}, gone after: ${removed}`);
    await post('/test/resync-world-clear');

    // ---- 3. the gap is reported while it lasts, and cleared when it ends ----
    await kill();
    const dotWithinOneSecond = await waitFor(() => dotOff(), 1000);
    await sleep(Math.max(0, GAP_BANNER_AFTER_MS - 2000));
    const early = await banner();
    // Past the threshold with margin: the banner appears at 4000ms, and checking
    // at 3.5s would read the absence of a banner that was about to arrive.
    await sleep(2500);
    const late = await banner();
    await restore();
    const cleared = await waitFor(async () => !(await banner()).shown && !(await dotOff()), 12000);
    const after = await banner();
    const dotAfter = await dotOff();
    check('the gap greys the dot at once and says nothing before it has lasted',
      dotWithinOneSecond && !early.shown,
      `dot off within 1s: ${dotWithinOneSecond}, banner at ~${GAP_BANNER_AFTER_MS - 2000}ms: ${JSON.stringify(early)}`);
    check('a gap that lasts is reported in a neutral sentence',
      late.shown && /may be out of date|catching up/i.test(late.text),
      JSON.stringify(late));
    check('the dot and the banner agree once the resync completes',
      cleared && !dotAfter && !after.shown,
      `cleared: ${cleared}, dot still off: ${dotAfter}, banner: ${JSON.stringify(after)}`);

    // ---- 3b. a pending send is not the server's to remove ------------------
    // The reader pressed send while the stream was down. The page drew its own
    // row; Telegram has not answered, so that row has no server id and is not in
    // any reply. A resync that removed it would lose the message they wrote.
    await open();
    await kill();
    const gapForSend = await waitFor(() => dotOff(), 5000);
    await post('/test/hold-send', { hold: true });
    await page.type('#composer', 'sent while the stream was down');
    await page.keyboard.press('Enter');
    // The app marks an unanswered send with `pending` and a negative id; that is
    // the row's own identity, and the case reads the same flag the merge does.
    const mine = () => page.evaluate(() =>
      state.messages.filter((m) => m.pending === true || m.local === true)
        .map((m) => ({ id: m.msg_id, text: m.text, pending: m.pending === true })));
    const pendingRow = await waitFor(async () => (await mine())
      .some((m) => /sent while the stream was down/.test(m.text || '')), 6000);
    // Renumbered into the middle of the reply's range, on purpose. A pending row
    // carries a negative id today, and a negative id is outside any reply's
    // range - so the range would save it whatever the merge did, and the case
    // would pass with the pending skip deleted. Sitting inside the range is the
    // one place where only the row's own fact can save it.
    const renumbered = await page.evaluate(() => {
      const ids = state.messages.filter((m) => m.msg_id > 0).map((m) => m.msg_id);
      const low = Math.min(...ids), high = Math.max(...ids);
      const taken = new Set(ids);
      let candidate = Math.floor((low + high) / 2);
      while (taken.has(candidate) && candidate < high) candidate += 1;
      const row = state.messages.find((m) => m.pending === true);
      if (!row || candidate >= high) return 0;
      row.msg_id = candidate;
      return candidate;
    });
    const pendingBefore = await mine();
    await restore();
    const resyncedSend = await waitFor(async () => !(await dotOff()), 12000);
    const pendingAfter = await mine();
    const stillPending = pendingAfter.some((m) => /sent while the stream was down/.test(m.text || '') && m.pending);
    check('a pending send survives a resync, and is still pending',
      gapForSend && pendingRow && renumbered > 0 && resyncedSend && stillPending &&
      pendingAfter.length === pendingBefore.length,
      `gap: ${gapForSend}, id inside the range: ${renumbered}, pending before: ${JSON.stringify(pendingBefore)}, after: ${JSON.stringify(pendingAfter)}`);
    await post('/test/hold-send', { hold: false });
    await sleep(600);

    // ---- 3c. an edit that happened during the gap wins ---------------------
    await open();
    const editTarget = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#messages .msg[data-id]')].map((el) => Number(el.dataset.id));
      return rows.length > 1 ? rows[1] : 0;
    });
    await kill();
    const gapForEdit = await waitFor(() => dotOff(), 5000);
    await world({ edit: { id: editTarget, text: 'edited while you were away' } });
    await restore();
    const edited = await waitFor(async () => {
      const r = await row(editTarget);
      return !!r && /edited while you were away/.test(r.text);
    }, 12000);
    check('an edit that happened during the gap replaces the stale text',
      gapForEdit && edited,
      `id ${editTarget}, gap: ${gapForEdit}, replaced: ${edited}`);

    // ---- 3c2. an edit OLDER than what the page holds does not win ----------
    // The other direction of the same rule: a reply carrying stale text must not
    // overwrite what the reader is looking at.
    await open();
    const staleTarget = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#messages .msg[data-id]')].map((el) => Number(el.dataset.id));
      return rows.length > 2 ? rows[2] : 0;
    });
    // A known positive newer local edit first, so the stale reply is strictly
    // older rather than merely not-newer: an explicit edit_ts of 0 on a row that
    // has never been edited is EQUAL, which proves a different thing.
    const localEdit = await page.evaluate((id) => {
      const row = state.messages.find((m) => m.msg_id === id);
      if (!row || !row.text) return 0;
      row.edit_ts = Math.floor(Date.now() / 1000);
      return row.edit_ts;
    }, staleTarget);
    const textBeforeStale = await page.evaluate((id) =>
      (state.messages.find((m) => m.msg_id === id) || {}).text || '', staleTarget);
    await kill();
    const gapForStale = await waitFor(() => dotOff(), 5000);
    await world({ edit: { id: staleTarget, text: 'stale text that must not win', edit_ts: Math.max(1, localEdit - 30) } });
    await restore();
    const staleResynced = await waitFor(async () => !(await dotOff()), 12000);
    const textAfterStale = await page.evaluate((id) =>
      (state.messages.find((m) => m.msg_id === id) || {}).text || '', staleTarget);
    check('an older edit does not overwrite what the page holds',
      gapForStale && staleResynced && localEdit > 0 && !!textBeforeStale && textBeforeStale === textAfterStale,
      `id ${staleTarget}, local edit_ts: ${localEdit}, before: ${JSON.stringify(textBeforeStale)}, after: ${JSON.stringify(textAfterStale)}`);

    // ---- 3d. a row outside the reply's range survives ---------------------
    // The reply covers the latest page. A row the page holds from further back
    // is legitimately absent from it, and treating "absent" as "deleted" would
    // empty the reader's history on the first resync.
    await open();
    const oldRow = await page.evaluate(() => {
      const lowest = Math.min(...state.messages.map((m) => m.msg_id));
      const fake = { ...state.messages[0], msg_id: Math.max(1, lowest - 500), text: 'an older message outside the reply' };
      state.messages.unshift(fake);
      renderMessages();
      return fake.msg_id;
    });
    await kill();
    const gapForOld = await waitFor(() => dotOff(), 5000);
    await restore();
    const resyncedOld = await waitFor(async () => !(await dotOff()), 12000);
    const oldSurvived = await page.evaluate((id) => state.messages.some((m) => m.msg_id === id), oldRow);
    check('a row outside the reply\'s range survives the resync',
      gapForOld && resyncedOld && oldSurvived,
      `id ${oldRow}, gap: ${gapForOld}, survived: ${oldSurvived}`);

    // ---- 3e. a window read that fails is not a caught-up page ---------------
    await open();
    await kill();
    const gapForWindow = await waitFor(() => dotOff(), 5000);
    await post('/test/fail-window', { seconds: 20 });
    await restore();
    const windowFailed = await waitFor(async () => (await dotOff()) && (await banner()).shown, 12000);
    const windowSaid = await banner();
    check('a resync whose window read fails ends suspect and says so',
      gapForWindow && windowFailed && /out of date/i.test(windowSaid.text),
      `gap: ${gapForWindow}, suspect and saying: ${windowFailed}, banner: ${JSON.stringify(windowSaid.text)}`);
    await post('/test/fail-window', { seconds: 0 });

    // ---- 3f. a status that left before the identity changed does not win ----
    // The reply is delayed, a newer identity arrives while it is in flight, and
    // the page must end on the NEW identity rather than being reverted to the
    // one the reply was written for.
    await open();
    const startId = await page.evaluate(() => String(state.status?.self?.id ?? ''));
    await kill();
    const gapForStatus = await waitFor(() => dotOff(), 5000);
    await post('/test/state-delay', { ms: 5000 });
    await restore();
    // The event has to arrive over the stream, so the stream has to be back
    // first - a published event with no subscriber is an event nobody gets. The
    // status is held for five seconds so there is room for both.
    const streamBack = await waitFor(() => page.evaluate(() =>
      fetch('/test/stream-state').then((r) => r.json()).then((s) => s.subscribers > 0)), 9000);
    await post('/test/state', { state: 'ready', self_id: 777001 });
    const newerArrived = await waitFor(() => page.evaluate(() => String(state.status?.self?.id ?? '') === '777001'), 8000);
    // Past the delayed reply, or the case reads the identity before the stale
    // answer has landed and passes without ever exercising the guard.
    await sleep(6000);
    const settledId = await page.evaluate(() => String(state.status?.self?.id ?? ''));
    await post('/test/state-delay', { ms: 0 });
    check('a status that left before the identity changed does not replace it',
      gapForStatus && streamBack && newerArrived && settledId === '777001' && startId !== '777001',
      `start ${startId}, stream back: ${streamBack}, newer arrived: ${newerArrived}, settled on ${settledId}`);
    // Back to the account the rest of the suite runs as: the switch retired the
    // chat, and the cases after this one open it again.
    await post('/test/state', { state: 'ready', self_id: Number(startId) });
    await waitFor(() => page.evaluate((id) => String(state.status?.self?.id ?? '') === id, startId), 8000);
    await sleep(400);

    // ---- 4. nothing the reader was doing is disturbed ----------------------
    await open();
    await page.evaluate(() => { document.getElementById('messages').scrollTop = 160; });
    await page.click('#composer');
    await page.type('#composer', 'half a thought');
    const typed = await page.evaluate(() => {
      const c = document.querySelector('#composer');
      c.setSelectionRange(6, 6);
      return { value: c.value, caret: c.selectionStart, scroll: document.getElementById('messages').scrollTop };
    });
    const menuId = await page.evaluate(() => {
      const el = document.querySelector('#messages .msg[data-id]');
      if (!el) return 0;
      el.tabIndex = -1;
      el.focus({ preventScroll: true });
      return Number(el.dataset.id);
    });
    await page.keyboard.down('Shift');
    await page.keyboard.press('F10');
    await page.keyboard.up('Shift');
    await sleep(200);
    const menuOpenBefore = await page.evaluate(() => !document.querySelector('#message-menu').hidden);
    await kill();
    // Wait for the gap to be real before restoring, for the same reason case 3
    // does: the fixture reaps its streams on a 50ms tick, and a restore that
    // lands first means no stream ever closed and no resync ever ran - which
    // would let this case pass with the composer untouched because nothing
    // happened at all.
    const gapSeen = await waitFor(() => dotOff(), 5000);
    await restore();
    // The dot coming back on is the resync completing: it is cleared at the end
    // of runResync, after the merge and the paint. Waiting for it rather than
    // sleeping means a slow runner cannot pass this case with the composer
    // clobbered and the resync still in flight - and the result is ASSERTED,
    // because a wait whose boolean is thrown away passes when the thing never
    // happens at all. This case has been trivially true three times for exactly
    // that reason; the mutation that catches it is "the resync never completes".
    const resyncFinished = await waitFor(async () => !(await dotOff()), 12000);
    const kept = await page.evaluate(() => {
      const c = document.querySelector('#composer');
      return {
        value: c.value,
        caret: c.selectionStart,
        scroll: document.getElementById('messages').scrollTop,
        menuOpen: !document.querySelector('#message-menu').hidden,
      };
    });
    check('a resync leaves the composer, the caret, the scroll and an open menu alone',
      gapSeen && resyncFinished && kept.value === typed.value && kept.caret === typed.caret &&
      Math.abs(kept.scroll - typed.scroll) <= 2 && kept.menuOpen === menuOpenBefore,
      `gap seen: ${gapSeen}, resync finished: ${resyncFinished}, typed ${JSON.stringify(typed)}, kept ${JSON.stringify(kept)}, menu before: ${menuOpenBefore}`);
    await page.keyboard.press('Escape');

    // ---- 5. a resync that cannot read the status --------------------------
    // A fresh page for this case: the earlier cases have each taken the stream
    // down and up, and a case about the resync's failure path must not inherit
    // whatever the browser's connection pool is doing after six gaps.
    // Same page as the other cases, on purpose: a fresh tab was tried and it
    // did not reliably report the stream error, which made this case skip its
    // subject entirely. The page that has already survived six gaps is the one
    // whose error path is known to work.
    await open();
    await kill();
    // The kill has to take effect before the restore, or the fixture never closes
    // a stream and the page never sees an error: the stub reaps its streams every
    // 50ms, and a restore that lands first leaves `down` false throughout. Case 3
    // waits for the dot; this case waits for the same thing, for the same reason.
    const wentDown = await waitFor(() => dotOff(), 5000);
    // Armed after the gap is real and only for the resync that follows it: an
    // arm set before the tab opens is spent by the page's own boot read, and a
    // short one expires while the stream is still coming back.
    await post('/test/fail-state', { seconds: 20 });
    const probe = await page.evaluate(() => fetch('/api/state').then((r) => r.status));
    await restore();
    const suspect = await waitFor(async () => (await dotOff()) && (await banner()).shown, 12000);
    const said = await banner();
    await sleep(2000);
    const stillSaid = await banner();
    check('a resync that cannot read the status ends suspect and says so once',
      wentDown && probe === 503 && suspect && said.shown && stillSaid.shown && stillSaid.text === said.text,
      `down seen: ${wentDown}, armed read: ${probe}, suspect: ${suspect}, first: ${JSON.stringify(said)}, after 2s: ${JSON.stringify(stillSaid)}`);
    await post('/test/fail-state', { seconds: 0 });

    // ---- 10. a gap with no chat open ---------------------------------------
    // The reader is on the list, not in a chat. The stream blips and comes back:
    // the page has to end up caught up and quiet. It used to end up saying
    // "Your chats may be out of date. Retry" forever, because the window resync
    // answered `false` for "there is no window" and the caller read that as the
    // read having failed - a condition that never changes, so the retry could
    // never succeed.
    //
    // A fresh page on purpose. The page above has been through nine gaps and two
    // armed failures; a resync still in flight from one of them is a flag that is
    // not this case's to observe, and the first version of this case failed on
    // that page while the same steps on a clean page come back clean.
    await page.close();
    page = await browser.newPage();
    await page.setViewport({ width: 1100, height: 800 });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(root + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { visible: true });
    const listBefore = await page.evaluate(() =>
      !!document.querySelector('#chatlist .row[data-peer="channel:904"]'));
    await kill();
    // The generation, not the dot. On the list the dot can be off for its own
    // reasons, and a case that waits for it can run its whole assertion on a
    // page that never saw a gap - which is what the first version did: it
    // reported gen 0 and suspect false after the run. The generation only moves
    // in the stream's error handler, so it is the one fact that says the gap
    // happened.
    const listDown = await waitFor(() => page.evaluate(() => resyncState.generation > 0), 5000);
    // Armed only after the stream is down, so the row cannot arrive from
    // anything the page did on its own.
    await post('/test/resync-list', { text: 'posted while the stream was down' });
    await restore();
    const listRow = await waitFor(() => page.evaluate(() =>
      !!document.querySelector('#chatlist .row[data-peer="channel:904"]')), 12000);
    // Settle: the banner is debounced 4000ms, so a page that was going to say
    // something has said it by now.
    await sleep(5000);
    const listSaid = await banner();
    const listDot = await dotOff();
    const listActive = await page.evaluate(() => ({ active: state.active, status: state.status?.state, suspect: resyncState.suspect, gen: resyncState.generation }));
    check('a gap with no chat open comes back clean and the list is caught up',
      listDown && !listBefore && listRow && !listSaid.shown && !listDot,
      `down: ${listDown}, row before: ${listBefore}, row after: ${listRow}, banner: ${JSON.stringify(listSaid)}, dot off: ${listDot}, page: ${JSON.stringify(listActive)}`);
    await post('/test/resync-list-clear').catch(() => {});

    // ---- 11. a reply the core could not refresh ----------------------------
    // server.go answers 200 with the cached page and refresh_failed: true when
    // the live read did not happen. The body is non-empty, so a resync that only
    // looks at the body counts a cached reply as a completed one and clears the
    // dot on data nobody refreshed - the same lie this mechanism exists to
    // prevent, one field over.
    await open();
    await kill();
    const refDown = await waitFor(() => dotOff(), 5000);
    await post('/test/refresh-failed', { seconds: 20 });
    await restore();
    const refSuspect = await waitFor(async () => (await dotOff()) && (await banner()).shown, 12000);
    const refSaid = await banner();
    const refState = await page.evaluate(() => ({ suspect: resyncState.suspect, gen: resyncState.generation }));
    await post('/test/refresh-failed', { seconds: 0 });
    check('a cached reply the core could not refresh does not count as caught up',
      refDown && refSuspect && refSaid.shown,
      `down: ${refDown}, still suspect and saying: ${refSuspect}, banner: ${JSON.stringify(refSaid)}, page: ${JSON.stringify(refState)}`);

    check('no uncaught page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  } catch (err) {
    check('the harness itself completed', false, String((err && err.message) || err).slice(0, 300));
  } finally {
    await restore().catch(() => {});
    await browser.close();
  }

  for (const r of results) console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.detail ? '  [' + r.detail + ']' : ''));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  if (failed) process.exitCode = 1;
})();
