// The third search scope asks Telegram for the text of messages, which makes it
// the only one that can spend the account's search rate limit. Two rules follow
// and neither can be seen in the markup: typing never sends a request, and a
// flood wait stops the queries instead of being retried under it.
//
//   node test/ui/search-everywhere.js
//
// Self-contained: it serves web/static itself, so no Python stub and no fixed
// port. The answers come from this file, one per case, so each row is the case
// being tested rather than whatever a fixture happened to return.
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
const MESSAGES = [{
  peer_key: 'user:1', msg_id: 701, sender_key: 'user:1', ts: 1700000701,
  text: 'the chat as it loads', media_kind: '', media_json: '', entities: '',
  out: false, reply_to: 0, edit_ts: 0, reactions: '',
}];

// Two rows from two different kinds of chat, which is the point of the scope:
// messages.search with an empty peer would never return the channel one.
const HITS = [
  { peer_key: 'channel:700', msg_id: 90, sender_key: '', ts: 1700000900, title: 'Uno releases',
    text: 'the release notes', media_kind: '', entities: '', out: false, reply_to: 0, edit_ts: 0 },
  { peer_key: 'user:1', msg_id: 91, sender_key: 'user:1', ts: 1700000901, title: 'Karim El Yaagoubi',
    text: 'see the notes', media_kind: '', entities: '', out: false, reply_to: 0, edit_ts: 0 },
];

const QUERY = 'notes';
const TRUNCATED_QUERY = 'everything';
const WAIT_QUERY = 'wait please';
const BOUND_QUERY = 'throttled please';
const ACROSS_QUERY = 'held across a reconnect';
const CURRENT_QUERY = 'held on this connection';
// Released by the test, from outside the stub's own scope.
let releaseAcross = () => {};
let releaseCurrent = () => {};
let acrossGate;
let currentGate;
const PUBLIC_BOUND_QUERY = 'throttled directory please';
const HIDDEN_QUERY = 'no text';
const FAILED_QUERY = 'offline please';

function serve() {
  const seen = { everywhere: [], around: [] };
  let holdFirst = true, releaseFirst;
  const responseGate = new Promise(resolve => { releaseFirst = resolve; });
  // Two holds the test releases by hand, for the connection-generation cases.
  acrossGate = new Promise((r) => { releaseAcross = r; });
  currentGate = new Promise((r) => { releaseCurrent = r; });

  const json = (res, obj, status = 200) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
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
        }],
      });
    }
    if (p === '/api/messages') {
      const around = url.searchParams.get('around');
      if (around) seen.around.push({ peer: url.searchParams.get('peer'), around });
      return json(res, { messages: MESSAGES, peers: { 'user:1': PEER }, read_outbox: 701, read_inbox: 701 });
    }
    // The local scope answers nothing: this file is about the other one, and an
    // empty answer keeps a cached row from being mistaken for a remote one.
    if (p === '/api/search') return json(res, { hits: [] });
    if (p === '/api/search/public') {
      const q = url.searchParams.get('q');
      seen.everywhere.push(q);
      if (q === PUBLIC_BOUND_QUERY) {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ retry_after: 1 }));
      }
      return json(res, { query: q, hits: HITS });
    }
    if (p === '/api/search/everywhere') {
      const q = url.searchParams.get('q');
      seen.everywhere.push(q);
      if (holdFirst && q === QUERY) {
        holdFirst = false;
        responseGate.then(() => json(res, { query: q, hits: HITS }));
        return;
      }
      if (q === WAIT_QUERY) {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ retry_after: 30 }));
      }
      if (q === ACROSS_QUERY || q === CURRENT_QUERY) {
        const gate = q === ACROSS_QUERY ? acrossGate : currentGate;
        gate.then(() => { try { json(res, { query: q, hits: HITS }); } catch (e) { /* the page went away */ } });
        return;
      }
      if (q === BOUND_QUERY || q === PUBLIC_BOUND_QUERY) {
        // The same answer three times, with a wait short enough that the bound
        // can be reached inside a test: the point is the stop, not the wait.
        res.writeHead(429, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ retry_after: 1 }));
      }
      if (q === FAILED_QUERY) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ code: 'search_offline' }));
      }
      if (q === HIDDEN_QUERY) return json(res, { query: q, hits: [], hidden: 2 });
      if (q === TRUNCATED_QUERY) {
        return json(res, { query: q, hits: HITS.map((h, i) => ({ ...h, msg_id: h.msg_id + i })), truncated: true });
      }
      return json(res, { query: q, hits: HITS });
    }
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'This app uses the Telegram API.' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      return;
    }
    if (p === '/api/auth/logout' && req.method === 'POST') {
      // The real shape the core hands back: a signed-out status, which the page
      // assigns directly rather than routing through the state handler.
      req.on('data', () => {});
      req.on('end', () => json(res, { state: 'unconfigured', self: null, has_api_id: false, configured: false, device_name: '' }));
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
  return { server, seen, releaseFirst };
}

const snapshot = (page) => page.evaluate(() => ({
  rows: [...document.querySelectorAll('#palette-results .hit')].map((h) => ({
    peer: h.dataset.peer, message: h.dataset.message,
    title: h.querySelector('.hit-title')?.textContent || '',
    text: h.querySelector('.hit-text')?.textContent || '',
  })),
  count: document.querySelector('#palette-count').textContent,
  empty: document.querySelector('#palette-results .hit-empty')?.textContent || '',
  note: document.querySelector('#palette-note').hidden ? '' : document.querySelector('#palette-note').textContent,
  noteHidden: document.querySelector('#palette-note').hidden,
  filtersHidden: document.querySelector('#palette-filters').hidden,
  scopes: [...document.querySelectorAll('#palette-scopes .palette-scope')].map((b) => ({
    scope: b.dataset.scope, label: b.textContent.trim(), pressed: b.getAttribute('aria-pressed'),
  })),
  placeholder: document.querySelector('#palette-input').placeholder,
  activePeer: document.querySelector('#palette-results .hit:focus')?.dataset.peer || '',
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
    // The 429 and the 502 below are answers this file asks for on purpose, and
    // the browser logs every non-200 as a console error. The uncaught errors are
    // what this row is about, so those are what it counts.
    page.on('console', (m) => {
      if (m.type() === 'error' && !/avatar|404|429|502|Failed to load resource/.test(m.text())) errors.push(m.text());
    });
    await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForSelector('.msg', { timeout: 8000 });
    await sleep(300);

    await page.keyboard.down('Control');
    await page.keyboard.press('k');
    await page.keyboard.up('Control');
    await page.waitForFunction(() => !document.querySelector('#overlay').hidden);

    // 1. The scope is offered, with its own words, and it is not the default.
    const opened = await snapshot(page);
    check('the palette offers a message search of Telegram',
      opened.scopes.map((s) => s.scope).join(',') === 'local,public,everywhere' &&
      opened.scopes.find((s) => s.scope === 'everywhere').label === 'Messages on Telegram',
      opened.scopes.map((s) => s.scope + '=' + s.label).join(' | '));
    check('it is not the scope the palette opens on',
      opened.scopes.find((s) => s.scope === 'everywhere').pressed === 'false',
      JSON.stringify(opened.scopes));

    // 2. Typing in the local scope asks Telegram nothing.
    await page.type('#palette-input', QUERY);
    await sleep(400);
    check('typing in the local scope asks Telegram nothing', app.seen.everywhere.length === 0,
      app.seen.everywhere.join(','));

    // 3. Choosing the scope says what it does, and still asks nothing.
    await page.click('#palette-scopes [data-scope="everywhere"]');
    await sleep(200);
    const scoped = await snapshot(page);
    check('the scope explains that it asks Telegram and runs on Enter',
      /Enter/.test(scoped.note) && !scoped.noteHidden, scoped.note);
    check('the field says what it searches', /every chat, group and channel/.test(scoped.placeholder), scoped.placeholder);
    check('the cached-message filters leave, because there are none here', scoped.filtersHidden, String(scoped.filtersHidden));
    check('choosing the scope on its own asks Telegram nothing', app.seen.everywhere.length === 0,
      app.seen.everywhere.join(','));

    // 4. Typing alone still asks nothing: this is the rule the scope exists for.
    await page.click('#palette-input');
    await page.keyboard.press('End');
    await page.type('#palette-input', ' more');
    await sleep(500);
    check('typing in the message scope asks Telegram nothing', app.seen.everywhere.length === 0,
      app.seen.everywhere.join(','));

    // 5. Enter asks once, and draws what came back.
    await page.$eval('#palette-input', (el) => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.type('#palette-input', QUERY);
    const composing = await page.$eval('#palette-input', input => {
      for (const flags of [{ isComposing: true }, { keyCode: 229 }]) {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...flags }));
      }
      return state.everywhereSnapshot.phase;
    });
    check('confirming an IME candidate does not submit the search', composing === 'idle', composing);
    // A slow response gives a user time to press again. Keep the second
    // press held after the answer arrives to exercise OS key repeat too.
    const firstRequest = page.waitForRequest(req => new URL(req.url()).pathname === '/api/search/everywhere', { timeout: 6000 });
    await page.keyboard.press('Enter');
    await firstRequest;
    await page.keyboard.down('Enter');
    app.releaseFirst();
    await page.waitForSelector('#palette-results .hit', { timeout: 6000 });
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await sleep(200);
    const drawn = await snapshot(page);
    check('Enter asks Telegram once, for the text in the field',
      app.seen.everywhere.length === 1 && app.seen.everywhere[0] === QUERY, app.seen.everywhere.join(','));
    check('a channel result is drawn with its chat and its text',
      drawn.rows.length === 2 && drawn.rows[0].peer === 'channel:700' &&
      drawn.rows[0].title === 'Uno releases' && drawn.rows[0].text === 'the release notes',
      JSON.stringify(drawn.rows));
    check('the count says how many are on the page', /2/.test(drawn.count) && /Telegram/.test(drawn.count), drawn.count);

    // 6. A full page says it is a page rather than a total.
    await page.$eval('#palette-input', (el) => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.type('#palette-input', TRUNCATED_QUERY);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /first/.test(document.querySelector('#palette-count').textContent), { timeout: 6000 });
    const truncated = await snapshot(page);
    check('a full page is reported as the first N, not as everything',
      /first 2/.test(truncated.count), truncated.count);

    // 7. A flood wait stops the queries instead of being retried under it.
    await page.$eval('#palette-input', (el) => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.type('#palette-input', WAIT_QUERY);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /wait/.test(document.querySelector('#palette-results').textContent), { timeout: 6000 });
    const before = app.seen.everywhere.length;
    const waited = await snapshot(page);
    check('a flood wait is shown as a wait', /wait 30s/.test(waited.empty), waited.empty);
    await page.keyboard.press('Enter');
    await sleep(400);
    check('Enter during the wait asks Telegram nothing', app.seen.everywhere.length === before,
      `${before} -> ${app.seen.everywhere.length}`);

    // 8. A match with no text to show is counted rather than drawn as an empty
    // row or called "nothing matched".
    await page.evaluate(() => { state.everywhereWaitUntil = 0; });
    await page.$eval('#palette-input', (el) => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.type('#palette-input', HIDDEN_QUERY);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /no text/.test(document.querySelector('#palette-results').textContent), { timeout: 6000 });
    const hidden = await snapshot(page);
    check('matches with nothing to draw are counted, not called a miss',
      /2 matched but has no text/.test(hidden.empty), hidden.empty);

    // 9. A failure names the kind of failure rather than the transport's words.
    await page.$eval('#palette-input', (el) => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.type('#palette-input', FAILED_QUERY);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /not connected/.test(document.querySelector('#palette-results').textContent), { timeout: 6000 });
    const failed = await snapshot(page);
    check('a failure is the page\'s own sentence, in its own words',
      /not connected yet/.test(failed.empty), failed.empty);

    // 10. A row opens the chat at the message it names.
    await page.$eval('#palette-input', (el) => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.type('#palette-input', QUERY);
    await page.keyboard.press('Enter');
    await page.waitForSelector('#palette-results .hit', { timeout: 6000 });
    await page.click('#palette-results .hit[data-peer="channel:700"]');
    await sleep(400);
    const openedRow = app.seen.around.filter((r) => r.around === '90');
    check('a result opens the chat at that message',
      openedRow.length === 1 && openedRow[0].peer === 'channel:700',
      JSON.stringify(app.seen.around));

    // 11. Leaving the scope clears what it drew, so a cached search is never
    // drawn under a remote scope's rows or the other way round.
    await page.keyboard.down('Control');
    await page.keyboard.press('k');
    await page.keyboard.up('Control');
    await sleep(200);
    const reopened = await snapshot(page);
    check('reopening the palette starts in the local scope again',
      reopened.scopes.find((s) => s.scope === 'local').pressed === 'true' &&
      reopened.scopes.find((s) => s.scope === 'everywhere').pressed === 'false',
      JSON.stringify(reopened.scopes));
    check('the note that belongs to the message scope is gone', reopened.noteHidden, String(reopened.noteHidden));

    // The later deliberate search (step 10) still runs. By this point all
    // responses have completed; this checks actual HTTP traffic, not a timer.
    check('held or repeated Enter never duplicates an in-flight global search',
      app.seen.everywhere.filter(q => q === QUERY).length === 2, app.seen.everywhere.join(','));
    // 11. A reconnect is not a retirement. A same-owner state event that is not
    //     ready yet used to retire the remote search session, which dropped the
    //     flood wait the account had earned - so the next keystroke asked again
    //     during a wait the account had already been told to sit out. Two
    //     answers, two cases: the same owner keeps the deadline, a different
    //     owner drops it. A positive-only case cannot tell those apart.
    // The wait is armed directly rather than earned through the stub: this case
    // is about what a state event does to a wait that already exists, and how it
    // was earned is case 7's business.
    const earned = await page.evaluate(() => {
      state.remoteSearchSession = 5;
      state.worldWaitUntil = Date.now() + 30000;
      return { until: state.worldWaitUntil, session: state.remoteSearchSession };
    });
    await page.evaluate(() => {
      // Same owner, not ready: the reconnect the page sees when the core
      // restarts under it. The self id is the one that is signed in.
      const payload = JSON.parse(JSON.stringify(state.status));
      payload.state = 'connecting';
      handleEvent('state', payload);
    });
    await sleep(200);
    const afterReconnect = await page.evaluate(() => ({ until: state.worldWaitUntil, session: state.remoteSearchSession }));
    check('a same-owner reconnect keeps the earned flood wait',
      earned.until > 0 && afterReconnect.until === earned.until && afterReconnect.session === earned.session,
      `earned ${earned.until} session ${earned.session}, after the reconnect ${afterReconnect.until} session ${afterReconnect.session}`);

    await page.evaluate(() => {
      // A different owner: the session, the wait and everything in flight
      // belong to an account that is no longer signed in.
      const payload = JSON.parse(JSON.stringify(state.status));
      payload.state = 'ready';
      payload.self = Object.assign({}, payload.self, { id: 999000111 });
      handleEvent('state', payload);
    });
    await sleep(200);
    const afterOwner = await page.evaluate(() => ({ until: state.worldWaitUntil, session: state.remoteSearchSession }));
    check('a different owner still drops the wait and retires the session',
      afterOwner.until === 0 && afterOwner.session > afterReconnect.session,
      `after the owner change ${afterOwner.until} session ${afterOwner.session} (was ${afterReconnect.session})`);

    // 12. The bound on repeated flood waits, and that reaching it says so. A
    //     second wait already says the account is throttled rather than unlucky;
    //     three is the last one worth paying for. After the third the search
    //     stops - and it stops out loud, because a search that goes quiet looks
    //     exactly like a search that found nothing.
    // The palette is closed by now (an earlier case pressed Escape), so open it
    // again before choosing the scope.
    if (await page.evaluate(() => document.querySelector('#overlay').hidden)) {
      await page.keyboard.down('Control');
      await page.keyboard.press('k');
      await page.keyboard.up('Control');
      await page.waitForFunction(() => !document.querySelector('#overlay').hidden);
    }
    await page.click('#palette-scopes [data-scope="everywhere"]');
    await sleep(150);
    await page.$eval('#palette-input', (el) => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
    const beforeBound = app.seen.everywhere.filter((q) => q === BOUND_QUERY).length;
    await page.type('#palette-input', BOUND_QUERY);
    await page.keyboard.press('Enter');
    // Three waits of one second each, then the stop: wait for it rather than
    // sleeping for a guess.
    const stopped = await page.waitForFunction(() => /stopped/.test(document.querySelector('#palette-results').textContent),
      { timeout: 20000 }).then(() => true).catch(() => false);
    const asked = app.seen.everywhere.filter((q) => q === BOUND_QUERY).length - beforeBound;
    const stoppedText = await page.$eval('#palette-results', (el) => el.textContent.trim());
    check('a third flood wait stops the search instead of asking again',
      stopped && asked === 3, `stopped: ${stopped}, asked ${asked} times: ${JSON.stringify(stoppedText.slice(0, 120))}`);
    check('and it says it stopped rather than looking like an empty answer',
      /wait three times, so the search stopped/.test(stoppedText) && !/Nothing matched/.test(stoppedText),
      JSON.stringify(stoppedText.slice(0, 160)));
    await sleep(2500);
    const stillThree = app.seen.everywhere.filter((q) => q === BOUND_QUERY).length - beforeBound;
    check('and nothing asks again after it has stopped', stillThree === 3, `asked ${stillThree} times after the stop`);

    // 13. The countdown is a control, not a condition: it ticks where the reader
    //     can see it, and it can be stopped. A wait nobody can see or end is a
    //     wait the reader cannot tell from a hung search.
    await page.$eval('#palette-input', (el) => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.type('#palette-input', WAIT_QUERY);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /wait \d+s/.test(document.querySelector('#palette-results').textContent), { timeout: 6000 });
    const ticked = await page.$eval('#palette-results', (el) => el.textContent);
    await sleep(1400);
    const tickedLater = await page.$eval('#palette-results', (el) => el.textContent);
    const seconds = (text) => Number((text.match(/wait (\d+)s/) || [])[1]);
    check('the wait counts down where the reader can see it',
      seconds(ticked) > seconds(tickedLater) && seconds(tickedLater) > 0,
      `${ticked} -> ${tickedLater}`);
    check('and it offers a way to stop it',
      await page.$('#everywhere-stop-wait') !== null, 'no stop control on the wait');
    await page.evaluate(() => document.getElementById('everywhere-stop-wait').click());
    await sleep(250);
    const stoppedByHand = await page.evaluate(() => ({
      text: document.querySelector('#palette-results').textContent.trim(),
      until: state.everywhereWaitUntil,
    }));
    // Stop cancels the automatic resume, not Telegram's wait: the deadline the
    // server gave the account stays where it is and the field says how long is
    // left, because a request inside it only lengthens the wait.
    check('stopping the countdown keeps the wait and says how long is left',
      stoppedByHand.until > Date.now() && /Stopped\. The search will not resume by itself\./.test(stoppedByHand.text) &&
      /asked for \d+s more/.test(stoppedByHand.text),
      JSON.stringify(stoppedByHand.text.slice(0, 140)));

    // 14. The same bound on the directory scope, which has its own request path:
    //     a bound on one surface is not a bound on the other.
    await page.click('#palette-scopes [data-scope="public"]');
    await sleep(200);
    await page.$eval('#palette-input', (el) => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
    const beforePublic = app.seen.everywhere.filter((q) => q === PUBLIC_BOUND_QUERY).length;
    await page.type('#palette-input', PUBLIC_BOUND_QUERY);
    await page.keyboard.press('Enter');
    const publicStopped = await page.waitForFunction(() => /so the search stopped/.test(document.querySelector('#palette-results').textContent),
      { timeout: 20000 }).then(() => true).catch(() => false);
    const publicAsked = app.seen.everywhere.filter((q) => q === PUBLIC_BOUND_QUERY).length - beforePublic;
    const publicText = await page.$eval('#palette-results', (el) => el.textContent.trim());
    check('the directory scope stops after three waits too, and says so',
      publicStopped && publicAsked === 3 && /wait three times, so the search stopped/.test(publicText),
      `stopped: ${publicStopped}, asked ${publicAsked} times: ${JSON.stringify(publicText.slice(0, 120))}`);

    // 15. The reconnect the page actually sees: the core restarts under it, so
    //     the status goes to a non-ready payload that carries no `self` at all,
    //     and comes back ready with the same account. "No owner information" is
    //     not "a different owner": the earned wait is still that account's.
    await page.evaluate(() => {
      // Establish the account first: the page has to have heard an owner before
      // it can tell a reconnect from a switch.
      const ready = JSON.parse(JSON.stringify(state.status));
      ready.state = 'ready';
      handleEvent('state', ready);
    });
    await sleep(150);
    const earnedAgain = await page.evaluate(() => {
      state.remoteSearchSession = 11;
      state.worldWaitUntil = Date.now() + 30000;
      state.everywhereWaitUntil = Date.now() + 30000;
      return { until: state.worldWaitUntil, everywhere: state.everywhereWaitUntil,
        session: state.remoteSearchSession, id: state.status.self.id };
    });
    await page.evaluate(() => {
      // The non-ready edge: no `self` in the payload, and no signed-in account.
      const down = JSON.parse(JSON.stringify(state.status));
      down.state = 'connecting';
      delete down.self;
      handleEvent('state', down);
    });
    await sleep(200);
    const whileDown = await page.evaluate(() => ({ until: state.worldWaitUntil, everywhere: state.everywhereWaitUntil, session: state.remoteSearchSession }));
    await page.evaluate((id) => {
      const back = JSON.parse(JSON.stringify(state.status));
      back.state = 'ready';
      back.self = Object.assign({}, back.self || {}, { id });
      handleEvent('state', back);
    }, earnedAgain.id);
    await sleep(200);
    const afterReady = await page.evaluate(() => ({ until: state.worldWaitUntil, everywhere: state.everywhereWaitUntil, session: state.remoteSearchSession }));
    check('a reconnect that carries no owner at all is not a change of owner',
      earnedAgain.until > 0 && whileDown.until === earnedAgain.until && afterReady.until === earnedAgain.until &&
      afterReady.session === earnedAgain.session,
      `earned ${earnedAgain.until} session ${earnedAgain.session}; down ${whileDown.until}; ready again ${afterReady.until} session ${afterReady.session}`);
    check('and the message scope keeps its wait across the same reconnect',
      earnedAgain.everywhere > 0 && whileDown.everywhere === earnedAgain.everywhere && afterReady.everywhere === earnedAgain.everywhere,
      `earned ${earnedAgain.everywhere}; down ${whileDown.everywhere}; ready again ${afterReady.everywhere}`);

    // 16. Stop then Enter before the deadline asks nothing, and after it the
    //     retry is the reader's: the stop ends the automatic resume, not the
    //     wait Telegram set on the account.
    await page.evaluate(() => { state.everywhereNoResume = false; state.everywhereWaitUntil = Date.now() + 30000; state.worldWaitUntil = 0; });
    if (await page.evaluate(() => document.querySelector('#overlay').hidden)) {
      await page.keyboard.down('Control');
      await page.keyboard.press('k');
      await page.keyboard.up('Control');
      await page.waitForFunction(() => !document.querySelector('#overlay').hidden);
    }
    await page.click('#palette-scopes [data-scope="everywhere"]');
    await sleep(150);
    await page.$eval('#palette-input', (el) => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.type('#palette-input', 'after the stop');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#everywhere-stop-wait') !== null, { timeout: 6000 });
    const beforeStopEnter = app.seen.everywhere.filter((q) => q === 'after the stop').length;
    await page.evaluate(() => document.getElementById('everywhere-stop-wait').click());
    await sleep(150);
    await page.keyboard.press('Enter');
    await sleep(800);
    const afterStopEnter = app.seen.everywhere.filter((q) => q === 'after the stop').length;
    const waitStillShown = await page.$eval('#palette-results', (el) => el.textContent.trim());
    check('Stop then Enter before the deadline asks nothing and keeps the wait shown',
      afterStopEnter === beforeStopEnter && /asked for \d+s more/.test(waitStillShown),
      `${beforeStopEnter} -> ${afterStopEnter} requests, ${JSON.stringify(waitStillShown.slice(0, 120))}`);
    // The deadline passes, and now the retry the reader asks for goes out.
    await page.evaluate(() => { state.everywhereWaitUntil = Date.now() + 250; });
    await sleep(500);
    await page.keyboard.press('Enter');
    let afterDeadline = afterStopEnter;
    for (let i = 0; i < 20 && afterDeadline === afterStopEnter; i++) {
      await sleep(150);
      afterDeadline = app.seen.everywhere.filter((q) => q === 'after the stop').length;
    }
    check('and after the deadline the retry the reader asks for goes out',
      afterDeadline === afterStopEnter + 1, `${afterStopEnter} -> ${afterDeadline} requests`);

    // 17. A stopped query is not asked again by an edit inside the deadline, and
    //     is asked once the deadline has passed.
    await page.$eval('#palette-input', (el) => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.type('#palette-input', BOUND_QUERY);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /so the search stopped/.test(document.querySelector('#palette-results').textContent), { timeout: 20000 });
    const beforeEdit = app.seen.everywhere.filter((q) => q === BOUND_QUERY).length;
    await page.evaluate(() => { state.everywhereWaitUntil = Date.now() + 30000; });
    await page.type('#palette-input', ' again');
    await page.keyboard.press('Enter');
    await sleep(800);
    const editedInside = app.seen.everywhere.filter((q) => q === BOUND_QUERY + ' again').length;
    const editedShown = await page.$eval('#palette-results', (el) => el.textContent.trim());
    check('editing a stopped query inside the deadline asks nothing',
      editedInside === 0 && /asked for \d+s more/.test(editedShown),
      `${beforeEdit} for the stopped query, ${editedInside} for the edit: ${JSON.stringify(editedShown.slice(0, 120))}`);
    await page.evaluate(() => { state.everywhereWaitUntil = Date.now() + 250; });
    await sleep(500);
    await page.keyboard.press('Enter');
    let editedAfter = editedInside;
    for (let i = 0; i < 20 && editedAfter === editedInside; i++) {
      await sleep(150);
      editedAfter = app.seen.everywhere.filter((q) => q === BOUND_QUERY + ' again').length;
    }
    check('and past the deadline the edited query is asked', editedAfter >= 1,
      `${editedInside} -> ${editedAfter} requests for the edited query`);

    // 18. The account-switch path, which is a different branch from the
    //     retirement: a reconnect is not a switch, so what a switch resets stays
    //     put - and a real switch still resets it.
    const genBefore = await page.evaluate(() => dialogOwnerGeneration);
    await page.evaluate((id) => {
      const down = JSON.parse(JSON.stringify(state.status));
      down.state = 'connecting';
      delete down.self;
      handleEvent('state', down);
      const back = JSON.parse(JSON.stringify(state.status));
      back.state = 'ready';
      back.self = Object.assign({}, back.self || {}, { id });
      handleEvent('state', back);
    }, earnedAgain.id);
    await sleep(250);
    const genAfterReconnect = await page.evaluate(() => dialogOwnerGeneration);
    check('a reconnect does not run the account-switch path',
      genAfterReconnect === genBefore,
      `generation ${genBefore} -> ${genAfterReconnect} across a reconnect`);
    await page.evaluate(() => {
      const other = JSON.parse(JSON.stringify(state.status));
      other.state = 'ready';
      other.self = Object.assign({}, other.self || {}, { id: 909090 });
      handleEvent('state', other);
    });
    await sleep(250);
    const genAfterSwitch = await page.evaluate(() => dialogOwnerGeneration);
    check('and a different account still does', genAfterSwitch > genAfterReconnect,
      `generation ${genAfterReconnect} -> ${genAfterSwitch} across a switch`);

    // 19. A logout is not a reconnect. A ready payload with no owner means the
    //     account is gone, so the session and the wait it earned go with it -
    //     the opposite of the temporary reconnect, which keeps them.
    await page.evaluate(() => {
      const back = JSON.parse(JSON.stringify(state.status));
      back.state = 'ready';
      back.self = Object.assign({}, back.self || {}, { id: 424242 });
      handleEvent('state', back);
    });
    await sleep(150);
    const beforeLogout = await page.evaluate(() => {
      state.remoteSearchSession = 21;
      state.worldWaitUntil = Date.now() + 30000;
      state.everywhereWaitUntil = Date.now() + 30000;
      return { until: state.worldWaitUntil, session: state.remoteSearchSession };
    });
    await page.evaluate(() => {
      const out = JSON.parse(JSON.stringify(state.status));
      out.state = 'ready';
      delete out.self;
      handleEvent('state', out);
    });
    await sleep(250);
    const afterLogout = await page.evaluate(() => ({ until: state.worldWaitUntil, everywhere: state.everywhereWaitUntil, session: state.remoteSearchSession }));
    check('a logout retires the session and the wait it earned',
      beforeLogout.until > 0 && afterLogout.until === 0 && afterLogout.everywhere === 0 &&
      afterLogout.session > beforeLogout.session,
      `earned ${beforeLogout.until} session ${beforeLogout.session}; after the logout ${afterLogout.until} / ${afterLogout.everywhere} session ${afterLogout.session}`);

    // 20. A switch that never completes. A non-ready payload that announces a
    //     different owner is still a switch: the account that earned the wait is
    //     no longer the one signed in, so the wait goes with it.
    await page.evaluate(() => {
      const back = JSON.parse(JSON.stringify(state.status));
      back.state = 'ready';
      back.self = Object.assign({}, back.self || {}, { id: 424242 });
      handleEvent('state', back);
    });
    await sleep(150);
    const beforeFailedSwitch = await page.evaluate(() => {
      state.remoteSearchSession = 31;
      state.worldWaitUntil = Date.now() + 30000;
      state.everywhereWaitUntil = Date.now() + 30000;
      return { until: state.worldWaitUntil, session: state.remoteSearchSession };
    });
    await page.evaluate(() => {
      const attempt = JSON.parse(JSON.stringify(state.status));
      attempt.state = 'connecting';
      attempt.self = Object.assign({}, attempt.self || {}, { id: 515151 });
      handleEvent('state', attempt);
    });
    await sleep(250);
    const afterFailedSwitch = await page.evaluate(() => ({ until: state.worldWaitUntil, everywhere: state.everywhereWaitUntil, session: state.remoteSearchSession }));
    check('a switch that never completes still retires the old account and its wait',
      beforeFailedSwitch.until > 0 && afterFailedSwitch.until === 0 && afterFailedSwitch.everywhere === 0 &&
      afterFailedSwitch.session > beforeFailedSwitch.session,
      `earned ${beforeFailedSwitch.until} session ${beforeFailedSwitch.session}; after the failed switch ${afterFailedSwitch.until} / ${afterFailedSwitch.everywhere} session ${afterFailedSwitch.session}`);

    // 21. The directory scope holds a stopped field too. Its timer is a
    //     different timer and it used to dispatch by itself at expiry, so a stop
    //     there was a stop in name only.
    await page.evaluate(() => {
      state.everywhereNoResume = false; state.everywhereWaitUntil = 0;
      state.worldNoResume = true; state.worldWaitUntil = Date.now() + 30000;
    });
    if (await page.evaluate(() => document.querySelector('#overlay').hidden)) {
      await page.keyboard.down('Control');
      await page.keyboard.press('k');
      await page.keyboard.up('Control');
      await page.waitForFunction(() => !document.querySelector('#overlay').hidden);
    }
    await page.click('#palette-scopes [data-scope="public"]');
    await sleep(200);
    await page.$eval('#palette-input', (el) => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
    const beforeHeldEdit = app.seen.everywhere.filter((q) => q === 'held directory').length;
    await page.type('#palette-input', 'held directory');
    await page.keyboard.press('Enter');
    await sleep(700);
    const heldEdit = await page.evaluate(() => ({
      phase: state.worldSnapshot && state.worldSnapshot.phase,
      timer: !!state.worldWaitTimer,
      until: state.worldWaitUntil,
      text: document.querySelector('#palette-results').textContent.trim(),
    }));
    const heldAsked = app.seen.everywhere.filter((q) => q === 'held directory').length - beforeHeldEdit;
    check('a stopped directory field asks nothing on an edit and arms no timer',
      heldAsked === 0 && heldEdit.phase === 'stopped' && !heldEdit.timer && heldEdit.until > Date.now(),
      `${heldAsked} requests, phase ${heldEdit.phase}, timer ${heldEdit.timer}: ${JSON.stringify(heldEdit.text.slice(0, 100))}`);

    // 22. A stopped message field keeps its countdown, rather than saying the
    //     wait is over the moment it is edited.
    await page.evaluate(() => { state.worldNoResume = false; state.worldWaitUntil = 0; state.everywhereNoResume = true; state.everywhereWaitUntil = Date.now() + 30000; });
    if (await page.evaluate(() => document.querySelector('#overlay').hidden)) {
      await page.keyboard.down('Control');
      await page.keyboard.press('k');
      await page.keyboard.up('Control');
      await page.waitForFunction(() => !document.querySelector('#overlay').hidden);
    }
    await page.click('#palette-scopes [data-scope="everywhere"]');
    await sleep(200);
    await page.$eval('#palette-input', (el) => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.type('#palette-input', 'held message');
    await sleep(200);
    const heldMessage = await page.evaluate(() => ({
      phase: state.everywhereSnapshot && state.everywhereSnapshot.phase,
      wait: state.everywhereSnapshot && state.everywhereSnapshot.wait,
    }));
    check('a stopped message field shows the seconds that are left, not zero',
      heldMessage.phase === 'stopped' && heldMessage.wait > 0,
      JSON.stringify(heldMessage));

    // 23. A retirement clears the stop with the timers: the flag belongs to the
    //     account that stopped, and the next account must not inherit it.
    await page.evaluate(() => {
      state.everywhereNoResume = true; state.everywhereStoppedBy = 'reader';
      state.everywhereWaitUntil = Date.now() + 30000;
      state.remoteSearchSession = 41;
      state.worldWaitUntil = Date.now() + 30000;
      state.worldNoResume = true;
    });
    await page.evaluate(() => {
      const out = JSON.parse(JSON.stringify(state.status));
      out.state = 'ready';
      delete out.self;
      handleEvent('state', out);
    });
    await sleep(250);
    const afterRetire = await page.evaluate(() => ({
      noResume: state.everywhereNoResume, worldNoResume: state.worldNoResume,
      until: state.everywhereWaitUntil, worldUntil: state.worldWaitUntil,
    }));
    check('a retirement clears the stop as well as the deadlines',
      afterRetire.noResume === false && afterRetire.worldNoResume === false &&
      afterRetire.until === 0 && afterRetire.worldUntil === 0,
      JSON.stringify(afterRetire));

    // 24. The real logout, through the button and the POST, rather than a
    //     synthetic payload: the page assigns that status directly, so nothing
    //     in the state handler runs, and the search has to be retired here.
    await page.evaluate(() => {
      state.remoteSearchSession = 51;
      state.worldWaitUntil = Date.now() + 30000;
      state.everywhereWaitUntil = Date.now() + 30000;
      state.everywhereNoResume = true;
    });
    const beforeRealLogout = await page.evaluate(() => ({ until: state.worldWaitUntil, session: state.remoteSearchSession }));
    page.once('dialog', (d) => d.accept());
    await page.evaluate(() => document.getElementById('btn-logout').click());
    await sleep(900);
    const afterRealLogout = await page.evaluate(() => ({
      until: state.worldWaitUntil, everywhere: state.everywhereWaitUntil,
      session: state.remoteSearchSession, noResume: state.everywhereNoResume,
      signedIn: signedInAccount(),
    }));
    check('the logout button retires the session, the wait and the stop',
      afterRealLogout.until === 0 && afterRealLogout.everywhere === 0 &&
      afterRealLogout.session > beforeRealLogout.session && afterRealLogout.noResume === false &&
      afterRealLogout.signedIn === '',
      `earned ${beforeRealLogout.until} session ${beforeRealLogout.session}; after the button ${afterRealLogout.until} / ${afterRealLogout.everywhere} session ${afterRealLogout.session} noResume ${afterRealLogout.noResume} signedIn "${afterRealLogout.signedIn}"`);

    // 25. A result in flight belongs to the connection that asked. Held across a
    //     reconnect it must not paint into the new connection and must not move
    //     its deadline; held on the connection that is still up, it paints. The
    //     pair is the point: either half alone cannot tell "dropped because the
    //     connection changed" from "dropped because it never worked".
    //
    //     What drops the held result here is measured, not assumed: the
    //     reconnect closes the palette, and the snapshot that asked is gone, so
    //     the identity term refuses the answer. The connection generation in
    //     remoteSearchOwnerCurrent is defence in depth behind that and this case
    //     does not prove it - removing it leaves this case green, and the
    //     comment there says so.
    // The real logout above signed the page out, so sign it back in first: this
    // case is about a result held across a reconnect, not about a signed-out page.
    await page.evaluate(() => {
      const back = JSON.parse(JSON.stringify(state.status));
      back.state = 'ready';
      back.self = { id: 424242, first_name: 'Bilal', last_name: 'Meskine', username: 'bilalmesk', phone: '', photo_id: 0, photo_dc: 0, bot: false };
      handleEvent('state', back);
    });
    await sleep(200);
    await page.evaluate(() => {
      state.everywhereNoResume = false; state.everywhereWaitUntil = 0;
      state.worldNoResume = false; state.worldWaitUntil = 0;
    });
    if (await page.evaluate(() => document.querySelector('#overlay').hidden)) {
      await page.keyboard.down('Control');
      await page.keyboard.press('k');
      await page.keyboard.up('Control');
      await page.waitForFunction(() => !document.querySelector('#overlay').hidden);
    }
    await page.click('#palette-scopes [data-scope="everywhere"]');
    await sleep(150);
    await page.$eval('#palette-input', (el) => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.type('#palette-input', ACROSS_QUERY);
    await page.keyboard.press('Enter');
    await sleep(400);
    const beforeAcross = await page.evaluate(() => ({
      until: state.worldWaitUntil, everywhere: state.everywhereWaitUntil,
      hits: state.everywhereSnapshot ? state.everywhereSnapshot.hits.length : -1,
      generation: state.connectionGeneration, id: state.status.self && state.status.self.id,
    }));
    // The reconnect: not ready, no owner, then ready again with the same account.
    await page.evaluate(() => {
      const down = JSON.parse(JSON.stringify(state.status));
      down.state = 'connecting';
      delete down.self;
      handleEvent('state', down);
    });
    await sleep(150);
    await page.evaluate((id) => {
      const back = JSON.parse(JSON.stringify(state.status));
      back.state = 'ready';
      back.self = Object.assign({}, back.self || {}, { id });
      handleEvent('state', back);
    }, beforeAcross.id);
    await sleep(150);
    // The reconnect closed the palette, so on its own that would drop the result
    // and prove nothing about the connection. Reopen the search before the
    // result lands: now every other term matches the old view except the
    // connection, so only the connection can refuse it.
    const closedByReconnect = await page.evaluate(() => document.querySelector('#overlay').hidden);
    await page.keyboard.down('Control');
    await page.keyboard.press('k');
    await page.keyboard.up('Control');
    await page.waitForFunction(() => !document.querySelector('#overlay').hidden);
    await sleep(100);
    releaseAcross();
    await sleep(700);
    const afterAcross = await page.evaluate(() => ({
      until: state.worldWaitUntil, everywhere: state.everywhereWaitUntil,
      hits: state.everywhereSnapshot ? state.everywhereSnapshot.hits.length : -1,
      generation: state.connectionGeneration,
      box: document.querySelector('#palette-results').textContent.trim(),
    }));
    check('a result held across a reconnect paints nothing and moves no deadline',
      closedByReconnect && afterAcross.hits === 0 && afterAcross.until === beforeAcross.until &&
      afterAcross.everywhere === beforeAcross.everywhere &&
      afterAcross.generation === beforeAcross.generation + 1,
      `palette closed by the reconnect: ${closedByReconnect}; hits ${beforeAcross.hits} -> ${afterAcross.hits}, deadline ${beforeAcross.until} -> ${afterAcross.until}, generation ${beforeAcross.generation} -> ${afterAcross.generation}`);

    // The positive half: the same hold, no reconnect, and it paints. The palette
    // is reopened first, because the dropped result left the field in the state
    // a dropped result leaves it in and this half is not about that state.
    await page.keyboard.press('Escape');
    await sleep(150);
    await page.keyboard.down('Control');
    await page.keyboard.press('k');
    await page.keyboard.up('Control');
    await page.waitForFunction(() => !document.querySelector('#overlay').hidden);
    await page.click('#palette-scopes [data-scope="everywhere"]');
    await sleep(150);
    await page.$eval('#palette-input', (el) => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.type('#palette-input', CURRENT_QUERY);
    await page.keyboard.press('Enter');
    await sleep(400);
    const heldOnThisConnection = await page.evaluate(() => (state.everywhereSnapshot ? state.everywhereSnapshot.hits.length : -1));
    releaseCurrent();
    await sleep(700);
    const paintedHere = await page.evaluate(() => (state.everywhereSnapshot ? state.everywhereSnapshot.hits.length : -1));
    check('a result held on the connection that is still up paints',
      heldOnThisConnection === 0 && paintedHere > 0,
      `${heldOnThisConnection} while held, ${paintedHere} after the release; asked ${JSON.stringify(app.seen.everywhere.slice(-3))}`);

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
