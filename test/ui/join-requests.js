// Join requests. A channel that asks before it lets someone in, and the parts
// worth proving are the ones a decision gets wrong: nothing is decided until a
// button is pressed, a decision carries the one-use handle the core minted for
// that person in that listing, the list is re-read afterwards instead of being
// patched by hand, a request someone else already answered says so, a channel
// this account does not administer says that rather than drawing an empty list
// that looks like nobody waiting, and a row the core could not verify offers no
// decision at all rather than one that would be refused.
//
//   node test/ui/join-requests.js
//
// Self-contained: it serves web/static and its own two-chat fixture, so no stub
// and no fixed port.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const NOW = Math.floor(Date.UTC(2026, 11, 19, 11, 0) / 1000);
const CHANNEL = { key: 'channel:3', kind: 'channel', id: 3, access_hash: 77, title: 'Build Room', username: '', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: 0 };
const PERSON = { key: 'user:1', kind: 'user', id: 1, access_hash: 5, title: 'Hamza Amrani', username: 'hamza_a', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: 0 };

// Two people waiting, one of them with a note Telegram carried and one without,
// plus a row with no handle at all: the core leaves the handle off when it could
// not verify the live identity behind the request.
const WAITING = [
  { user_key: 'user:7', user_id: 7, name: 'Sara Bennani', username: 'sara_b', about: 'I run the Thursday stream.', requested_at: NOW - 3600, revision: 'rev-sara' },
  { user_key: 'user:8', user_id: 8, name: 'Youssef Bouziani', requested_at: NOW - 7200, revision: 'rev-youssef' },
];
const UNVERIFIED = { user_key: 'user:9', user_id: 9, name: 'Karim El Yaagoubi', requested_at: NOW - 600 };

const state = { mode: 'ok', decides: [], waiting: WAITING.map((row) => ({ ...row })), held: null, lists: 0 };

function serve() {
  const json = (res, obj, code = 200) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const last = (peer) => ({ peer_key: peer.key, msg_id: 40, sender_key: peer.key, ts: NOW, media_kind: '', media_json: '', text: 'hello', out: false, reply_to: 0, edit_ts: 0, reactions: '' });
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (p === '/api/state') {
      return json(res, { state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop', self: { id: 5012345678, first_name: 'Bilal', last_name: 'Meskine', username: 'Bilalmesk', phone: '', photo_id: 0 } });
    }
    if (p === '/api/accounts/bootstrap') {
      return json(res, { active: 'primary', scope: 'a'.repeat(32), profiles: [{ id: 'primary', label: 'Primary fixture' }] });
    }
    if (p === '/api/dialogs') {
      return json(res, { dialogs: [
        { peer: CHANNEL, dialog: { peer_key: CHANNEL.key, pinned: false, unread: 0, top_message: 40, read_outbox: 40, read_inbox: 40, folder: 0, order_ts: NOW }, last: last(CHANNEL) },
        { peer: PERSON, dialog: { peer_key: PERSON.key, pinned: false, unread: 0, top_message: 40, read_outbox: 40, read_inbox: 40, folder: 0, order_ts: NOW - 60 }, last: last(PERSON) },
      ] });
    }
    if (p === '/api/messages') {
      const key = url.searchParams.get('peer') || CHANNEL.key;
      const peer = key === PERSON.key ? PERSON : CHANNEL;
      return json(res, { messages: [last(peer)], peers: { [peer.key]: peer }, read_outbox: 40, read_inbox: 40 });
    }
    if (p === '/api/join-requests' && req.method === 'GET') {
      state.lists += 1;
      const peer = url.searchParams.get('peer');
      if (peer !== CHANNEL.key) return json(res, { error: 'That channel\'s join requests are not available.' }, 404);
      if (state.mode === 'notadmin') return json(res, { error: 'Only an admin of this channel can see who is waiting.' }, 403);
      if (state.mode === 'incomplete') return json(res, { error: 'Uno could not verify the complete current join-request list.' }, 503);
      const requests = state.mode === 'unverified' ? [...state.waiting, UNVERIFIED] : state.waiting;
      const payload = { peer: CHANNEL.key, requests };
      // 'slow' holds the answer so a case can change the chat while it is out.
      if (state.mode === 'slow') { state.held = () => json(res, payload); return; }
      return json(res, payload);
    }
    if (p === '/api/invites/create' && req.method === 'POST') {
      let data = '';
      req.on('data', chunk => { data += chunk; });
      req.on('end', () => {
        state.invites.push(JSON.parse(data));
        json(res, { peer: CHANNEL.key, link: 'https://t.me/+synthetic_fixture' });
      });
      return;
    }
    if (p === '/api/join-requests/decide' && req.method === 'POST') {
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        let body = null;
        try { body = JSON.parse(raw); } catch (e) { body = null; }
        // The core's decoder is strict: five names, no repeats, nothing else.
        // Modelling that here is what makes a renamed field a red row rather
        // than a 400 nobody sees until a person clicks Approve.
        const allowed = ['account_id', 'peer', 'user', 'revision', 'approve'];
        const keys = body && typeof body === 'object' ? Object.keys(body) : [];
        state.decides.push(body);
        if (keys.length !== allowed.length || keys.some((k) => !allowed.includes(k)) ||
            typeof body?.revision !== 'string' || !body.revision || typeof body?.approve !== 'boolean') {
          return json(res, { error: 'a decision needs the channel, the person, the account, the review revision and an explicit choice' }, 400);
        }
        if (state.mode === 'stale') return json(res, { error: 'That request is no longer waiting.' }, 409);
        if (state.mode === 'notadmin') return json(res, { error: 'Only an admin of this channel can decide who joins.' }, 403);
        state.waiting = state.waiting.filter((row) => row.user_key !== body?.user);
        return json(res, { ok: true, peer: body?.peer, user: body?.user, approve: body?.approve });
      });
      return;
    }
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'This app uses the Telegram API.' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      return;
    }
    if (req.method === 'POST') { req.on('data', () => {}); req.on('end', () => json(res, { ok: true })); return; }
    if (req.method === 'GET' && p.startsWith('/api/')) return json(res, {});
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
  const release = () => {
    const send = state.held;
    state.held = null;
    if (send) send();
  };
  const reset = () => {
    state.mode = 'ok';
    state.decides = [];
    state.held = null;
    state.waiting = WAITING.map((row) => ({ ...row }));
  };
  const server = serve();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--window-size=1200,900'],
    defaultViewport: { width: 1200, height: 900 },
  });
  try {
    // The words the panel draws, per language: every label here is translated,
    // so an assertion written in English would pass in one language and fail in
    // the other for the wrong reason.
    const WORDS = {
      en: {
        title: 'Join requests', waiting: '2 waiting', one: '1 waiting',
        approve: 'Approve', decline: 'Decline', empty: 'Nobody is waiting to join.',
        notadmin: 'Only an admin of this channel can see who is waiting.',
        incomplete: 'Uno could not verify the complete join-request list. Try again.',
        stale: 'That request is no longer waiting.',
        unverified: 'This request cannot be decided yet.',
      },
      ar: {
        title: 'طلبات الانضمام', waiting: 'بانتظار الموافقة: 2', one: 'بانتظار الموافقة: 1',
        approve: 'موافقة', decline: 'رفض', empty: 'لا أحد ينتظر الانضمام.',
        notadmin: 'لا يرى المنتظرين إلا مشرف هذه القناة.',
        incomplete: 'تعذّر على أونو التحقّق من قائمة طلبات الانضمام كاملة. حاول مرة أخرى.',
        stale: 'ذلك الطلب لم يعد قيد الانتظار.',
        unverified: 'لا يمكن البتّ في هذا الطلب بعد.',
      },
    };
    for (const lang of ['en', 'ar']) {
      const words = WORDS[lang];
      reset();
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.evaluateOnNewDocument((l) => localStorage.setItem('uno-lang', l), lang);
      // A response that has already resolved is not cancelled by an abort, so
      // the shim holds the listing past the point where the panel is closed.
      await page.evaluateOnNewDocument(() => {
        const real = window.fetch.bind(window);
        window.__holdJoinRequests = false;
        window.__releaseJoinRequests = null;
        window.fetch = (input, init) => {
          const url = typeof input === 'string' ? input : (input && input.url) || '';
          if (url.includes('/api/join-requests') && window.__holdJoinRequests) {
            return new Promise((resolve) => {
              window.__releaseJoinRequests = () => resolve(new Response(JSON.stringify({ peer: 'channel:3', requests: [{ user_key: 'user:99', user_id: 99, name: 'Late Answer', requested_at: 1, revision: 'rev-late' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            });
          }
          return real(input, init);
        };
      });
      try {
      await page.goto(base + '#peer=channel:3', { waitUntil: 'networkidle2' });
      await page.waitForSelector('.row[data-peer]');

      const openMenu = async () => {
        await page.keyboard.press('Escape').catch(() => {});
        await sleep(120);
        const box = await page.$eval('.chat-head', (el) => {
          const r = el.getBoundingClientRect();
          return { x: Math.round(r.left + Math.min(60, r.width / 2)), y: Math.round(r.top + r.height / 2) };
        });
        await page.mouse.click(box.x, box.y, { button: 'right' });
        await page.waitForFunction(() => document.querySelector('#chat-header-menu')?.hidden === false, { timeout: 5000 });
        return page.evaluate(() => Array.from(document.querySelectorAll('#chat-header-menu [data-chat-header-action]')).map((el) => el.dataset.chatHeaderAction));
      };
      const openPanel = async () => {
        await openMenu();
        await page.click('#chat-header-menu [data-chat-header-action="join_requests"]');
        await page.waitForFunction(() => document.querySelector('#join-requests')?.open === true, { timeout: 5000 });
      };
      const rowsNow = () => page.evaluate(() => Array.from(document.querySelectorAll('#join-requests-list li')).map((row) => ({
        user: row.dataset.request,
        name: row.querySelector('strong')?.textContent.trim() || '',
        handle: row.querySelector('.member-username')?.textContent.trim() || '',
        about: row.querySelector('.join-request-about')?.textContent.trim() || '',
        when: row.querySelector('.join-request-when')?.textContent.trim() || '',
        buttons: Array.from(row.querySelectorAll('.join-request-actions button')).map((b) => b.textContent.trim()),
        note: row.querySelector('.join-request-note')?.textContent.trim() || '',
      })));

      // A channel offers the screen; a person is not a channel and does not.
      const actions = await openMenu();
      check(`a channel's header menu offers join requests (${lang})`, actions.includes('join_requests'), JSON.stringify(actions));
      await page.keyboard.press('Escape');
      await sleep(120);
      await page.click('.row[data-peer="user:1"]');
      await page.waitForFunction(() => location.hash.includes('user:1'), { timeout: 5000 }).catch(() => {});
      const personActions = await openMenu();
      check(`a person's header menu does not offer join requests (${lang})`, !personActions.includes('join_requests'), JSON.stringify(personActions));
      await page.keyboard.press('Escape');
      await sleep(120);
      await page.click('.row[data-peer="channel:3"]');
      await page.waitForFunction(() => location.hash.includes('channel:3'), { timeout: 5000 }).catch(() => {});

      // The list itself: who is waiting, what they said, when they asked.
      await openPanel();
      await page.waitForFunction(() => document.querySelectorAll('#join-requests-list li').length > 0, { timeout: 5000 });
      const rows = await rowsNow();
      const first = await page.evaluate(() => ({
        title: document.querySelector('#join-requests-title').textContent.trim(),
        peer: document.querySelector('#join-requests-peer').textContent.trim(),
        count: document.querySelector('#join-requests-count').textContent.trim(),
        status: document.querySelector('#join-requests-status').textContent.trim(),
      }));
      check(`the panel names itself and the channel it belongs to (${lang})`,
        first.title === words.title && first.peer === 'Build Room', JSON.stringify(first));
      check(`every waiting person is drawn in the order the core sent (${lang})`,
        rows.map((r) => r.name).join('|') === 'Sara Bennani|Youssef Bouziani', JSON.stringify(rows.map((r) => r.name)));
      check(`a handle is drawn where there is one and the note Telegram carried is shown (${lang})`,
        rows[0].handle === '@sara_b' && rows[0].about === 'I run the Thursday stream.' && rows[1].handle === '' && rows[1].about === '',
        JSON.stringify(rows.map((r) => [r.handle, r.about])));
      check(`each row says when the person asked (${lang})`,
        rows.every((r) => r.when.length > 0), JSON.stringify(rows.map((r) => r.when)));
      check(`the footer counts the people waiting (${lang})`, first.count === words.waiting, first.count);
      check(`both decisions are offered on a verified row (${lang})`,
        rows.every((r) => r.buttons.includes(words.approve) && r.buttons.includes(words.decline)), JSON.stringify(rows.map((r) => r.buttons)));
      check(`nothing is decided before a button is pressed (${lang})`, state.decides.length === 0, JSON.stringify(state.decides));

      state.invites = [];
      await page.click('#invite-label');
      await page.type('#invite-title', 'Visitors');
      await page.select('#invite-hours', '168');
      await page.click('#invite-approval');
      check(`approval excludes a usage limit (${lang})`,
        await page.$eval('#invite-uses', e => e.disabled && e.closest('div').hidden));
      check(`editing the form creates no invite (${lang})`, state.invites.length === 0);
      await page.click('#invite-form button');
      await page.waitForSelector('#invite-url', {visible:true,timeout:5000});
      const invite = state.invites[0];
      check(`one explicit invite carries the account, peer and constraints (${lang})`, state.invites.length === 1 &&
        invite.account_id === '5012345678' && invite.peer === CHANNEL.key && invite.uses === 0 &&
        invite.approval === true && invite.hours === 168 && invite.title === 'Visitors');
      check(`the new invite is available without sending it (${lang})`,
        await page.$eval('#invite-url', el => el.readOnly && el.value === 'https://t.me/+synthetic_fixture'));
      await page.click('#invite-label');

      // Approving sends the row's own handle, bound to the account and channel,
      // and the row goes because the list is re-read rather than patched.
      const listsBefore = state.lists;
      await page.click('#join-requests-list li[data-request="user:7"] .join-request-actions .approve');
      // Waiting on the state, and failing with a row that names it: a harness
      // that lets a timeout escape reports the runner's mood instead.
      const dropped = await page.waitForFunction(() => document.querySelectorAll('#join-requests-list li').length === 1,
        { timeout: 8000 }).then(() => true).catch(() => false);
      const approved = state.decides[0];
      check(`the decided row left the list (${lang})`, dropped, String((await rowsNow()).length));
      check(`the approval carried the account, the channel, the person and the row's own handle (${lang})`,
        approved?.account_id === '5012345678' && approved?.peer === 'channel:3' && approved?.user === 'user:7' &&
        approved?.revision === 'rev-sara' && approved?.approve === true &&
        Object.keys(approved || {}).length === 5, JSON.stringify(approved));
      const afterApprove = await rowsNow();
      check(`the decided person is gone and the other still waits (${lang})`,
        afterApprove.length === 1 && afterApprove[0].user === 'user:8', JSON.stringify(afterApprove.map((r) => r.user)));
      check(`the list was read again rather than edited in place (${lang})`, state.lists > listsBefore, `${listsBefore} -> ${state.lists}`);
      check(`the footer follows the new count (${lang})`,
        (await page.$eval('#join-requests-count', (el) => el.textContent.trim())) === words.one,
        await page.$eval('#join-requests-count', (el) => el.textContent.trim()));

      // Declining is the same path with the other answer.
      await page.click('#join-requests-list li[data-request="user:8"] .join-request-actions button:not(.approve)');
      await page.waitForFunction((want) => document.querySelector('#join-requests-status')?.textContent.trim() === want, { timeout: 8000 }, words.empty).catch(() => {});
      const declined = state.decides[1];
      check(`the decline carried the same binding with the other answer (${lang})`,
        declined?.user === 'user:8' && declined?.revision === 'rev-youssef' && declined?.approve === false, JSON.stringify(declined));
      check(`an empty list says nobody is waiting rather than showing nothing (${lang})`,
        (await page.$eval('#join-requests-status', (el) => el.textContent.trim())) === words.empty,
        await page.$eval('#join-requests-status', (el) => el.textContent.trim()));
      await page.click('#join-requests-close');
      await sleep(150);
      reset();

      // A request someone else answered: the refusal is said, and the list is
      // read again so the row that is gone leaves the screen.
      state.mode = 'stale';
      await openPanel();
      await page.waitForFunction(() => document.querySelectorAll('#join-requests-list li').length === 2, { timeout: 5000 });
      await page.click('#join-requests-list li[data-request="user:7"] .join-request-actions .approve');
      const saidStale = await page.waitForFunction((want) => document.querySelector('#join-requests-status')?.textContent.trim() === want,
        { timeout: 8000 }, words.stale).then(() => true).catch(() => false);
      check(`a request that is no longer waiting says so (${lang})`, saidStale,
        await page.$eval('#join-requests-status', (el) => el.textContent.trim()));
      check(`a refused decision was still sent exactly once (${lang})`, state.decides.length === 1, JSON.stringify(state.decides));
      await page.click('#join-requests-close');
      await sleep(150);
      reset();

      // A channel this account does not administer: the refusal is said, and no
      // empty list is drawn that would read as nobody waiting.
      state.mode = 'notadmin';
      await openPanel();
      const saidNotAdmin = await page.waitForFunction((want) => document.querySelector('#join-requests-status')?.textContent.trim() === want,
        { timeout: 5000 }, words.notadmin).then(() => true).catch(() => false);
      check(`a refusal hides the form and clears the old link (${lang})`,
        await page.evaluate(() => document.querySelector('#invite-panel').hidden && !document.querySelector('#invite-url').value));
      const notAdmin = await page.evaluate(() => ({
        rows: document.querySelectorAll('#join-requests-list li').length,
        list: document.querySelector('#join-requests-list').hidden,
      }));
      check(`a channel this account does not administer says so instead of an empty list (${lang})`,
        saidNotAdmin && notAdmin.rows === 0 && notAdmin.list === true, JSON.stringify({ saidNotAdmin, ...notAdmin }));
      await page.click('#join-requests-close');
      await sleep(150);

      // A listing the core could not verify completely is its own sentence, not
      // a generic failure: the difference is whether trying again can help.
      state.mode = 'incomplete';
      await openPanel();
      const saidIncomplete = await page.waitForFunction((want) => document.querySelector('#join-requests-status')?.textContent.trim() === want,
        { timeout: 5000 }, words.incomplete).then(() => true).catch(() => false);
      check(`an unverifiable list says that, not a generic failure (${lang})`, saidIncomplete,
        await page.$eval('#join-requests-status', (el) => el.textContent.trim()));
      await page.click('#join-requests-close');
      await sleep(150);
      reset();

      // A row the core could not verify carries no handle, so it offers no
      // decision: a button that can only be refused is worse than no button.
      state.mode = 'unverified';
      await openPanel();
      await page.waitForFunction(() => document.querySelectorAll('#join-requests-list li').length === 3, { timeout: 5000 });
      const unverified = (await rowsNow()).find((r) => r.user === 'user:9');
      check(`a row without a handle offers no decision and says why (${lang})`,
        unverified && unverified.buttons.length === 0 && unverified.note === words.unverified, JSON.stringify(unverified));
      await page.click('#join-requests-close');
      await sleep(150);
      reset();

      // The panel belongs to the chat it was opened on: an answer that arrives
      // after the panel closed must not paint over the next chat.
      await page.evaluate(() => { window.__holdJoinRequests = true; });
      await openPanel();
      await sleep(200);
      await page.evaluate(() => { window.__holdJoinRequests = false; });
      await page.click('#join-requests-close');
      await sleep(150);
      await page.evaluate(() => window.__releaseJoinRequests && window.__releaseJoinRequests());
      await sleep(400);
      const late = await page.evaluate(() => ({
        open: document.querySelector('#join-requests').open,
        rows: document.querySelectorAll('#join-requests-list li').length,
        status: document.querySelector('#join-requests-status').textContent.trim(),
      }));
      check(`a late answer cannot paint into a closed panel (${lang})`, late.open === false && late.rows === 0, JSON.stringify(late));

      check(`no page error while the panel was used (${lang})`, errors.length === 0, errors.join(' | '));
      } catch (err) {
        // A case that cannot even open the panel is a finding, not a crash: name
        // it and keep going, so the report says what broke instead of stopping
        // at a stack trace.
        check(`the panel flow ran to the end (${lang})`, false, String(err.message || err).split('\n')[0]);
      } finally {
        await context.close();
      }
    }
    const failed = results.filter((r) => !r.ok);
    for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ` [${r.detail}]` : ''}`);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    if (failed.length) process.exitCode = 1;
  } finally {
    await browser.close();
    server.close();
  }
})();
