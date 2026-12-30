// The resync's window read, and the events that land while it is in flight.
//
// The merge adopts the reply's window as if nothing happened between the read
// leaving and landing. If a delete arrives from the restored stream in that
// interval, the older reply puts the row back: the reader sees a message they
// watched disappear come back to life.
//
// The interval has to be deterministic or the case proves nothing: a sleep would
// pass whenever the timing fell the wrong way, and a green case on a defect is
// worse than no case. So the fixture holds the window read open at a point the
// harness controls (/test/window-hold), the event is delivered while it is held
// (/test/publish), and only then is the read released (/test/window-release).
//
//   node test/ui/resync-journal.js http://127.0.0.1:PORT/#peer=user:1
const puppeteer = require('puppeteer-core');

const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const url = process.argv[2] || 'http://127.0.0.1:8980/#peer=user:1';
  const root = new URL(url).origin;
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 800 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  const post = (path, body) => page.evaluate(({ root, path, body }) =>
    fetch(root + path, { method: 'POST', body: JSON.stringify(body || {}) }).then((r) => r.json()),
    { root, path, body });

  const waitFor = async (fn, ms, label) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await fn()) return true;
      await sleep(50);
    }
    return false;
  };

  const rowShown = (id) => page.evaluate((id) =>
    !!document.querySelector(`#messages .msg[data-id="${id}"]`), id);
  const textOf = (id) => page.evaluate((id) => {
    const el = document.querySelector(`#messages .msg[data-id="${id}"]`);
    return el ? el.textContent : '';
  }, id);
  const generation = () => page.evaluate(() => resyncState.generation);
  // The fixture answers its /test/ routes on POST, so this asks the same way.
  const heldWaiting = () => page.evaluate((root) =>
    fetch(root + '/test/window-state', { method: 'POST', body: '{}' })
      .then((r) => r.json()).then((s) => s.waiting || 0), root);
  // An event can only be delivered to a stream that is open: the page's own
  // reconnect is a separate step from the resync starting, so the case waits for
  // a subscriber rather than assuming one.
  const subscribers = () => page.evaluate((root) =>
    fetch(root + '/test/stream-state', { method: 'POST', body: '{}' })
      .then((r) => r.json()).then((s) => s.subscribers || 0), root);

  // One scenario: hold the window reply, deliver one event while it is held,
  // release it, and require the event's fact to still hold afterwards. The four
  // kinds are separate because a journal written around one of them usually
  // turns out to be a journal of that one: a delete says "this id is gone", and
  // a retired stand-in says "this row became that row", which is not the same
  // statement.
  // The channel cases move state.active; the chat window has to be opened again
  // the way a reader would, or the next case measures a window nobody is in.
  const openChatAgain = async () => {
    // A goto to the same path with a different hash does not reload the page, so
    // the channel window the previous case left open would still be open. The
    // reload is what puts the reader back in the chat.
    await page.evaluate(() => { location.hash = '#peer=user:1'; });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#messages .msg', { visible: true });
    await sleep(600);
  };
  const scenario = async (name, { prepare, publish, observed, settled, detail }) => {
    if (prepare) await prepare();
    // The generation is cumulative, so each scenario has to see it move from
    // where it stood, not merely be above zero: the first scenario would
    // otherwise make every later one look as though its gap had happened.
    const gen0 = await generation();
    await post('/test/stream-kill');
    const down = await waitFor(async () => (await generation()) > gen0, 5000);
    await post('/test/window-hold');
    await post('/test/stream-restore');
    // The hold has to belong to the resync's own window read, not to some other
    // read the page issued on its way back: `running` is the resync's own flag.
    // And an event can only be delivered to a stream that is open, so the case
    // waits for a subscriber rather than assuming one.
    // A read that is not the resync's can consume the arm on the way back, so the
    // arm is renewed until a blocked read belongs to a running resync. Renewing
    // is harmless: the event is already clear while a read is blocked.
    let held = false;
    for (let i = 0; i < 40 && !held; i++) {
      held = (await heldWaiting()) > 0 && (await subscribers()) > 0 &&
        await page.evaluate(() => resyncState.running === true);
      if (!held) { await sleep(400); await post('/test/window-hold').catch(() => {}); }
    }
    await post('/test/publish', publish);
    const landed = await waitFor(observed, 5000);
    await post('/test/window-release');
    await waitFor(async () => (await heldWaiting()) === 0, 5000);
    await sleep(1200);
    const survived = await settled();
    check(name, down && held && landed && survived,
      `gap: ${down}, read held: ${held}, event landed: ${landed}, survived the release: ${survived}${detail ? ', ' + detail : ''}`);
    await post('/test/resync-world-clear').catch(() => {});
  };

  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#messages .msg', { visible: true });
    await sleep(600);

    // 1. An ordinary delete must not be resurrected by the older reply.
    await scenario('an ordinary delete that landed during the reply is not resurrected', {
      publish: { name: 'delete', payload: { peer_key: 'user:1', ids: [404] } },
      observed: async () => !(await rowShown(404)),
      settled: async () => !(await rowShown(404)),
    });

    // 2. A newer edit must win over the text the reply still carries.
    await scenario('a newer edit that landed during the reply wins', {
      publish: { name: 'message', payload: { peer_key: 'user:1', edited: true, message: {
        peer_key: 'user:1', msg_id: 402, text: 'edited while the reply was in flight',
        sender_key: 'user:1', ts: Math.floor(Date.now() / 1000) - 60, edit_ts: Math.floor(Date.now() / 1000),
        media_kind: '', media_json: '', out: false, reply_to: 0, reactions: '' } } },
      observed: async () => (await textOf(402)).includes('edited while the reply was in flight'),
      settled: async () => (await textOf(402)).includes('edited while the reply was in flight'),
    });

    // 3. A row that lands INSIDE the reply's range while the reply is in flight.
    //    This is the variant that bites: the merge drops a server row inside the
    //    range that the reply does not carry, because that is how it learns a row
    //    was deleted - so a row that arrived after the reply was cut is thrown
    //    away with the deletions. A row outside the range survives either way and
    //    would have measured nothing. 407 is dropped from the fixture first so
    //    the reply genuinely does not contain it.
    await scenario('a row that landed inside the reply range survives', {
      prepare: async () => { await post('/test/drop-row', { msg_id: 407 }); },
      publish: { name: 'message', payload: { peer_key: 'user:1', message: {
        peer_key: 'user:1', msg_id: 407, text: 'arrived while the reply was in flight',
        sender_key: 'user:1', ts: Math.floor(Date.now() / 1000), edit_ts: 0,
        media_kind: '', media_json: '', out: false, reply_to: 0, reactions: '' } } },
      observed: async () => rowShown(407),
      settled: async () => rowShown(407),
    });

    // 4. A stand-in this machine made, replaced by the row it was standing in
    //    for. The stand-in is placed in the page's own state rather than sent
    //    through the composer, because the send path has its own cases; what
    //    this case is about is the merge deciding what to do with a local row
    //    the reply does not contain.
    const STAND_IN = { peer_key: 'user:1', msg_id: 9900001, text: 'sent while the stream was down',
      sender_key: 'user:1', ts: Math.floor(Date.now() / 1000) - 5, edit_ts: 0, media_kind: '',
      media_json: '', out: true, reply_to: 0, reactions: '', pending: true, local: true };
    await scenario('a retired stand-in is replaced rather than left behind', {
      prepare: async () => {
        await page.evaluate((row) => {
          state.messages.push(row);
          renderMessages();
        }, STAND_IN);
        await waitFor(() => page.evaluate((id) =>
          !!document.querySelector(`#messages .msg[data-id="${id}"]`), STAND_IN.msg_id), 3000);
      },
      publish: { name: 'message', payload: { peer_key: 'user:1', message: {
        ...STAND_IN, msg_id: 9201, pending: false, local: false } } },
      observed: async () => page.evaluate((id) =>
        !state.messages.some((m) => m.msg_id === id), STAND_IN.msg_id),
      settled: async () => page.evaluate((id) =>
        !state.messages.some((m) => m.msg_id === id), STAND_IN.msg_id),
      detail: 'the stand-in is gone from the page state',
    });

    // 4b. A delete with no peer. Telegram's common ID sequence carries these, and
    //     a removal is the one effect that is safe without attribution: it can
    //     only remove. Recording it is what keeps the reply from resurrecting a
    //     row the reader watched go, and it is not the same decision as an upsert,
    //     whose presence and content depend on which chat it belongs to.
    await scenario('a delete with no peer still removes its row', {
      publish: { name: 'delete', payload: { ids: [405] } },
      observed: async () => !(await rowShown(405)),
      settled: async () => !(await rowShown(405)),
    });

    // 4c. The same peer, a different topic. A forum's topic is part of which
    //     window is open, so an upsert from a sibling topic belongs to a window
    //     the reader is not looking at - the live path drops it with
    //     messageInTopic, and the journal has to ask the same question rather
    //     than the one that was noticed last.
    const inLatency = (id) => page.evaluate((id) =>
      (Array.isArray(window.__unoLatency) ? window.__unoLatency : []).some((s) => s.msgID === id), id);
    const inWindow = (id) => page.evaluate((id) => state.messages.some((m) => m.msg_id === id), id);
    const topicMessage = (id, root) => ({ name: 'message', payload: { peer_key: 'user:1', lag_ms: 9,
      received_at: Date.now(), message: { peer_key: 'user:1', msg_id: id, text: 'a topic row ' + id,
        sender_key: 'user:1', ts: Math.floor(Date.now() / 1000), edit_ts: 0, media_kind: '',
        media_json: '', out: false, reply_to: root, reply_to_top: root, forum_topic: 1, reactions: '' } } });

    await page.evaluate(() => { state.topicPeer = state.active; state.topic = 7; });
    await scenario('a message from another topic is not replayed into this one', {
      publish: topicMessage(9401, 99),
      observed: async () => inLatency(9401),
      settled: async () => !(await inWindow(9401)),
      detail: 'delivered, and not in the window the reader is in',
    });
    await scenario('a message from this topic is replayed into it', {
      publish: topicMessage(9402, 7),
      observed: async () => inLatency(9402),
      settled: async () => inWindow(9402),
      detail: 'delivered, and in the window the reader is in',
    });
    await page.evaluate(() => { state.topic = 0; state.topicPeer = ''; });

    // 5. A message for ANOTHER chat, delivered while this window's reply is held.
    //    The journal must not replay it: replaying through the whole event path
    //    would run that chat's notification and latency work a second time, which
    //    the reader sees as a count that went up for a message they were already
    //    told about. The measure is that one delivery produces exactly one sample
    //    and one notification, held or not.
    const counters = () => page.evaluate(() => ({
      notifs: state.notifications.length,
      samples: (Array.isArray(window.__unoLatency) ? window.__unoLatency : []).length,
    }));
    const otherChatMessage = (id, text) => ({ name: 'message', payload: { peer_key: 'chat:3', lag_ms: 12,
      received_at: Date.now(), message: { peer_key: 'chat:3', msg_id: id, text, sender_key: 'user:2',
        ts: Math.floor(Date.now() / 1000), edit_ts: 0, media_kind: '', media_json: '', out: false,
        reply_to: 0, reactions: '' } } });

    // One delivery, no gap: this is what "exactly once" looks like on this page.
    const base = await counters();
    await post('/test/publish', otherChatMessage(9301, 'a message in another chat'));
    await waitFor(async () => (await counters()).samples === base.samples + 1, 5000);
    await sleep(400);
    const once = await counters();
    const oneDelivery = once.samples === base.samples + 1 && once.notifs === base.notifs + 1;

    // The same delivery, but while this window's reply is held open.
    const gen0 = await generation();
    await post('/test/stream-kill');
    await waitFor(async () => (await generation()) > gen0, 5000);
    await post('/test/window-hold');
    await post('/test/stream-restore');
    let crossHeld = false;
    for (let i = 0; i < 40 && !crossHeld; i++) {
      crossHeld = (await heldWaiting()) > 0 && (await subscribers()) > 0 &&
        await page.evaluate(() => resyncState.running === true);
      if (!crossHeld) { await sleep(400); await post('/test/window-hold').catch(() => {}); }
    }
    await post('/test/publish', otherChatMessage(9302, 'another message in another chat'));
    await waitFor(async () => (await counters()).samples === once.samples + 1, 5000);
    await post('/test/window-release');
    await waitFor(async () => (await heldWaiting()) === 0, 5000);
    await sleep(1500);
    const after = await counters();
    const deliveredOnce = after.samples === once.samples + 1 && after.notifs === once.notifs + 1;
    check('a message for another chat is delivered once, not replayed by the journal',
      oneDelivery && crossHeld && deliveredOnce,
      `one delivery moved samples by ${once.samples - base.samples} and notifications by ${once.notifs - base.notifs}; `
      + `held, the same delivery moved samples by ${after.samples - once.samples} and notifications by ${after.notifs - once.notifs}`
      + `, read held: ${crossHeld}`);

    // 9. A peer-less delete in a CHANNEL window. Telegram's common ID sequence
    //    is the user/basic-chat one: in a channel an id means nothing on its own,
    //    and the live handler refuses a peer-less delete there. The journal
    //    applies the same condition against the window it was admitted for, or a
    //    delete meant for another chat removes a channel row that has nothing to
    //    do with it.
    //
    //    Measured, and this is what makes these cases bite rather than guard: with
    //    the gate removed the same window loses both rows (rows: 0), and with it
    //    they survive (rows: 2). An earlier reading of calls: 0 was an artifact -
    //    a sandbox restore had reverted the instrumentation, not the path.
    // The delivery itself is observable, and that is what the release has to wait
    // for: a refused delete leaves no visible change, but the stream is ordered,
    // so a message published after it and seen by the page proves the delete was
    // seen too. A fixed sleep is the thing that passes here and fails under load.
    const markerSeen = (id) => page.evaluate((id) =>
      (Array.isArray(window.__unoLatency) ? window.__unoLatency : []).some((s) => s.msgID === id), id);
    const awaitDelivery = async (id) => {
      await post('/test/publish', { name: 'message', payload: { peer_key: 'channel:901', lag_ms: 5,
        received_at: Date.now(), message: { peer_key: 'channel:901', msg_id: id, text: 'delivery marker',
          sender_key: 'channel:901', ts: Math.floor(Date.now() / 1000), edit_ts: 0, media_kind: '',
          media_json: '', out: false, reply_to: 0, reactions: '' } } });
      return waitFor(() => markerSeen(id), 5000);
    };
    const channelRows = () => page.evaluate(() => state.messages
      .filter((m) => m.msg_id === 10 || m.msg_id === 12)
      .map((m) => ({ id: m.msg_id, deleted: !!m.deleted })));
    const openChannelWindow = async () => {
      // The fixture has no window for channel:901 in this mode, and an empty
      // reply returns before the merge.
      await post('/test/seed-window', { peer: 'channel:901', ids: [10, 12] });
      await page.evaluate(() => {
        state.active = 'channel:901';
        state.topic = 0; state.topicPeer = '';
        state.messages = [
          { peer_key: 'channel:901', msg_id: 10, text: 'first channel row', sender_key: 'channel:901',
            ts: 1000, edit_ts: 0, media_kind: '', media_json: '', out: false, reply_to: 0, reactions: '' },
          { peer_key: 'channel:901', msg_id: 12, text: 'second channel row', sender_key: 'channel:901',
            ts: 1001, edit_ts: 0, media_kind: '', media_json: '', out: false, reply_to: 0, reactions: '' },
        ];
        renderMessages();
      });
      await waitFor(async () => (await channelRows()).length === 2, 3000);
    };
    await openChannelWindow();
    await scenario('a peer-less delete does not remove rows in a channel window', {
      publish: { name: 'delete', payload: { ids: [10, 12] } },
      // Release only once the stream has delivered past the delete.
      observed: async () => awaitDelivery(9403),
      settled: async () => (await channelRows()).length === 2,
      detail: 'both channel rows still live',
    });
    await openChannelWindow();
    await scenario('a peer-less kept delete does not mark channel rows deleted', {
      publish: { name: 'delete', payload: { ids: [10], kept: true } },
      observed: async () => awaitDelivery(9404),
      settled: async () => (await channelRows()).every((r) => !r.deleted),
      detail: 'no channel row marked deleted',
    });
    await openChannelWindow();
    await scenario('a delete that names the channel does remove its row', {
      publish: { name: 'delete', payload: { peer_key: 'channel:901', ids: [12] } },
      observed: async () => (await channelRows()).length === 1,
      settled: async () => (await channelRows()).length === 1,
      detail: 'the named row went, the other stayed',
    });
    await page.evaluate(() => { state.active = 'user:1'; });

    // 12. A second gap while the reply is held. The reply that arrives after it is
    //     an answer to a question nobody is asking any more: it must not be
    //     published. The row is dropped from the fixture first, so a reply that was
    //     applied would take it off the page - which is what the mutation does.
    // A row seeded for this case and loaded before it is dropped: the page has to
    // be holding it for a reply that omits it to be able to take it away, and a
    // row from the shared fixture may already be gone by this point in the run.
    await post('/test/seed-window', { peer: 'user:1', ids: [411], text: 'the row the stale reply would drop' });
    await openChatAgain();
    await post('/test/drop-row', { msg_id: 411 });
    const hadRow = await rowShown(411);
    const secondGen = await generation();
    await post('/test/stream-kill');
    await waitFor(async () => (await generation()) > secondGen, 5000);
    await post('/test/window-hold');
    await post('/test/stream-restore');
    let secondHeld = false;
    for (let i = 0; i < 40 && !secondHeld; i++) {
      secondHeld = (await heldWaiting()) > 0 && (await subscribers()) > 0 &&
        await page.evaluate(() => resyncState.running === true);
      if (!secondHeld) { await sleep(400); await post('/test/window-hold').catch(() => {}); }
    }
    // The second gap, while the first reply is still in flight.
    const gapGen = await generation();
    await post('/test/stream-kill');
    const secondGap = await waitFor(async () => (await generation()) > gapGen, 5000);
    await post('/test/stream-restore');
    await post('/test/window-release');
    await waitFor(async () => (await heldWaiting()) === 0, 5000);
    await sleep(1500);
    const keptRow = await rowShown(411);
    const afterSecond = await page.evaluate(() => ({ gen: resyncState.generation, suspect: resyncState.suspect }));
    check('a second gap while the reply is held does not publish that reply',
      secondHeld && secondGap && keptRow,
      `row on screen before the gap: ${hadRow}, first reply held: ${secondHeld}, second gap: ${secondGap}, still on screen after: ${keptRow}, page: ${JSON.stringify(afterSecond)}`);

    // 13. The retry has to wait for the stream, not for the clock. The API answers
    //     over HTTP while the event stream is still CONNECTING, so a retry that
    //     runs inside the browser's own reconnect window reads, paints and clears
    //     the suspect flag against a stream that is down - and the open that
    //     follows then finds nothing left to do, so everything that landed
    //     between that read and the open is never asked for. The gap here is held
    //     past the retry deadline (RESYNC_COOLDOWN_MS, 2000ms) and three things
    //     are required: still suspect, nothing painted, and the row that landed
    //     after the deadline on screen once the stream is back.
    await openChatAgain();
    const retryPreGen = await generation();
    await post('/test/stream-kill');
    const retryFirstGap = await waitFor(async () => (await generation()) > retryPreGen, 5000);
    await post('/test/window-hold');
    await post('/test/stream-restore');
    let retryHeld = false;
    for (let i = 0; i < 40 && !retryHeld; i++) {
      retryHeld = (await heldWaiting()) > 0 && (await subscribers()) > 0 &&
        await page.evaluate(() => resyncState.running === true);
      if (!retryHeld) { await sleep(400); await post('/test/window-hold').catch(() => {}); }
    }
    // The second gap, and this time the stream stays down.
    const retryGen = await generation();
    await post('/test/stream-kill');
    const retrySecondGap = await waitFor(async () => (await generation()) > retryGen, 5000);
    await post('/test/window-release');
    await waitFor(async () => (await heldWaiting()) === 0, 5000);
    // A row that lands while the stream is down, so a read here would paint it.
    await post('/test/seed-window', { peer: 'user:1', ids: [4501], text: 'seeded while the stream was down' });
    // Past the retry deadline with the stream still down: no read, no paint, no
    // claim to be caught up.
    await sleep(2600);
    const retryDown = await page.evaluate(() => ({ suspect: resyncState.suspect, running: resyncState.running }));
    const retryPainted = await rowShown(4501);
    // A row that lands after the deadline: only the open can bring it.
    await post('/test/seed-window', { peer: 'user:1', ids: [4502], text: 'seeded after the retry deadline' });
    await post('/test/stream-restore');
    const retryCame = await waitFor(() => rowShown(4502), 9000);
    const retryCleared = await waitFor(() => page.evaluate(() => resyncState.suspect === false), 6000);
    check('a retry while the stream is still down does not read, paint or claim to be caught up',
      retryFirstGap && retryHeld && retrySecondGap && retryDown.suspect && !retryPainted &&
      retryCame && retryCleared,
      `first gap: ${retryFirstGap}, reply held: ${retryHeld}, second gap: ${retrySecondGap}, `
      + `past the retry deadline: ${JSON.stringify(retryDown)}, row seeded while down painted: ${retryPainted}, `
      + `row from the open: ${retryCame}, caught up after the open: ${retryCleared}`);

    check('no uncaught page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  } catch (err) {
    check('the harness itself completed', false, String((err && err.message) || err).slice(0, 300));
  } finally {
    await post('/test/window-release').catch(() => {});
    await post('/test/stream-restore').catch(() => {});
    await browser.close();
  }

  for (const r of results) console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.detail ? '  [' + r.detail + ']' : ''));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  if (failed) process.exitCode = 1;
})();
