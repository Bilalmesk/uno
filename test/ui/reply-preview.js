const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A quote prints who wrote the message it quotes and its first line the moment
// the row exists, from what this device holds. This drives the page's own
// history path - the core's answer goes in through applyHistory, which is what
// merges it - rather than setting the state by hand, so a page that stopped
// reading the answer fails here.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1100, height: 800 });
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.goto(process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForFunction(() => state.status?.state === 'ready');

    // One page, through applyHistory: the reply is on it, the message it quotes
    // is not, and the core's answer carries the quote's name and first line.
    const load = (replies) => page.evaluate((replies) => {
      const peer = { key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Bilal' };
      state.peers[peer.key] = peer;
      if (!state.dialogs.some((d) => d.peer.key === peer.key)) {
        state.dialogs.push({ peer, dialog: { peer_key: peer.key, top_message: 900, unread: 0, read_inbox: 900 } });
      }
      state.active = peer.key;
      // Each case starts from a page with no answers merged yet.
      state.replies = { ...(state.replies || {}), [replyScope(peer.key)]: {} };
      applyHistory(peer.key, {
        messages: [{ peer_key: 'user:1', msg_id: 900, sender_key: 'user:1', ts: 1765000200, out: false,
          text: 'a reply', media_kind: '', media_json: '', reply_to: 900001, edit_ts: 0 }],
        peers: { 'user:1': peer },
        replies,
      }, []);
      renderMessages();
      const el = document.querySelector('.msg[data-id="900"] .quote');
      return el ? { name: el.querySelector('.quote-name')?.textContent, text: el.querySelector('.quote-text')?.textContent } : null;
    }, replies);

    // 1. The answer that came with the page is what the quote draws.
    const shown = await load({ 900001: { name: 'Bilal', text: 'the original line', out: false } });
    assert.ok(shown, 'the reply carries a quote');
    assert.equal(shown.name, 'Bilal', `the quote names the writer from the answer: ${JSON.stringify(shown)}`);
    assert.equal(shown.text, 'the original line', `the quote carries the first line: ${JSON.stringify(shown)}`);

    // 2. The account's own message says You.
    const own = await load({ 900001: { name: 'Bilal', text: 'mine', out: true } });
    assert.equal(own.name, 'You', `the quote names the account as You: ${JSON.stringify(own)}`);

    // 3. A media message with no text says what it is.
    const media = await load({ 900001: { name: 'Bilal', text: '', kind: 'photo', out: false } });
    assert.equal(media.text, 'photo', `a media quote says what it is: ${JSON.stringify(media)}`);

    // 4. A quote whose original the page does not hold loads it in place. The
    //    row starts neutral - no invented line, and nothing that tells the
    //    reader to press - and then carries the name and the first line the
    //    core answers with.
    const unknown = await load({});
    assert.equal(unknown.name, 'Reply', `a quote with nothing known yet is neutral: ${JSON.stringify(unknown)}`);
    assert.equal(unknown.text, '', `and invents no line: ${JSON.stringify(unknown)}`);
    const filled = await page.evaluate(async () => {
      await new Promise((r) => setTimeout(r, 600));
      const el = document.querySelector('.msg[data-id="900"] .quote');
      return {
        name: el.querySelector('.quote-name')?.textContent,
        text: el.querySelector('.quote-text')?.textContent,
        pending: el.dataset.preview || '',
        press: document.body.textContent.includes('Press to load'),
      };
    });
    assert.equal(filled.name, 'Karim', `the row names the writer it fetched: ${JSON.stringify(filled)}`);
    assert.equal(filled.text, 'the line from the message that was quoted', `and carries the first line: ${JSON.stringify(filled)}`);
    assert.equal(filled.pending, '', 'the row is no longer waiting');
    assert.equal(filled.press, false, 'nothing on the page tells the reader to press');

    // 5. Answers are keyed by chat as well as by id: a message id only means
    //    something inside its chat.
    const scoped = await page.evaluate(() => {
      const here = replyScope('user:1'), there = replyScope('user:99');
      state.replies[there] = { 900001: { name: 'Someone else', text: 'a different chat', out: false } };
      const before = state.replies[here];
      delete state.replies[here];
      state.messages = state.messages.map((m) => ({ ...m, peer_key: 'user:99' }));
      renderMessages();
      const el = document.querySelector('.msg[data-id="900"] .quote');
      const text = el?.querySelector('.quote-text')?.textContent;
      state.messages = state.messages.map((m) => ({ ...m, peer_key: 'user:1' }));
      state.replies[here] = before;
      renderMessages();
      return text;
    });
    assert.equal(scoped, 'a different chat', `the answer is read under the message's own chat: ${scoped}`);

    // 6. The answer belongs to an account as well as a chat: switching account
    //    must not show the previous account's quote. The read path is what is
    //    asserted, so the row cache cannot hide it.
    const accountScoped = await page.evaluate(() => {
      const message = state.messages.find((m) => m.msg_id === 900);
      const self = state.status.self;
      // This account knows the quoted message.
      state.replies[replyScope('user:1')] = { 900001: { name: 'Bilal', text: 'the original line', out: false } };
      const mine = quoteHTML(message);
      state.status.self = { ...self, id: Number(self.id) + 1 };
      const theirs = quoteHTML(message);
      const scopesDiffer = replyScope('user:1') !== `${self.id}|user:1`;
      state.status.self = self;
      return { mine, theirs, scopesDiffer };
    });
    assert.ok(accountScoped.scopesDiffer, 'the scope carries the account');
    assert.match(accountScoped.mine, /the original line/, `this account reads its own answer: ${accountScoped.mine}`);
    assert.doesNotMatch(accountScoped.theirs, /the original line/, `another account does not: ${accountScoped.theirs}`);
    assert.match(accountScoped.theirs, /data-preview="pending"/, `and its quote waits for its own: ${accountScoped.theirs}`);

    // 7. A page that lands after the reader left its chat puts nothing into the
    //    state they are looking at - not its answers, and not its messages. The
    //    page carries both, so a guard on one of them leaves the other drawn.
    const stale = await page.evaluate(() => {
      state.active = 'user:1';
      renderMessages();
      const repliesBefore = JSON.stringify(state.replies);
      const messagesBefore = JSON.stringify(state.messages);
      const screenBefore = document.querySelector('#messages').innerHTML;
      applyHistory('user:2', {
        messages: [{ peer_key: 'user:2', msg_id: 700, sender_key: 'user:2', ts: 1765000900, out: false,
          text: 'from another chat', media_kind: '', media_json: '', reply_to: 900001, edit_ts: 0 }],
        peers: { 'user:2': { key: 'user:2', kind: 'user', id: 2, access_hash: 0, title: 'Someone else' } },
        replies: { 900001: { name: 'Stale', text: 'stale line', out: false } },
      }, []);
      return {
        repliesSame: JSON.stringify(state.replies) === repliesBefore,
        messagesSame: JSON.stringify(state.messages) === messagesBefore,
        screenSame: document.querySelector('#messages').innerHTML === screenBefore,
        leakedReply: JSON.stringify(state.replies).includes('stale line'),
        leakedMessage: state.messages.some((m) => m.msg_id === 700),
      };
    });
    assert.ok(stale.repliesSame && !stale.leakedReply, `a stale page merges no answers: ${JSON.stringify(stale)}`);
    assert.ok(stale.messagesSame && !stale.leakedMessage, `a stale page draws no messages: ${JSON.stringify(stale)}`);
    assert.ok(stale.screenSame, `a stale page leaves the screen as it was: ${JSON.stringify(stale)}`);

    // 8. Two channels, the same message id: A's answer must never be drawn for
    //    B's quote of a message this device does not hold.
    const twoChannels = await page.evaluate(() => {
      const load = (key, id, replyTo, replies) => {
        state.active = key;
        state.replies = { ...(state.replies || {}), [replyScope(key)]: {} };
        applyHistory(key, {
          messages: [{ peer_key: key, msg_id: id, sender_key: 'user:1', ts: 1765000300, out: false,
            text: 'a reply', media_kind: '', media_json: '', reply_to: replyTo, edit_ts: 0 }],
          peers: {},
          replies,
        }, []);
        const el = quoteHTML(state.messages.find((m) => m.msg_id === id));
        return el;
      };
      const a = load('channel:9', 500, 10, { 10: { name: 'Channel A', text: 'A line', out: false } });
      const b = load('channel:10', 500, 10, {});
      return { a, b };
    });
    assert.match(twoChannels.a, /A line/, `channel A reads its own answer: ${twoChannels.a}`);
    assert.doesNotMatch(twoChannels.b, /A line/, `channel B does not read A's: ${twoChannels.b}`);
    assert.match(twoChannels.b, /data-preview="pending"/, `and its quote waits for its own: ${twoChannels.b}`);

    // 9. A refresh that only brings new answers redraws the quotes rather than
    //    counting as no change.
    const refreshed = await page.evaluate(() => {
      state.active = 'channel:11';
      state.replies = { ...(state.replies || {}), [replyScope('channel:11')]: {} };
      const page1 = { messages: [{ peer_key: 'channel:11', msg_id: 600, sender_key: 'user:1', ts: 1765000400,
        out: false, text: 'a reply', media_kind: '', media_json: '', reply_to: 11, edit_ts: 0 }], peers: {}, replies: {} };
      applyHistory('channel:11', page1, []);
      const before = quoteHTML(state.messages.find((m) => m.msg_id === 600));
      const changed = mergeReplyPreviews(replyScope('channel:11'), { 11: { name: 'Later', text: 'a later line', out: false } });
      const after = quoteHTML(state.messages.find((m) => m.msg_id === 600));
      return { before, after, changed };
    });
    assert.equal(refreshed.changed, true, 'a new answer counts as a change, so the quote is redrawn');
    assert.match(refreshed.before, /data-preview="pending"/, `before the answer the quote waits: ${refreshed.before}`);
    assert.doesNotMatch(refreshed.before, /quote-text">[^<]/, `and carries no invented line: ${refreshed.before}`);
    assert.match(refreshed.after, /a later line/, `after the answer: ${refreshed.after}`);

    // 10. A newer page - the one a fresh message arrives on - carries its own
    //     answers. The reader walked down from a bounded window, so the message
    //     this one quotes is above it and unloaded: without the merge the
    //     newest quote on screen is the one that has to fetch its own line.
    const newerPage = await page.evaluate(async () => {
      const peer = state.peers['user:1'];
      state.active = peer.key;
      state.searchTarget = 899;
      state.replies = { ...(state.replies || {}), [replyScope(peer.key)]: {} };
      state.messages = [{ peer_key: peer.key, msg_id: 899, sender_key: 'user:1', ts: 1765000500, out: false,
        text: 'the first unread', media_kind: '', media_json: '', reply_to: 0, edit_ts: 0 }];
      state.dialogs = state.dialogs.filter((d) => d.peer.key !== peer.key);
      state.dialogs.push({ peer, dialog: { peer_key: peer.key, top_message: 900, unread: 1, read_inbox: 898 } });
      const view = { account: signedInAccount(), scope: chatMenuScope(), load: state.chatLoad, peer: peer.key, post: 899 };
      unreadJumpView = view;
      renderMessages();
      await loadNewer();
      const el = document.querySelector('.msg[data-id="900"] .quote');
      return {
        loaded: state.messages.some((m) => m.msg_id === 900),
        text: el?.querySelector('.quote-text')?.textContent || '',
        name: el?.querySelector('.quote-name')?.textContent || '',
      };
    });
    assert.ok(newerPage.loaded, `the newer page arrived: ${JSON.stringify(newerPage)}`);
    assert.notEqual(newerPage.text, 'Press to load the original message',
      `a quote on a newer page reads the answer that came with it: ${JSON.stringify(newerPage)}`);
    assert.ok(newerPage.name && newerPage.text, `the newer page's quote names and quotes: ${JSON.stringify(newerPage)}`);

    // 11. Hiding the quoted message takes its line out of the quote, and keeps
    //     it out: an answer produced before the hide can land after it, and a
    //     current answer that covers the message and leaves it out is the core
    //     saying there is nothing to print. Neither may put the line back, and
    //     neither may take an unrelated quote with it.
    const hiddenQuote = await page.evaluate(async () => {
      const peer = state.peers['user:1'];
      state.active = peer.key;
      state.searchTarget = 0;
      state.hiddenIDs = { ...(state.hiddenIDs || {}), [replyScope(peer.key)]: new Set() };
      const quoted = { peer_key: peer.key, msg_id: 901, sender_key: 'user:1', ts: 1765000600, out: false,
        text: 'the line that must go', media_kind: '', media_json: '', reply_to: 0, edit_ts: 0 };
      const reply = { peer_key: peer.key, msg_id: 902, sender_key: 'user:1', ts: 1765000610, out: false,
        text: 'a reply to it', media_kind: '', media_json: '', reply_to: 901, edit_ts: 0 };
      const other = { peer_key: peer.key, msg_id: 903, sender_key: 'user:1', ts: 1765000620, out: false,
        text: 'another reply', media_kind: '', media_json: '', reply_to: 904, edit_ts: 0 };
      const read = (id) => document.querySelector(`.msg[data-id="${id}"] .quote`)?.textContent || '';
      state.messages = [quoted, reply];
      state.replies = { ...(state.replies || {}), [replyScope(peer.key)]: { 901: { name: 'Bilal', text: 'the line that must go', kind: '', out: false } } };
      renderMessages();
      const before = read(902);
      // Produced while the original was still visible, and held until after the
      // local hide has succeeded.
      const delayed = { messages: [{ ...reply }], peers: {}, replies: { 901: { name: 'Fixture', text: 'the line that must go', out: false } }, hidden_count: 0 };
      await hideMessage(quoted, true);
      const after = read(902);
      applyHistory(peer.key, delayed, []);
      const stale = read(902);
      applyHistory(peer.key, { messages: [{ ...reply }], peers: {}, replies: {}, hidden_count: 1 }, []);
      const empty = read(902);
      // An unrelated quote on the same page must survive both of those.
      applyHistory(peer.key, {
        messages: [{ ...reply }, other], peers: {},
        replies: { 904: { name: 'Bilal', text: 'an unrelated line', out: false } }, hidden_count: 1,
      }, []);
      const unrelated = read(903);
      const keptHidden = read(902);
      // Showing it again puts the answer back when a current answer carries it.
      await hideMessage(quoted, false);
      applyHistory(peer.key, {
        messages: [{ ...reply }, other], peers: {},
        replies: { 901: { name: 'Bilal', text: 'the line that must go', out: false },
          904: { name: 'Bilal', text: 'an unrelated line', out: false } }, hidden_count: 0,
      }, []);
      const unhidden = read(902);
      // A message hidden somewhere else leaves no local record: the answer is
      // there, and then a current page covers it and leaves it out. That page is
      // the core saying there is nothing to print, and the kept answer must go.
      applyHistory(peer.key, {
        messages: [{ ...reply }, other], peers: {},
        replies: { 901: { name: 'Bilal', text: 'the line that must go', out: false },
          904: { name: 'Bilal', text: 'an unrelated line', out: false } }, hidden_count: 0,
      }, []);
      const restored = read(902);
      applyHistory(peer.key, {
        messages: [{ ...reply }, other], peers: {},
        replies: { 904: { name: 'Bilal', text: 'an unrelated line', out: false } }, hidden_count: 1,
      }, []);
      const dropped = read(902);
      return { before, after, stale, empty, unrelated, keptHidden, unhidden, restored, dropped };
    });
    assert.match(hiddenQuote.before, /the line that must go/, `the quote prints the line before the hide: ${JSON.stringify(hiddenQuote)}`);
    assert.doesNotMatch(hiddenQuote.after, /the line that must go/, `the quote stops printing a hidden message's line: ${JSON.stringify(hiddenQuote)}`);
    assert.doesNotMatch(hiddenQuote.stale, /the line that must go/, `an answer produced before the hide does not bring the line back: ${JSON.stringify(hiddenQuote)}`);
    assert.doesNotMatch(hiddenQuote.empty, /the line that must go/, `a current answer that leaves the message out does not leave the line behind: ${JSON.stringify(hiddenQuote)}`);
    assert.match(hiddenQuote.unrelated, /an unrelated line/, `an unrelated quote on the same page keeps its answer: ${JSON.stringify(hiddenQuote)}`);
    assert.doesNotMatch(hiddenQuote.keptHidden, /the line that must go/, `the hidden line stays hidden beside an unrelated answer: ${JSON.stringify(hiddenQuote)}`);
    assert.match(hiddenQuote.unhidden, /the line that must go/, `showing the message again brings its answer back: ${JSON.stringify(hiddenQuote)}`);
    assert.match(hiddenQuote.restored, /the line that must go/, `the answer is there before the covering page: ${JSON.stringify(hiddenQuote)}`);
    assert.doesNotMatch(hiddenQuote.dropped, /the line that must go/, `a covering page that leaves the message out drops the kept answer: ${JSON.stringify(hiddenQuote)}`);

    // 12. A page produced before the hide can carry the original row itself,
    //     not only the answer about it. The row must stay gone, and the count
    //     must not go back to the zero that page still remembers.
    const fullRow = await page.evaluate(async () => {
      const key = 'user:1', peer = state.peers[key];
      state.active = key; state.searchTarget = 0;
      state.hiddenIDs = { [replyScope(key)]: new Set() };
      state.showHidden = {};
      const original = { peer_key: key, msg_id: 911, sender_key: key, ts: 1765000700, out: false, text: 'SYNTHETIC-FULL-ROW', media_kind: '', media_json: '', reply_to: 0, edit_ts: 0 };
      const reply = { peer_key: key, msg_id: 912, sender_key: key, ts: 1765000710, out: false, text: 'reply', media_kind: '', media_json: '', reply_to: 911, edit_ts: 0 };
      const stale = { messages: [{ ...original }, { ...reply }], peers: {}, replies: {}, hidden_count: 0 };
      state.messages = [original, reply]; state.replies = { [replyScope(key)]: {} };
      renderMessages();
      await hideMessage(original, true);
      const immediate = !state.messages.some((m) => m.msg_id === 911);
      applyHistory(key, stale, []);
      const quote = document.querySelector('.msg[data-id="912"] .quote')?.textContent || '';
      const row = document.querySelector('.msg[data-id="911"]');
      return { immediate, resurrected: state.messages.some((m) => m.msg_id === 911), visible: !!row,
        labeled: !!row?.classList.contains('hidden-here'), quote, count: state.hiddenCount };
    });
    assert.equal(fullRow.immediate, true, `the hide removes the row at once: ${JSON.stringify(fullRow)}`);
    assert.equal(fullRow.resurrected, false, `a page produced before the hide does not put the row back: ${JSON.stringify(fullRow)}`);
    assert.equal(fullRow.visible, false, `the hidden row is not drawn again: ${JSON.stringify(fullRow)}`);
    assert.doesNotMatch(fullRow.quote, /SYNTHETIC-FULL-ROW/, `its quote does not print it again: ${JSON.stringify(fullRow)}`);
    assert.ok(fullRow.count >= 1, `the hidden count does not fall back to the page's stale zero: ${JSON.stringify(fullRow)}`);

    // 13. An older page can answer with no new row and still carry fresh
    //     decoration for a reply already on screen. The answer that leaves the
    //     target out has to remove the kept line and repaint the quote.
    const older = await page.evaluate(async () => {
      const key = 'user:1';
      state.active = key; state.searchTarget = 0; state.memFrom = 0;
      state.hiddenIDs = { [replyScope(key)]: new Set() };
      const reply = { peer_key: key, msg_id: 922, sender_key: key, ts: 1765000800, out: false, text: 'reply', media_kind: '', media_json: '', reply_to: 921, edit_ts: 0 };
      state.messages = [reply];
      state.replies = { [replyScope(key)]: { 921: { name: 'Fixture', text: 'SYNTHETIC-OLD-PREVIEW', out: false } } };
      renderMessages();
      const before = document.querySelector('.msg[data-id="922"] .quote')?.textContent || '';
      state.memFrom = 0; state.hasMore = true; state.historyBefore = 930;
      state.loadingOlder = false; state.pendingOlderHistory = null;
      let calls = 0;
      const orig = api;
      api = async (path, opts) => {
        if (String(path).startsWith('/api/messages?') && String(path).includes('before=930')) {
          calls++;
          return { messages: [{ ...reply }], peers: {}, replies: {}, next_before: 920, hidden_count: 0 };
        }
        return orig(path, opts);
      };
      try { await loadOlder(); } finally { api = orig; }
      const after = document.querySelector('.msg[data-id="922"] .quote')?.textContent || '';
      const cached = state.replies[replyScope(key)]?.[921]?.text || '';
      return { calls, before, after, cached, cursor: state.historyBefore };
    });
    assert.equal(older.calls, 1, `the older loader consumed the answer: ${JSON.stringify(older)}`);
    assert.equal(older.cursor, 920, `the older loader advanced the cursor: ${JSON.stringify(older)}`);
    assert.match(older.before, /SYNTHETIC-OLD-PREVIEW/, `the line was there before the page: ${JSON.stringify(older)}`);
    assert.equal(older.cached, '', `a covering older page drops the kept answer: ${JSON.stringify(older)}`);
    assert.doesNotMatch(older.after, /SYNTHETIC-OLD-PREVIEW/, `and the quote on screen is repainted without it: ${JSON.stringify(older)}`);

    // 14. Every path that accepts a row asks the same question. Older, newer
    //     and an in-flight change can each carry the row of a message hidden
    //     since they were produced, and a deliberate jump must show it with the
    //     label that says what it is rather than as a message never hidden.
    const paths = await page.evaluate(async () => {
      const key = 'user:1';
      const row = (id, text) => ({ peer_key: key, msg_id: id, sender_key: key, ts: 1765000900 + id, out: false, text, media_kind: '', media_json: '', reply_to: 0, edit_ts: 0 });
      const setup = async (original, anchor) => {
        state.active = key; state.searchTarget = 0; unreadJumpView = null;
        state.hiddenIDs = { [replyScope(key)]: new Set() };
        state.showHidden = {}; state.replies = { [replyScope(key)]: {} };
        state.messages = [original, anchor].sort((a, b) => a.msg_id - b.msg_id);
        renderMessages();
        await hideMessage(original, true);
        return !state.messages.some((m) => m.msg_id === original.msg_id);
      };
      const found = (id) => ({ state: state.messages.some((m) => m.msg_id === id),
        visible: !!document.querySelector('.msg[data-id="' + id + '"]'),
        labeled: !!document.querySelector('.msg[data-id="' + id + '"]')?.classList.contains('hidden-here') });

      const old = row(951, 'SYNTHETIC-OLDER-HIDDEN'), anchor = row(960, 'older anchor'), other = row(950, 'older unrelated');
      const savedOld = { ...old };
      const oldImmediate = await setup(old, anchor);
      state.memFrom = 0; state.hasMore = true; state.historyBefore = 960; state.loadingOlder = false; state.pendingOlderHistory = null;
      let olderCalls = 0; const origAPI = api;
      api = async (path, opts) => {
        if (String(path).includes('before=960')) { olderCalls++; return { messages: [other, savedOld], peers: {}, replies: {}, next_before: 950, hidden_count: 0 }; }
        return origAPI(path, opts);
      };
      try { await loadOlder(); } finally { api = origAPI; }
      const older = { immediate: oldImmediate, calls: olderCalls, hidden: found(951), unrelated: found(950), cursor: state.historyBefore };

      const fresh = row(971, 'SYNTHETIC-NEWER-HIDDEN'), first = row(970, 'newer anchor'), next = row(972, 'newer unrelated');
      const savedFresh = { ...fresh };
      const newImmediate = await setup(fresh, first);
      state.searchTarget = 970; state.loadingNewer = false; state.pendingNewerHistory = null;
      const peer = state.peers[key];
      state.dialogs = state.dialogs.filter((d) => d.peer.key !== key);
      state.dialogs.push({ peer, dialog: { peer_key: key, top_message: 980, unread: 10, read_inbox: 969 } });
      unreadJumpView = { account: signedInAccount(), scope: chatMenuScope(), load: state.chatLoad, peer: key, post: 970 };
      let newerCalls = 0;
      api = async (path, opts) => {
        if (String(path).includes('after=970')) { newerCalls++; return { messages: [savedFresh, next], peers: {}, replies: {}, hidden_count: 0 }; }
        return origAPI(path, opts);
      };
      try { await loadNewer(); } finally { api = origAPI; }
      const newer = { immediate: newImmediate, calls: newerCalls, hidden: found(971), unrelated: found(972) };

      const replay = row(991, 'SYNTHETIC-REPLAY-HIDDEN'), base = row(992, 'replay anchor'), extra = row(993, 'event unrelated');
      const savedReplay = { ...replay };
      const replayImmediate = await setup(replay, base);
      applyHistory(key, { messages: [base], peers: {}, replies: {}, hidden_count: 1 }, [{ message: savedReplay, edited: false }, { message: extra, edited: false }]);
      const event = { immediate: replayImmediate, hidden: found(991), unrelated: found(993) };

      const aimed = row(995, 'SYNTHETIC-AIM-HIDDEN'), otherAim = row(996, 'aim anchor'), savedAim = { ...aimed };
      const aimImmediate = await setup(aimed, otherAim);
      state.searchTarget = 995;
      applyHistory(key, { messages: [savedAim, otherAim], peers: {}, replies: {}, hidden_count: 0 }, []);
      const aim = { immediate: aimImmediate, hidden: found(995) };
      return { older, newer, event, aim };
    });
    assert.equal(paths.older.immediate, true, `the hide removes the older row at once: ${JSON.stringify(paths)}`);
    assert.equal(paths.older.calls, 1, `the older loader made one call: ${JSON.stringify(paths)}`);
    assert.equal(paths.older.cursor, 950, `the older loader advanced the cursor: ${JSON.stringify(paths)}`);
    assert.equal(paths.older.unrelated.state, true, `the unrelated older row is kept: ${JSON.stringify(paths)}`);
    assert.equal(paths.older.hidden.state, false, `an older page does not restore a hidden row: ${JSON.stringify(paths.older)}`);
    assert.equal(paths.newer.immediate, true, `the hide removes the newer row at once: ${JSON.stringify(paths)}`);
    assert.equal(paths.newer.calls, 1, `the newer loader made one call: ${JSON.stringify(paths)}`);
    assert.equal(paths.newer.unrelated.state, true, `the unrelated newer row is kept: ${JSON.stringify(paths)}`);
    assert.equal(paths.newer.hidden.state, false, `a newer page does not restore a hidden row: ${JSON.stringify(paths.newer)}`);
    assert.equal(paths.event.immediate, true, `the hide removes the replayed row at once: ${JSON.stringify(paths)}`);
    assert.equal(paths.event.unrelated.state, true, `the unrelated change is kept: ${JSON.stringify(paths)}`);
    assert.equal(paths.event.hidden.state, false, `a change in flight does not restore a hidden row: ${JSON.stringify(paths.event)}`);
    assert.equal(paths.aim.immediate, true, `the hide removes the aimed row at once: ${JSON.stringify(paths)}`);
    assert.equal(paths.aim.hidden.state, true, `a deliberate jump still shows the message it aimed at: ${JSON.stringify(paths.aim)}`);
    assert.equal(paths.aim.hidden.labeled, true, `and labels it as hidden on this device: ${JSON.stringify(paths.aim)}`);

    // 15. The live receiver and the quote's own lookup obey the same invariant.
    //     A delivered copy does not bring a hidden row back, and a quote does
    //     not print a hidden original's line just because a deliberate jump
    //     loaded that row on screen.
    const liveLabel = await page.evaluate(async () => {
      const key = 'user:1';
      const row = (id, text, replyTo = 0) => ({ peer_key: key, msg_id: id, sender_key: key, ts: 1765001000 + id, out: false, text, media_kind: '', media_json: '', reply_to: replyTo, edit_ts: 0 });
      const setup = async (original, anchor) => {
        state.active = key; state.searchTarget = 0; unreadJumpView = null;
        state.hiddenIDs = { [replyScope(key)]: new Set() };
        state.showHidden = {}; state.replies = { [replyScope(key)]: {} };
        state.messages = [original, anchor].sort((a, b) => a.msg_id - b.msg_id);
        renderMessages();
        await hideMessage(original, true);
        return !state.messages.some((m) => m.msg_id === original.msg_id);
      };
      const found = (id) => ({ state: state.messages.some((m) => m.msg_id === id),
        visible: !!document.querySelector('.msg[data-id="' + id + '"]'),
        labeled: !!document.querySelector('.msg[data-id="' + id + '"]')?.classList.contains('hidden-here') });
      const original = row(1001, 'SYNTHETIC-LIVE-HIDDEN'), anchor = row(1002, 'live anchor'), old = { ...original };
      const immediate = await setup(original, anchor);
      appendMessage(old, false);
      appendMessage(row(1003, 'live unrelated'), false);
      const live = { immediate, hidden: found(1001), unrelated: found(1003) };
      const aim = row(1011, 'SYNTHETIC-LABELLED-ORIGINAL'), reply = row(1012, 'ordinary reply', 1011), saved = { ...aim };
      const aimImmediate = await setup(aim, reply);
      state.searchTarget = 1011;
      applyHistory(key, { messages: [saved, reply], peers: {}, replies: {}, hidden_count: 1 }, []);
      const quoted = document.querySelector('.msg[data-id="1012"] .quote')?.textContent || '';
      return { live, aim: { immediate: aimImmediate, target: found(1011), quoted } };
    });
    assert.equal(liveLabel.live.immediate, true, `the hide removes the live row at once: ${JSON.stringify(liveLabel.live)}`);
    assert.equal(liveLabel.live.hidden.state, false, `a delivered copy does not restore a hidden row: ${JSON.stringify(liveLabel.live)}`);
    assert.equal(liveLabel.live.hidden.visible, false, `and it is not drawn: ${JSON.stringify(liveLabel.live)}`);
    assert.equal(liveLabel.live.unrelated.state, true, `an unrelated live row is kept: ${JSON.stringify(liveLabel.live)}`);
    assert.equal(liveLabel.aim.immediate, true, `the hide removes the aimed row at once: ${JSON.stringify(liveLabel.aim)}`);
    assert.equal(liveLabel.aim.target.state, true, `the deliberate jump still shows the message: ${JSON.stringify(liveLabel.aim)}`);
    assert.equal(liveLabel.aim.target.labeled, true, `and labels it hidden here: ${JSON.stringify(liveLabel.aim)}`);
    assert.doesNotMatch(liveLabel.aim.quoted, /SYNTHETIC-LABELLED-ORIGINAL/, `an ordinary quote does not print the hidden original's line: ${JSON.stringify(liveLabel.aim)}`);

    // 16. The core can send the hidden flag on an original the page carries
    //     itself, with no local hide behind it. The row is the later word on
    //     the question, so it drops the answer kept from before; and a page
    //     that sends the row and an answer for it together must not put the
    //     line back, whether or not the reader jumped to it.
    const presentHidden = await page.evaluate(() => {
      const key = 'user:1', scope = replyScope(key);
      state.active = key; state.searchTarget = 0; unreadJumpView = null;
      state.hiddenIDs = { [scope]: new Set() }; state.showHidden = {};
      const original = { peer_key: key, msg_id: 1101, sender_key: key, ts: 1765001100, out: false, text: 'SYNTHETIC-STALE-PRESENT', media_kind: '', media_json: '', reply_to: 0, edit_ts: 0 };
      const reply = { peer_key: key, msg_id: 1102, sender_key: key, ts: 1765001110, out: false, text: 'ordinary reply', media_kind: '', media_json: '', reply_to: 1101, edit_ts: 0 };
      const read = () => document.querySelector('.msg[data-id="1102"] .quote')?.textContent || '';
      const prior = { 1101: { name: 'Fixture', text: 'SYNTHETIC-STALE-PRESENT', out: false } };
      applyHistory(key, { messages: [reply], peers: {}, replies: prior, hidden_count: 0 }, []);
      const before = read();
      // (a) the row and no answer: the answer kept from before goes
      applyHistory(key, { messages: [{ ...original, hidden: true }, reply], peers: {}, replies: {}, hidden_count: 1 }, []);
      const evicted = { quote: read(), cached: state.replies[scope]?.[1101]?.text || '', drawn: !!document.querySelector('.msg[data-id="1101"]') };
      // (b) the row and an answer for it together, read as an ordinary reply
      applyHistory(key, { messages: [{ ...original, hidden: true }, reply], peers: {}, replies: prior, hidden_count: 1 }, []);
      const both = { quote: read(), cached: state.replies[scope]?.[1101]?.text || '' };
      // (c) the same page, jumped to by name: the row is drawn and labelled
      state.searchTarget = 1101;
      applyHistory(key, { messages: [{ ...original, hidden: true }, reply], peers: {}, replies: prior, hidden_count: 1 }, []);
      const aimed = document.querySelector('.msg[data-id="1101"]');
      const jump = { quote: read(), drawn: !!aimed, label: !!aimed?.classList.contains('hidden-here') };
      state.searchTarget = 0;
      return { before, evicted, both, jump };
    });
    assert.match(presentHidden.before, /SYNTHETIC-STALE-PRESENT/, `the answer was there before: ${JSON.stringify(presentHidden)}`);
    assert.equal(presentHidden.evicted.drawn, false, `a row the core marks hidden is not drawn: ${JSON.stringify(presentHidden)}`);
    assert.equal(presentHidden.evicted.cached, '', `a present hidden row drops the answer kept for it: ${JSON.stringify(presentHidden)}`);
    assert.doesNotMatch(presentHidden.evicted.quote, /SYNTHETIC-STALE-PRESENT/, `and the quote stops printing it: ${JSON.stringify(presentHidden)}`);
    assert.doesNotMatch(presentHidden.both.quote, /SYNTHETIC-STALE-PRESENT/, `a page that sends both the row and its answer does not put the line back: ${JSON.stringify(presentHidden)}`);
    assert.equal(presentHidden.jump.drawn, true, `a deliberate jump still draws it: ${JSON.stringify(presentHidden)}`);
    assert.equal(presentHidden.jump.label, true, `and labels it hidden: ${JSON.stringify(presentHidden)}`);
    assert.doesNotMatch(presentHidden.jump.quote, /SYNTHETIC-STALE-PRESENT/, `and its quote does not fall back to the old answer: ${JSON.stringify(presentHidden)}`);

    // 17. The same rule on the other two loaders. An older page and a page
    //     whose preview lookup failed both carry the core's hidden mark, and
    //     both must drop the answer kept for it - while a failed lookup, which
    //     has no answers at all, must not clear a quote the reader can see.
    const otherPages = await page.evaluate(async () => {
      const key = 'user:1', scope = replyScope(key);
      state.active = key; state.searchTarget = 0; unreadJumpView = null;
      state.hiddenIDs = { [scope]: new Set() }; state.showHidden = {};
      const row = (id, text, reply_to = 0) => ({ peer_key: key, msg_id: id, sender_key: key, ts: 1765001200 + id, out: false, text, media_kind: '', media_json: '', reply_to, edit_ts: 0 });
      const original = row(1201, 'SYNTHETIC-PAGE-HIDDEN'), reply = row(1202, 'ordinary reply', 1201), unrelated = row(1203, 'unrelated reply', 1200);
      const current = { messages: [{ ...original, hidden: true }, reply, unrelated], peers: {}, replies: {}, hidden_count: 1 };
      const before = { messages: [reply, unrelated], peers: {}, replies: { 1201: { name: 'Fixture', text: 'SYNTHETIC-PAGE-HIDDEN' }, 1200: { name: 'Fixture', text: 'SYNTHETIC-UNRELATED' } }, hidden_count: 0 };
      const read = (id) => document.querySelector('.msg[data-id="' + id + '"] .quote')?.textContent || '';
      const reset = () => { state.replies = { [scope]: {} }; applyHistory(key, before, []); renderMessages(); };
      reset();
      const prior = read(1202);
      // The real older loader: one page, cursor advanced, the row marked hidden.
      state.memFrom = 0; state.hasMore = true; state.historyBefore = 1204; state.loadingOlder = false; state.pendingOlderHistory = null;
      const orig = api;
      let calls = 0;
      api = async (path, opts) => {
        if (String(path).includes('before=1204')) { calls++; return { ...current, replies: { 1200: { name: 'Fixture', text: 'SYNTHETIC-UNRELATED' } }, next_before: 1200 }; }
        return orig(path, opts);
      };
      try { await loadOlder(); } finally { api = orig; }
      const older = { calls, cursor: state.historyBefore, quote: read(1202), cache: state.replies[scope]?.[1201]?.text || '', unrelated: read(1203) };
      // A page whose preview lookup failed still carries the mark.
      reset();
      applyHistory(key, { ...current, replies: null }, []);
      const failedPreview = { quote: read(1202), cache: state.replies[scope]?.[1201]?.text || '', unrelated: read(1203) };
      return { prior, older, failedPreview };
    });
    assert.match(otherPages.prior, /SYNTHETIC-PAGE-HIDDEN/, `the answer was there before: ${JSON.stringify(otherPages)}`);
    assert.equal(otherPages.older.calls, 1, `the older loader read one page: ${JSON.stringify(otherPages)}`);
    assert.equal(otherPages.older.cursor, 1200, `and advanced the cursor: ${JSON.stringify(otherPages)}`);
    assert.equal(otherPages.older.cache, '', `an older page's hidden row drops the answer kept for it: ${JSON.stringify(otherPages)}`);
    assert.doesNotMatch(otherPages.older.quote, /SYNTHETIC-PAGE-HIDDEN/, `and its quote stops printing it: ${JSON.stringify(otherPages)}`);
    assert.equal(otherPages.failedPreview.cache, '', `a page with no answers at all still drops a row it marks hidden: ${JSON.stringify(otherPages)}`);
    assert.doesNotMatch(otherPages.failedPreview.quote, /SYNTHETIC-PAGE-HIDDEN/, `and its quote stops printing it: ${JSON.stringify(otherPages)}`);
    assert.match(otherPages.older.unrelated, /SYNTHETIC-UNRELATED/, `an unrelated quote keeps its answer: ${JSON.stringify(otherPages)}`);
    assert.match(otherPages.failedPreview.unrelated, /SYNTHETIC-UNRELATED/, `a failed lookup is not a denial of every answer: ${JSON.stringify(otherPages)}`);

    // The newer loader cannot be driven from here without an unread jump, so
    // what is checked is that it asks the same one helper the other two do: a
    // rule that lives in one loader is a rule the others break.
    const sharedHelper = await page.evaluate(() => ({
      older: loadOlder.toString().includes('applyPageReplies'),
      newer: loadNewer.toString().includes('applyPageReplies'),
    }));
    assert.equal(sharedHelper.older, true, `the older loader asks the shared helper: ${JSON.stringify(sharedHelper)}`);
    assert.equal(sharedHelper.newer, true, `and so does the newer loader: ${JSON.stringify(sharedHelper)}`);

    // 12. The line a quote fetched is kept with the page's answers: a redraw
    //     draws it without asking again, and a quote the core cannot read keeps
    //     its neutral row instead of retrying or saying something it does not
    //     know. One ask per quote, however many times the page redraws.
    const asksFor = (stats, id) => stats.reply_source_asks.filter((a) => a.id === id).length;
    const fetchedOnce = await page.evaluate(async () => {
      const stats = () => fetch('/api/_stats').then((r) => r.json());
      state.active = 'user:1';
      state.replies = { ...(state.replies || {}), [replyScope('user:1')]: {} };
      const before = (await stats()).reply_source_asks.filter((a) => a.id === '910001').length;
      const peer = state.peers['user:1'];
      applyHistory('user:1', {
        messages: [
          { peer_key: 'user:1', msg_id: 901, sender_key: 'user:1', ts: 1765000600, out: false,
            text: 'a', media_kind: '', media_json: '', reply_to: 910001, edit_ts: 0 },
          { peer_key: 'user:1', msg_id: 902, sender_key: 'user:1', ts: 1765000601, out: false,
            text: 'b', media_kind: '', media_json: '', reply_to: 999999, edit_ts: 0 },
        ],
        peers: { 'user:1': peer },
        replies: {},
      }, []);
      await new Promise((r) => setTimeout(r, 700));
      const read = (id) => {
        const quote = document.querySelector(`.msg[data-id="${id}"] .quote`);
        return quote ? { name: quote.querySelector('.quote-name')?.textContent || '',
          text: quote.querySelector('.quote-text')?.textContent || '',
          pending: quote.dataset.preview || '' } : null;
      };
      const first = read(901);
      const gone = read(902);
      const kept = JSON.stringify(state.replies[replyScope('user:1')]?.[910001] || null);
      const afterFirst = (await stats()).reply_source_asks.filter((a) => a.id === '910001').length;
      renderMessages();
      await new Promise((r) => setTimeout(r, 400));
      const redrawn = read(901);
      const afterRedraw = (await stats()).reply_source_asks.filter((a) => a.id === '910001').length;
      const goneAsks = (await stats()).reply_source_asks.filter((a) => a.id === '999999').length;
      return { before, first, gone, kept, afterFirst, redrawn, afterRedraw, goneAsks };
    });
    assert.equal(fetchedOnce.first.text, 'the line from the message that was quoted',
      `the fetched line is drawn: ${JSON.stringify(fetchedOnce)}`);
    assert.match(fetchedOnce.kept, /the line from the message that was quoted/,
      `and kept with the page's answers: ${JSON.stringify(fetchedOnce)}`);
    assert.equal(fetchedOnce.before, 0, `nothing asked for it before the page drew it: ${JSON.stringify(fetchedOnce)}`);
    assert.equal(fetchedOnce.afterFirst, 1, `one ask fills it: ${JSON.stringify(fetchedOnce)}`);
    assert.equal(fetchedOnce.redrawn.text, 'the line from the message that was quoted',
      `a redraw draws the kept line: ${JSON.stringify(fetchedOnce)}`);
    assert.equal(fetchedOnce.redrawn.pending, '', `and the row is not waiting again: ${JSON.stringify(fetchedOnce)}`);
    assert.equal(fetchedOnce.afterRedraw, 1, `a redraw asks nothing more: ${JSON.stringify(fetchedOnce)}`);
    assert.equal(fetchedOnce.gone.text, '', `a quote the core cannot read invents nothing: ${JSON.stringify(fetchedOnce)}`);
    assert.equal(fetchedOnce.gone.pending, 'pending', `and stays neutral rather than claiming it failed: ${JSON.stringify(fetchedOnce)}`);
    assert.equal(fetchedOnce.goneAsks, 1,
      `a confirmed gone quote is not automatically retried: ${JSON.stringify(fetchedOnce)}`);

    // 13. An answer asked for before a hide does not paint the line back onto
    //     the row the hide emptied. The reply is admitted the way a page's own
    //     answers are, and what is drawn is what the admission kept.
    const held = await page.evaluate(async () => {
      const orig = api;
      let release;
      const gate = new Promise((r) => { release = r; });
      let asked = 0;
      api = async (path, opts) => {
        if (String(path).includes('/api/reply-source')) {
          const res = await orig(path, opts);
          asked += 1;
          await gate;
          return res;
        }
        return orig(path, opts);
      };
      state.active = 'user:1';
      state.replies = { ...(state.replies || {}), [replyScope('user:1')]: {} };
      state.hiddenIDs = { ...(state.hiddenIDs || {}), [replyScope('user:1')]: new Set() };
      const peer = state.peers['user:1'];
      applyHistory('user:1', {
        messages: [{ peer_key: 'user:1', msg_id: 903, sender_key: 'user:1', ts: 1765000700, out: false,
          text: 'c', media_kind: '', media_json: '', reply_to: 910002, edit_ts: 0 }],
        peers: { 'user:1': peer },
        replies: {},
      }, []);
      await new Promise((r) => setTimeout(r, 300));
      // The hide lands while the ask is still in flight.
      const set = new Set(state.hiddenIDs[replyScope('user:1')] || []);
      set.add(910002);
      state.hiddenIDs = { ...state.hiddenIDs, [replyScope('user:1')]: set };
      release();
      await new Promise((r) => setTimeout(r, 500));
      api = orig;
      const quote = document.querySelector('.msg[data-id="903"] .quote');
      return {
        asked,
        text: quote?.querySelector('.quote-text')?.textContent || '',
        pending: quote?.dataset.preview || '',
        cached: state.replies[replyScope('user:1')]?.[910002] || null,
      };
    });
    assert.ok(held.asked >= 1, `the quote was asked while the hide landed: ${JSON.stringify(held)}`);
    assert.equal(held.text, '', `a held answer does not paint a hidden quote: ${JSON.stringify(held)}`);
    assert.equal(held.pending, 'pending', `the row stays neutral: ${JSON.stringify(held)}`);
    assert.equal(held.cached, null, `and the refused answer is not kept: ${JSON.stringify(held)}`);

    assert.deepEqual(errors, []);
    await require('./reply-source-ownership.cjs')(browser, process.argv[2] || 'http://127.0.0.1:8901/');
    console.log('Reply preview: the answer travels with every page - older, newer, a refresh - the quote draws it, You for own, a media line, the fallback, chat and account scoping, and a stale page draws nothing at all');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
