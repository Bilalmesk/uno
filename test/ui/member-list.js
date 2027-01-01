// The member list. A group can finally say who is in it, and the parts worth
// proving are the ones a list gets wrong: the owner and the admins come first
// and stay first, the account itself is marked, a bot says it is a bot, the
// total is the chat's and not the page's, and a refusal says so instead of
// drawing an empty list that looks like an empty group.
//
//   node test/ui/member-list.js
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
const VIEWER = {
  owner: true, admin: true,
  rights: ['ban_users', 'add_admins', 'manage_call'],
  ceiling: ['ban_users', 'add_admins', 'invite_users', 'change_info', 'manage_call'],
};
const ROSTER = {
  peer: 'channel:3',
  total: 4,
  live: true,
  viewer: VIEWER,
  members: [
    { key: 'user:5012345678', kind: 'user', name: 'Bilal Meskine', username: 'Bilalmesk', self: true, admin: true, owner: true },
    { key: 'user:1', kind: 'user', name: 'Hamza Amrani', username: 'hamza_a', admin: true, editable: true,
      rank: '<b>Moderator</b>', promoted_by: 'Team Lead', rights: ['ban_users', 'manage_call', 'unknown_flag'] },
    { key: 'user:2', kind: 'user', name: 'Sara Bennani', editable: true },
    { key: 'user:9', kind: 'bot', name: 'Uno Bot', username: 'unobot' },
  ],
};
// The three shapes this review found: an account with no rights here, an owner
// who is not on the page of the roster, and an administrator holding a right
// the caller may not grant.
const PAYLOADS = {
  member: { ...ROSTER, viewer: {}, members: ROSTER.members.map(({ editable, ...m }) => m) },
  absent: { ...ROSTER, members: ROSTER.members.filter((m) => !m.self) },
  blocked: { ...ROSTER, members: ROSTER.members.map((m) => m.key === 'user:1' ? { ...m, editable: undefined, edit_blocked: 'rights' }
    : m.key === 'user:2' ? { ...m, editable: undefined, edit_blocked: 'ineligible' } : m) },
};
const state = { mode: 'ok', held: null };
const decisions = [];
const adminWrites = [];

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
    if (p === '/api/admin-log') {
      const params = url.searchParams;
      state.logReads = (state.logReads || 0) + 1;
      if (params.get('peer') !== CHANNEL.key || params.get('account_id') !== '5012345678' ||
          params.get('filter') === 'calls') return json(res, {}, 403);
      const first = { actor: '<b>Moderator</b>', kind: 'admin', date: NOW };
      const next = { actor: '', kind: 'restriction', date: NOW - 5 };
      if (params.get('before') === '9007199254741950') return json(res, { peer: CHANNEL.key, events: [next] });
      if (params.get('filter') === 'messages') return json(res, { peer: CHANNEL.key, events: [] });
      return json(res, { peer: CHANNEL.key, events: [first], before: '9007199254741950' });
    }
    if (p === '/api/members') {
      const peer = url.searchParams.get('peer');
      state.membersReads = (state.membersReads || 0) + 1;
      if (state.mode === 'refuse') return json(res, { error: 'The member list is unavailable.' }, 404);
      // An empty page is a fact about the page. The viewer's answer rides with
      // it and is the only thing that decides the controls: verified, unknown,
      // or a viewer who may ban but not read the log.
      if (state.mode === 'empty-verified') return json(res, { peer: ROSTER.peer, total: 0, members: [], viewer: VIEWER });
      if (state.mode === 'empty-unknown') return json(res, { peer: ROSTER.peer, total: 0, members: [], viewer: null });
      if (state.mode === 'ban-only') return json(res, { ...ROSTER, viewer: { owner: false, admin: false, rights: ['ban_users'], ceiling: ['ban_users'] } });
      if (state.mode === 'log-only') return json(res, { ...ROSTER, viewer: { owner: false, admin: true, rights: [], ceiling: [] } });
      if (peer !== ROSTER.peer) return json(res, { error: 'The member list is unavailable.' }, 404);
      const payload = state.mode === 'paged' ? { ...ROSTER, total: 40 } : (PAYLOADS[state.mode] || ROSTER);
      // 'slow' holds the answer so a case can change the chat while it is out.
      if (state.mode === 'slow') { state.held = (fail) => (fail ? json(res, { error: 'The member list is unavailable.' }, 404) : json(res, payload)); return; }
      return json(res, payload);
    }
    if (p === '/api/admin-rights') {
      if (req.method === 'POST') {
        let body = '';
        req.on('data', part => { body += part; });
        req.on('end', () => {
          const change = JSON.parse(body);
          adminWrites.push(change);
          if (change.action === 'dismiss') return json(res, {}, 409);
          json(res, { peer: change.peer, user: change.user, action: change.action });
        });
        return;
      }
      const user = url.searchParams.get('user');
      const member = ROSTER.members.find(m => m.key === user);
      if (!member || url.searchParams.get('peer') !== CHANNEL.key || url.searchParams.get('account_id') !== '5012345678') {
        return json(res, {}, 403);
      }
      return json(res, {
        user, name: member.name, peer: CHANNEL.key, existing: !!member.admin,
        rank: member.admin ? 'Mod' : '', rights: member.admin ? ['ban_users'] : [],
        allowed: ['ban_users', 'add_admins', 'invite_users'], revision: 'review-' + user,
      });
    }
    if (p === '/api/member-bans') {
      if (req.method !== 'POST') state.bansReads = (state.bansReads || 0) + 1;
      if (req.method === 'POST') {
        let raw = '';
        req.on('data', part => { raw += part; });
        req.on('end', () => {
          const data = JSON.parse(raw);
          decisions.push(data);
          const answer = () => {
            if (state.mode === 'deny-ban') return json(res, {}, 403);
            const until = data.action === 'unban' ? 0 : (data.hours > 0 ? NOW + data.hours * 3600 : 0);
            json(res, { peer: data.peer, user: data.user, action: data.action, until });
          };
          // 'hold' keeps the answer so a case can move the session while the
          // decision is out, which is the moment the interface cannot take back.
          if (state.holdBan) {
            state.heldBan = answer;
            return;
          }
          answer();
        });
        return;
      }
      const mode = url.searchParams.get('mode');
      const answer = () => {
        if (url.searchParams.get('account_id') !== '5012345678' || url.searchParams.get('peer') !== CHANNEL.key ||
            state.mode === 'no-ban-rights') return json(res, {}, 403);
        json(res, { peer: CHANNEL.key, mode, members: [
          { key: 'user:2', name: '<b>Sara</b>', username: 'sara', revision: 'test-' + mode,
            ...(mode === 'banned' ? { until: NOW + 720 * 3600 } : {}) },
        ] });
      };
      // 'holdBanList' keeps the roster so a case can move the session while the
      // list is genuinely in flight, which is when a late row would be stamped.
      if (state.holdBanList) {
        state.heldBanList = answer;
        return;
      }
      return answer();
    }
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'This app uses the Telegram API.' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      // Kept so a case can push the app's own events down the app's own stream,
      // rather than calling the handler the stream would have called.
      state.events = res;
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
    // The words the panel draws, per language: the badges are translated, so an
    // assertion written in English would pass in one language and fail in the
    // other for the wrong reason.
    const WORDS = {
      en: { owner: 'Owner', admin: 'Admin', bot: 'Bot', you: 'You', total: '4 members', paged: '4 of 40 shown', refused: 'Could not load the member list.', nobody: 'Nobody is listed here.', logRefused: 'Could not load the admin log. Check your admin access.' },
      ar: { owner: 'المالك', admin: 'مشرف', bot: 'بوت', you: 'أنت', total: 'الأعضاء: 4', paged: 'المعروض 4 من 40', refused: 'تعذّر تحميل قائمة الأعضاء.', nobody: 'لا أحد مُدرج هنا.', logRefused: 'تعذّر تحميل سجل المشرفين. تحقّق من صلاحيات الإشراف.' },
    };
    for (const lang of ['en', 'ar']) {
      const words = WORDS[lang];
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.evaluateOnNewDocument((l) => localStorage.setItem('uno-lang', l), lang);
      // A response that has already resolved is not cancelled by an abort, and
      // the await then runs straight on into the guard. The real server cannot
      // model that race, so the shim does: while __holdMembers is set, a members
      // request returns a promise that ignores init.signal and resolves only
      // when the case releases it.
      await page.evaluateOnNewDocument((payload) => {
        const real = window.fetch.bind(window);
        window.__membersPayload = payload;
        window.__holdMembers = false;
        window.__releaseMembers = null;
        window.fetch = (input, init) => {
          const url = typeof input === 'string' ? input : (input && input.url) || '';
          if (url.includes('/api/admin-log?') && url.includes('filter=rights')) {
            return new Promise(resolve => {
              window.__releaseLog = () => resolve(new Response(JSON.stringify({
                peer: 'channel:3', events: [{ actor: 'Stale', kind: 'admin', date: 1 }],
              }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            });
          }
          if (url.includes('/api/members') && window.__holdMembers) {
            return new Promise((resolve) => {
              window.__releaseMembers = () => resolve(new Response(window.__membersPayload, { status: 200, headers: { 'Content-Type': 'application/json' } }));
            });
          }
          return real(input, init);
        };
      }, JSON.stringify(ROSTER));
      await page.goto(base + '#peer=channel:3', { waitUntil: 'networkidle2' });
      await page.waitForSelector('.row[data-peer]');

      // The menu is opened the way a reader opens it: right-click on the header.
      const openMenu = async () => {
        // Whatever was open before belongs to the previous case: a menu that is
        // already up swallows the right-click that is meant to open it.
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

      const actions = await openMenu();
      check(`a channel's header menu offers the member list (${lang})`, actions.includes('members'), JSON.stringify(actions));
      await page.click('#chat-header-menu [data-chat-header-action="members"]');
      await page.waitForFunction(() => document.querySelector('#members')?.open === true, { timeout: 5000 });
      await page.waitForFunction(() => document.querySelectorAll('#members-list .member-row').length > 0, { timeout: 5000 });

      const roster = await page.evaluate(() => ({
        title: document.querySelector('#members-title').textContent.trim(),
        peer: document.querySelector('#members-peer').textContent.trim(),
        count: document.querySelector('#members-count').textContent.trim(),
        status: document.querySelector('#members-status').textContent.trim(),
        rows: Array.from(document.querySelectorAll('#members-list .member-row')).map((row) => ({
          key: row.dataset.member,
          name: row.querySelector('strong').textContent.trim(),
          handle: row.querySelector('.member-username')?.textContent.trim() || '',
          badges: Array.from(row.querySelectorAll('.member-badge')).map((b) => b.textContent.trim()),
        })),
      }));
      const names = roster.rows.map((row) => row.name);
      check(`the roster draws every member in the order the core sent (${lang})`,
        names.join('|') === 'Bilal Meskine|Hamza Amrani|Sara Bennani|Uno Bot', JSON.stringify(names));
      check(`the owner is first and marked as the owner and as me (${lang})`,
        roster.rows[0].badges.includes(words.owner) && roster.rows[0].badges.includes(words.you), JSON.stringify(roster.rows[0].badges));
      check(`an admin is marked as an admin and not as the owner (${lang})`,
        roster.rows[1].badges.includes(words.admin) && !roster.rows[1].badges.includes(words.owner), JSON.stringify(roster.rows[1].badges));
      check(`a plain member carries no badge (${lang})`, roster.rows[2].badges.length === 0, JSON.stringify(roster.rows[2].badges));
      check(`a bot says it is a bot (${lang})`, roster.rows[3].badges.includes(words.bot), JSON.stringify(roster.rows[3].badges));
      check(`handles are drawn where there is one (${lang})`,
        roster.rows[0].handle === '@Bilalmesk' && roster.rows[2].handle === '',
        JSON.stringify(roster.rows.map((row) => row.handle)));
      check(`the footer says how many the chat holds (${lang})`, roster.count === words.total, roster.count);
      check(`the panel names the chat it belongs to (${lang})`, roster.peer === 'Build Room', roster.peer);
      decisions.length = 0;
      await page.click('#manage-bans');
      const choose = async () => {
        await page.waitForSelector('#ban-rows button', { visible: true, timeout: 5000 });
        await page.click('#ban-rows button');
      };
      await choose();
      check(`unban explains readmission and focuses cancel (${lang})`, await page.evaluate(language =>
        document.activeElement.id === 'ban-cancel' && document.querySelector('#ban-time').hidden &&
        document.querySelector('#ban-effect').textContent.includes(language === 'ar' ? 'لن تُرسل' : 'No invitation') &&
        !document.querySelector('#ban-person b'), lang));
      await page.click('#ban-cancel');
      await page.type('#ban-search', 'not-here');
      check(`cancel and search never change membership (${lang})`,
        !decisions.length && await page.$eval('#ban-rows', list => list.hidden));
      await page.select('#ban-mode', 'recent');
      await choose();
      check(`a ban defaults to a day and needs confirmation (${lang})`,
        !decisions.length && await page.$eval('#ban-hours', s => s.value === '24'));
      await page.select('#ban-hours', '168');
      await page.click('#ban-confirm');
      await page.waitForFunction(() => document.activeElement.id === 'ban-refresh');
      const accepted = await page.$eval('#ban-status', el => el.textContent);
      const acceptedWords = await page.evaluate((until) => {
        const when = new Intl.DateTimeFormat(dateLocale(), { dateStyle: 'short', timeStyle: 'short' }).format(new Date(until * 1000));
        return t('Telegram accepted the ban. Requested end: {when}.').replace('{when}', () => when);
      }, NOW + 168 * 3600);
      check(`one scoped timed ban (${lang})`, decisions.length === 1 && decisions[0].account_id === '5012345678' &&
        decisions[0].peer === CHANNEL.key && decisions[0].user === 'user:2' && decisions[0].revision === 'test-recent' &&
        decisions[0].action === 'ban' && decisions[0].hours === 168, JSON.stringify(decisions[0]));
      check(`the line says what was accepted and the end that was requested (${lang})`, accepted === acceptedWords, accepted + ' != ' + acceptedWords);

      // A duration that is not one of the accepted values used to reach the core
      // as Number('') = 0, a ban with no end. It is refused instead.
      await page.select('#ban-mode', 'recent');
      await choose();
      await page.evaluate(() => { document.querySelector('#ban-hours').value = ''; });
      const sentBefore = decisions.length;
      await page.click('#ban-confirm');
      await sleep(200);
      const refusedDuration = await page.evaluate(() => ({
        status: document.querySelector('#ban-status').textContent,
        choice: document.querySelector('#ban-choice').hidden,
      }));
      check(`an empty duration is refused, not sent as permanent (${lang})`,
        decisions.length === sentBefore && refusedDuration.choice === false &&
        refusedDuration.status === (lang === 'ar' ? 'اختر مدة الحظر.' : 'Choose a ban duration.'),
        JSON.stringify({ sent: decisions.length - sentBefore, ...refusedDuration }));
      await page.select('#ban-mode', 'banned');
      await choose();
      const listedEnd = await page.evaluate(() => document.querySelector('#ban-rows .member-when')?.textContent || '');
      const wantedEnd = await page.evaluate((until) =>
        new Intl.DateTimeFormat(dateLocale(), { dateStyle: 'short', timeStyle: 'short' }).format(new Date(until * 1000)),
        NOW + 720 * 3600);
      check(`a thirty-day ban shows its end in the banned list (${lang})`, listedEnd === wantedEnd, listedEnd + ' != ' + wantedEnd);
      state.mode = 'deny-ban';
      await page.click('#ban-confirm');
      await page.waitForFunction(() => document.activeElement.id === 'ban-refresh');
      check(`a refused unban is never retried (${lang})`,
        decisions.length === 2 && decisions[1].action === 'unban' && decisions[1].hours === 0 &&
        decisions[1].revision === 'test-banned' && !(await page.$('#ban-rows li')) &&
        (await page.$eval('#ban-status', el => el.textContent)).includes(lang === 'ar' ? 'تعذّر تأكيد' : 'Could not confirm'));
      // A review belongs to the session that made it. If the session moves
      // before the call goes out, nothing is sent at all.
      state.mode = 'ok';
      await page.select('#ban-mode', 'recent');
      await choose();
      const accountBefore = await page.evaluate(() => signedInAccount());
      await page.evaluate(() => bumpSessionGeneration());
      const accountAfter = await page.evaluate(() => signedInAccount());
      const beforeMoved = decisions.length;
      await page.click('#ban-confirm');
      await page.waitForFunction(() => {
        const text = document.querySelector('#ban-status').textContent;
        return text.includes('قديمة') || text.includes('out of date');
      }, { timeout: 3000 }).catch(() => {});
      const refusedMoved = await page.$eval('#ban-status', el => el.textContent);
      check(`a review from a session that moved is never sent (${lang})`,
        decisions.length === beforeMoved && /قديمة|out of date/.test(refusedMoved),
        `${decisions.length - beforeMoved} sent, status ${refusedMoved}`);
      check(`the same account after a restart is still a moved session (${lang})`,
        Boolean(accountBefore) && accountBefore === accountAfter, `${accountBefore} -> ${accountAfter}`);
      await page.click('#ban-refresh');
      await page.waitForFunction(() => !document.querySelector('#ban-status').children.length);

      // A call that was already admitted cannot be taken back. If the session
      // moves while it is out, the interface records an outcome it cannot claim
      // and offers no further decision until the list is read again.
      await page.select('#ban-mode', 'recent');
      await choose();
      state.holdBan = true;
      state.heldBan = null;
      const beforeHeld = decisions.length;
      await page.click('#ban-confirm');
      const heldDeadline = Date.now() + 5000;
      while (!state.heldBan && Date.now() < heldDeadline) await new Promise((r) => setTimeout(r, 20));
      check(`the decision reached the core once before the session moved (${lang})`,
        Boolean(state.heldBan) && decisions.length === beforeHeld + 1, `${decisions.length - beforeHeld} sent`);
      await page.evaluate(() => bumpSessionGeneration());
      state.holdBan = false;
      state.heldBan();
      await page.waitForFunction(() => {
        const text = document.querySelector('#ban-status').textContent;
        return text.includes('طُبّق') || text.includes('may have been applied');
      }, { timeout: 3000 }).catch(() => {});
      const unknown = await page.evaluate(() => ({
        text: document.querySelector('#ban-status').textContent,
        // Language-independent: anything that is not the "may have been applied"
        // sentence is the interface claiming an outcome it cannot stand behind.
        claimed: !/may have been applied|طُبّق/.test(document.querySelector('#ban-status').textContent),
        rows: Boolean(document.querySelector('#ban-rows button')),
      }));
      check(`an admitted decision whose session moved is not published as applied (${lang})`,
        !unknown.claimed && !unknown.rows && decisions.length === beforeHeld + 1, JSON.stringify(unknown));
      await page.click('#ban-refresh');
      await page.waitForFunction(() => !document.querySelector('#ban-status').children.length);

      // A decision is settled once: a second confirm while the first is out is
      // not a second call.
      await page.select('#ban-mode', 'recent');
      await choose();
      state.holdBan = true;
      state.heldBan = null;
      const beforeDouble = decisions.length;
      await page.click('#ban-confirm');
      const doubleDeadline = Date.now() + 5000;
      while (!state.heldBan && Date.now() < doubleDeadline) await new Promise((r) => setTimeout(r, 20));
      await page.click('#ban-confirm').catch(() => {});
      await page.click('#ban-confirm').catch(() => {});
      state.holdBan = false;
      state.heldBan();
      await page.waitForFunction(() => document.activeElement.id === 'ban-refresh');
      check(`a decision is settled once (${lang})`,
        decisions.length === beforeDouble + 1, `${decisions.length - beforeDouble} sent`);

      // A list that lands after the session moved is refused before any of its
      // rows are published: a late row must not be usable as a fresh review.
      state.mode = 'ok';
      state.holdBanList = true;
      state.heldBanList = null;
      await page.click('#ban-refresh');
      const listDeadline = Date.now() + 5000;
      while (!state.heldBanList && Date.now() < listDeadline) await new Promise((r) => setTimeout(r, 20));
      check(`the ban list read is in flight before the session moves (${lang})`, Boolean(state.heldBanList));
      await page.evaluate(() => bumpSessionGeneration());
      state.holdBanList = false;
      state.heldBanList();
      await page.waitForFunction(() => {
        const text = document.querySelector('#ban-status').textContent;
        return text.includes('القائمة قديمة') || text.includes('list is out of date');
      }, { timeout: 3000 }).catch(() => {});
      const lateList = await page.evaluate(() => ({
        text: document.querySelector('#ban-status').textContent,
        rows: Boolean(document.querySelector('#ban-rows button')),
      }));
      check(`a list that lands after the session moved publishes no rows (${lang})`,
        !lateList.rows && /القائمة قديمة|list is out of date/.test(lateList.text), JSON.stringify(lateList));
      await page.click('#ban-refresh');
      await page.waitForFunction(() => !document.querySelector('#ban-status').children.length);

      // A rejection that belongs to a session that has moved is not this
      // session's failure: it is an outcome nobody can claim.
      state.mode = 'deny-ban';
      await page.select('#ban-mode', 'recent');
      await choose();
      state.holdBan = true;
      state.heldBan = null;
      const beforeRejected = decisions.length;
      await page.click('#ban-confirm');
      const rejectDeadline = Date.now() + 5000;
      while (!state.heldBan && Date.now() < rejectDeadline) await new Promise((r) => setTimeout(r, 20));
      await page.evaluate(() => bumpSessionGeneration());
      state.holdBan = false;
      state.heldBan();
      await page.waitForFunction(() => {
        const text = document.querySelector('#ban-status').textContent;
        return text.includes('طُبّق') || text.includes('may have been applied');
      }, { timeout: 3000 }).catch(() => {});
      const rejected = await page.$eval('#ban-status', el => el.textContent);
      check(`a held rejection from a moved session is not reported as this session's failure (${lang})`,
        !/تعذّر تأكيد|Could not confirm/.test(rejected) && /طُبّق|may have been applied/.test(rejected) &&
        decisions.length === beforeRejected + 1, rejected);
      state.mode = 'ok';
      await page.click('#ban-refresh');
      await page.waitForFunction(() => !document.querySelector('#ban-status').children.length);

      state.mode = 'no-ban-rights';
      await page.click('#ban-refresh');
      await page.waitForFunction(() => !document.querySelector('#ban-status').children.length);
      check(`no authority leaves no selectable rows (${lang})`,
        !(await page.$('#ban-rows button')) && (await page.$eval('#ban-status', el => el.textContent)).includes(lang === 'ar' ? 'تعذّر التحقّق' : 'Could not verify'));
      state.mode = 'ok';
      await page.click('#ban-close');
      await page.waitForSelector('#members-list summary', { visible: true });
      await page.focus('#members-list summary');
      await page.keyboard.press('Enter');
      const admin = await page.evaluate(() => {
        const panels = document.querySelectorAll('#members-list details');
        const d = panels[0];
        return { count: panels.length, open: d.open, text: d.innerText, markup: !!d.querySelector('b') };
      });
      check(`only reported admin rights are shown by keyboard (${lang})`,
        admin.count === 1 && admin.open && admin.text.includes(lang === 'ar' ? 'حظر المستخدمين' : 'Ban users') &&
        admin.text.includes(lang === 'ar' ? 'إدارة المكالمات' : 'Manage calls') &&
        !admin.text.includes('unknown_flag') && !admin.text.includes(lang === 'ar' ? 'إضافة مشرفين' : 'Add admins'), admin.text);
      check(`the title is plain text and the promoter is named (${lang})`,
        admin.text.includes('<b>Moderator</b>') && !admin.markup && admin.text.includes('Team Lead'), admin.text);

      adminWrites.length = 0;
      const editUser = async id => {
        const selector = '#members-list [data-member="user:' + id + '"] .edit-admin';
        await page.waitForSelector(selector, { visible: true });
        await page.click(selector);
        await page.waitForSelector('#admin-choices input', { visible: true });
      };
      check(`no authoring button for owner, self or bot (${lang})`,
        await page.$$eval('#members-list .edit-admin', buttons => buttons.length === 2 &&
          buttons.every(b => ['user:1','user:2'].includes(b.closest('li').dataset.member))));
      await editUser(2);
      check(`promotion starts without grants and no dismissal (${lang})`,
        !(await page.$('#admin-choices :checked')) && await page.$eval('#admin-dismiss', button => button.hidden));
      await page.click('#admin-review');
      check(`empty grants are refused (${lang})`, !adminWrites.length && await page.$eval('#admin-check', el => el.hidden));
      await page.click('#admin-choices [value="add_admins"]');
      await page.click('#admin-review');
      check(`delegation is explicit and back is focused (${lang})`,
        !adminWrites.length && await page.evaluate(language => document.activeElement.id === 'admin-back' &&
          document.querySelector('#admin-diff').innerText.includes(language === 'ar' ? 'بتعيين مشرفين' : 'appoint other administrators'), lang));
      await page.click('#admin-back');
      await page.click('#admin-choices [value="add_admins"]');
      await page.click('#admin-choices [value="invite_users"]');
      await page.type('#admin-rank', '<b>Lead</b>');
      await page.click('#admin-review');
      check(`review uses text for the new title (${lang})`,
        !(await page.$('#admin-diff b')) && (await page.$eval('#admin-diff', el => el.textContent)).includes('<b>Lead</b>'));
      await page.click('#admin-commit');
      await page.waitForFunction(text => document.querySelector('#admin-status').textContent === text, { timeout: 5000 },
        lang === 'ar' ? 'تم تحديث المشرف.' : 'Administrator updated.');
      const promotion = adminWrites[0];
      check(`only confirmed grants were submitted (${lang})`,
        adminWrites.length === 1 && promotion.rights.join() === 'invite_users' && promotion.action === 'save' &&
        promotion.user === 'user:2' && promotion.rank === '<b>Lead</b>' && promotion.revision === 'review-user:2' &&
        promotion.peer === CHANNEL.key && promotion.account_id === '5012345678');
      await page.click('#admin-close');
      await editUser(1);
      check(`only server-provided rights are available (${lang})`,
        await page.$$eval('#admin-choices input', all => all.length === 3 && all.filter(i => i.checked).map(i => i.value).join() === 'ban_users'));
      await page.click('#admin-dismiss');
      check(`dismissal waits for its own confirmation (${lang})`,
        adminWrites.length === 1 && await page.$eval('#admin-commit', el => el.textContent) === (lang === 'ar' ? 'تأكيد الإعفاء' : 'Confirm dismissal'));
      await page.click('#admin-commit');
      await page.waitForFunction(text => document.querySelector('#admin-status').textContent.includes(text), { timeout: 5000 },
        lang === 'ar' ? 'تعذّر تأكيد' : 'Could not confirm');
      check(`dismissal refusal consumes the review once (${lang})`, adminWrites.length === 2 &&
        adminWrites[1].action === 'dismiss' && !adminWrites[1].rights.length && adminWrites[1].user === 'user:1');
      await page.click('#admin-close');
      await page.waitForSelector('#members-list .member-row', { visible: true });

      await page.click('#admin-log-toggle');
      await page.waitForSelector('#members-list .admin-event');
      const log = await page.$eval('#members', panel => ({
        title: panel.querySelector('#admin-log-toggle').textContent.trim(),
        text: panel.querySelector('.admin-event').innerText,
        markup: !!panel.querySelector('.admin-event b'),
        date: panel.querySelector('.admin-event time').dateTime,
      }));
      check(`admin log is localized and text only (${lang})`,
        log.title === (lang === 'ar' ? 'سجل المشرفين' : 'Admin log') &&
        log.text.includes(lang === 'ar' ? 'غيّر صلاحيات المشرف' : 'Changed administrator rights') &&
        log.text.includes('<b>Moderator</b>') && !log.markup && log.date === new Date(NOW * 1000).toISOString(), log.text);
      await page.click('#admin-log-older');
      await page.waitForFunction(date => document.querySelector('.admin-event time')?.dateTime === date, { timeout: 5000 }, new Date((NOW - 5) * 1000).toISOString());
      check(`the cursor retains all its digits and the last page ends (${lang})`,
        await page.$eval('#admin-log-older', b => b.hidden));
      await page.select('#admin-log-filter', 'rights');
      await page.waitForFunction(() => !!window.__releaseLog);
      await page.select('#admin-log-filter', 'messages');
      await page.waitForFunction(() => !document.querySelector('#members-refresh').hasAttribute('aria-disabled'));
      await page.evaluate(async () => {
        window.__releaseLog();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      check(`a retired log filter cannot repaint the dialog (${lang})`,
        !(await page.$eval('#members', panel => panel.textContent.includes('Stale'))));
      check(`empty filter results clear the previous page (${lang})`,
        await page.$eval('#members-status', s => s.textContent) === (lang === 'ar' ? 'لم يتم العثور على أحداث.' : 'No events found.') &&
        !(await page.$('.admin-event')));
      await page.select('#admin-log-filter', 'calls');
      // The refusal settles into the unverified state: the sentence is on
      // screen and Refresh is marked unavailable rather than left looking live.
      await page.waitForFunction(
        (words) => document.querySelector('#members-status').textContent.trim() === words.logRefused,
        { timeout: 5000 }, words).catch(() => {});
      check(`admin log refusal is distinct from empty (${lang})`,
        (await page.$eval('#members-status', s => s.textContent)).includes(lang === 'ar' ? 'تعذّر تحميل سجل المشرفين' : 'Could not load the admin log'));
      await page.click('#admin-log-toggle');
      await page.waitForSelector('#members-list .member-row');
      check(`returning to the roster clears event controls (${lang})`,
        await page.$eval('#admin-log-filter', el => el.hidden));

      // Closing and reopening reads again: the roster is never a cache.
      await page.click('#members-close');
      await sleep(200);
      const closed = await page.evaluate(() => ({ open: document.querySelector('#members').open, rows: document.querySelectorAll('#members-list .member-row').length }));
      check(`closing the panel empties it (${lang})`, closed.open === false && closed.rows === 0, JSON.stringify(closed));

      // A page shorter than the chat says so rather than looking like the whole group.
      state.mode = 'paged';
      await openMenu();
      await page.click('#chat-header-menu [data-chat-header-action="members"]');
      await page.waitForFunction(() => document.querySelectorAll('#members-list .member-row').length > 0, { timeout: 5000 });
      const paged = await page.$eval('#members-count', (el) => el.textContent.trim());
      check(`a page shorter than the chat says how much is missing (${lang})`, paged === words.paged, paged);
      await page.click('#members-close');
      await sleep(150);

      // A refusal says so; an empty list would read as an empty group.
      state.mode = 'refuse';
      await openMenu();
      await page.click('#chat-header-menu [data-chat-header-action="members"]');
      // Waiting for the failure itself, not for any text: the loading line is
      // text too, and a row that accepts it proves nothing.
      const saidFailure = await page.waitForFunction(
        (want) => document.querySelector('#members-status')?.textContent.trim() === want,
        { timeout: 5000 }, words.refused).then(() => true).catch(() => false);
      const refused = await page.evaluate(() => ({
        status: document.querySelector('#members-status').textContent.trim(),
        rows: document.querySelectorAll('#members-list .member-row').length,
        list: document.querySelector('#members-list').hidden,
      }));
      check(`a refusal is said, and the list is not drawn empty (${lang})`,
        saidFailure && refused.rows === 0 && refused.list === true, JSON.stringify({ saidFailure, ...refused }));
      await page.click('#members-close');
      await sleep(150);
      state.mode = 'ok';

      // The panel belongs to the chat it was opened on: switching chats must not
      // leave one group's members under another group's title.
      state.mode = 'ok';
      await openMenu();
      await page.click('#chat-header-menu [data-chat-header-action="members"]');
      await page.waitForFunction(() => document.querySelectorAll('#members-list .member-row').length > 0, { timeout: 5000 });
      await page.evaluate(() => openPeer('user:1'));
      await sleep(500);
      const afterSwitch = await page.evaluate(() => ({ open: document.querySelector('#members').open, rows: document.querySelectorAll('#members-list .member-row').length }));
      check(`switching chats closes the roster it belonged to (${lang})`,
        afterSwitch.open === false && afterSwitch.rows === 0, JSON.stringify(afterSwitch));

      // A roster answer that lands after the chat changed must draw nothing: the
      // guard that drops a late answer is the only thing standing between a
      // closed panel and another group's members under this chat's title.
      await page.evaluate(() => openPeer('channel:3'));
      await sleep(500);
      state.mode = 'slow';
      await openMenu();
      await page.click('#chat-header-menu [data-chat-header-action="members"]');
      await sleep(200);
      const pending = await page.evaluate(() => document.querySelector('#members').open);
      await page.evaluate(() => openPeer('user:1'));
      await sleep(300);
      release();
      await sleep(500);
      const late = await page.evaluate(() => ({
        open: document.querySelector('#members').open,
        rows: document.querySelectorAll('#members-list .member-row').length,
        status: document.querySelector('#members-status').textContent.trim(),
      }));
      check(`a roster answer that lands after the chat changed draws nothing (${lang})`,
        pending === true && late.open === false && late.rows === 0 && late.status === '', JSON.stringify({ pending, ...late }));
      state.mode = 'ok';

      // The same race, but modelled so the abort cannot hide the guard: the
      // response resolves after the panel is gone and the abort has no effect on
      // it. Breaking membersCurrent alone must redden this one.
      await page.evaluate(() => openPeer('channel:3'));
      await sleep(500);
      await page.evaluate(() => { window.__holdMembers = true; });
      await openMenu();
      await page.click('#chat-header-menu [data-chat-header-action="members"]');
      await sleep(200);
      const shimPending = await page.evaluate(() => document.querySelector('#members').open);
      await page.evaluate(() => openPeer('user:1'));
      await sleep(300);
      await page.evaluate(() => { if (window.__releaseMembers) window.__releaseMembers(); window.__holdMembers = false; });
      await sleep(500);
      const shimLate = await page.evaluate(() => ({
        open: document.querySelector('#members').open,
        rows: document.querySelectorAll('#members-list .member-row').length,
        status: document.querySelector('#members-status').textContent.trim(),
      }));
      check(`an answer that resolved after the chat changed cannot repaint it (${lang})`,
        shimPending === true && shimLate.open === false && shimLate.rows === 0 && shimLate.status === '', JSON.stringify({ shimPending, ...shimLate }));

      // A person has no roster, so the menu must not offer one.
      await page.evaluate(() => openPeer('user:1'));
      await sleep(500);
      const personActions = await openMenu();
      check(`a person's header menu offers no member list (${lang})`, !personActions.includes('members'), JSON.stringify(personActions));
      await page.keyboard.press('Escape');

      // An account with no rights here is offered none of the three entries:
      // before this, every one of them was a click that ended in a refusal.
      await page.evaluate(() => openPeer('channel:3'));
      await sleep(400);
      state.mode = 'member';
      await openMenu();
      await page.click('#chat-header-menu [data-chat-header-action="members"]');
      await page.waitForFunction(() => document.querySelectorAll('#members-list .member-row').length > 0, { timeout: 5000 });
      const asMember = await page.evaluate(() => ({
        bans: document.querySelector('#manage-bans').hidden,
        log: document.querySelector('#admin-log-controls').hidden,
        edits: document.querySelectorAll('#members-list .edit-admin').length,
      }));
      check(`a plain member is offered no ban, log or edit entry (${lang})`,
        asMember.bans === true && asMember.log === true && asMember.edits === 0, JSON.stringify(asMember));
      await page.click('#members-close');
      await sleep(150);

      // The owner outside the page of the roster still gets every entry, which
      // is what reading the caller's own row buys.
      state.mode = 'absent';
      await openMenu();
      await page.click('#chat-header-menu [data-chat-header-action="members"]');
      await page.waitForFunction(() => document.querySelectorAll('#members-list .member-row').length > 0, { timeout: 5000 });
      const absent = await page.evaluate(() => ({
        rows: document.querySelectorAll('#members-list .member-row').length,
        bans: document.querySelector('#manage-bans').hidden,
        log: document.querySelector('#admin-log-controls').hidden,
        edits: document.querySelectorAll('#members-list .edit-admin').length,
      }));
      check(`the caller outside the page still gets the entries (${lang})`,
        absent.rows === 3 && absent.bans === false && absent.log === false && absent.edits === 2, JSON.stringify(absent));
      await page.click('#members-close');
      await sleep(150);

      // An administrator holding a right beyond the ceiling keeps the entry,
      // disabled, and says which reason it is.
      state.mode = 'blocked';
      await openMenu();
      await page.click('#chat-header-menu [data-chat-header-action="members"]');
      await page.waitForSelector('#members-list [data-member="user:1"] .edit-admin', { timeout: 5000 });
      const blocked = await page.evaluate(() => {
        const held = document.querySelector('#members-list [data-member="user:1"] .edit-admin');
        const paid = document.querySelector('#members-list [data-member="user:2"] .edit-admin');
        return {
          disabled: held.disabled, title: held.title, label: held.getAttribute('aria-label'),
          paid: paid && paid.disabled, paidTitle: paid && paid.title,
        };
      });
      check(`an administrator beyond the ceiling is disabled with its reason (${lang})`,
        blocked.disabled === true && blocked.title.length > 0 && blocked.label.includes(blocked.title) &&
        blocked.paid === true && blocked.paidTitle.length > 0 && blocked.paidTitle !== blocked.title,
        JSON.stringify(blocked));
      state.mode = 'ok';
      await page.click('#members-close');
      await sleep(150);

      // The controls that need a right come from the viewer's own answer, and
      // an answer nobody has - in flight, failed, or closed - offers nothing.
      // Six cases on one modal, in order, with the reads counted so a case can
      // prove the request was admitted rather than assume it.
      // The DOM is read in the page; the counters live here, in the fixture.
      const controls = async () => {
        const dom = await page.evaluate(() => ({
          bans: { hidden: document.querySelector('#manage-bans').hidden, disabled: document.querySelector('#manage-bans').disabled },
          log: { hidden: document.querySelector('#admin-log-controls').hidden },
          banOpen: document.querySelector('#member-bans').open,
          filter: document.querySelector('#admin-log-filter').value,
          filterDisabled: document.querySelector('#admin-log-filter').disabled,
          olderHidden: document.querySelector('#admin-log-older').hidden,
          refreshDisabled: document.querySelector('#members-refresh').getAttribute('aria-disabled'),
        }));
        return { ...dom, reads: state.membersReads || 0, decisions: decisions.length,
          bansReads: state.bansReads || 0, logReads: state.logReads || 0 };
      };
      const reopen = async (mode) => {
        state.mode = mode;
        await page.keyboard.press('Escape').catch(() => {});
        await page.evaluate(() => {
          for (const sel of ['#member-bans', '#members', '#admin-edit']) { const d = document.querySelector(sel); if (d && d.open) d.close(); }
        });
        await sleep(200);
        await page.evaluate(() => openPeer('channel:3'));
        await sleep(400);
        await openMenu();
        await page.click('#chat-header-menu [data-chat-header-action="members"]');
        await sleep(500);
      };

      // 1. Positive control: a viewer who owns the chat gets both controls.
      state.membersReads = 0;
      await reopen('ok');
      const granted = await controls();
      check(`a verified viewer who owns the chat gets both controls (${lang})`,
        granted.bans.hidden === false && granted.bans.disabled === false && granted.log.hidden === false && granted.reads >= 1,
        JSON.stringify(granted));

      // 2. Held refresh: the request is admitted and counted, and while it is
      //    out nothing that needs a right is offered.
      state.mode = 'slow';
      state.held = null;
      const readsBefore = (await controls()).reads;
      await page.click('#members-refresh');
      for (let i = 0; i < 25 && !state.held; i++) await sleep(100);
      const held = await controls();
      check(`a refresh in flight withdraws both controls, and the read was admitted (${lang})`,
        Boolean(state.held) && held.reads === readsBefore + 1 && held.bans.hidden === true && held.log.hidden === true,
        JSON.stringify({ heldRequest: Boolean(state.held), readsBefore, ...held }));

      // 3. That same held refresh resolves to an error.
      if (state.held) state.held(true);
      await page.waitForFunction(() => document.querySelector('#members-status').textContent.trim().length > 0, { timeout: 5000 }).catch(() => {});
      const failed = await controls();
      // dispatchEvent, not click(): a click on a disabled control is discarded by
      // the browser before any listener runs, so it would prove the attribute and
      // not the guard. A dispatched event reaches the handler whatever the
      // disabled state says, which is the thing being tested.
      await page.evaluate(() => {
        for (const sel of ['#manage-bans', '#admin-log-toggle']) {
          document.querySelector(sel).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        }
      });
      await sleep(300);
      const failedAfter = await controls();
      check(`a refresh that fails leaves nothing that needs a right, and neither handler runs (${lang})`,
        failed.bans.hidden === true && failed.log.hidden === true && failedAfter.banOpen === false &&
        failedAfter.bansReads === failed.bansReads && failedAfter.logReads === failed.logReads,
        JSON.stringify({ ...failed, after: { banOpen: failedAfter.banOpen, bansReads: failedAfter.bansReads, logReads: failedAfter.logReads } }));

      // 4. An empty page with a verified viewer keeps them: the page is empty,
      //    the person is not unknown.
      await reopen('empty-verified');
      const emptyVerified = await controls();
      check(`an empty roster with a verified viewer keeps both controls (${lang})`,
        emptyVerified.bans.hidden === false && emptyVerified.log.hidden === false,
        JSON.stringify(emptyVerified));

      // 5. The same empty page with no viewer answer offers nothing.
      await reopen('empty-unknown');
      const emptyUnknown = await controls();
      check(`an empty roster with no viewer answer offers nothing (${lang})`,
        emptyUnknown.bans.hidden === true && emptyUnknown.log.hidden === true, JSON.stringify(emptyUnknown));

      // 6. Two different rights are two different answers.
      await reopen('ban-only');
      const banOnly = await controls();
      await page.evaluate(() => document.querySelector('#admin-log-toggle').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
      await sleep(300);
      const banOnlyAfter = await controls();
      check(`a viewer who may ban but not administer sees bans and not the log, and the log handler refuses (${lang})`,
        banOnly.bans.hidden === false && banOnly.log.hidden === true && banOnlyAfter.logReads === banOnly.logReads,
        JSON.stringify({ ...banOnly, logReadsAfter: banOnlyAfter.logReads }));
      await reopen('log-only');
      const logOnly = await controls();
      await page.evaluate(() => document.querySelector('#manage-bans').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
      await sleep(300);
      const logOnlyAfter = await controls();
      check(`a viewer who administers but may not ban sees the log and not bans, and the ban handler refuses (${lang})`,
        logOnly.bans.hidden === true && logOnly.log.hidden === false && logOnlyAfter.banOpen === false &&
        logOnlyAfter.bansReads === logOnly.bansReads,
        JSON.stringify({ ...logOnly, banOpenAfter: logOnlyAfter.banOpen, bansReadsAfter: logOnlyAfter.bansReads }));

      // 6b. Positive, with a real trusted click: entering the log reads it.
      await reopen('ok');
      const beforeLog = await controls();
      await page.click('#admin-log-toggle');
      await page.waitForFunction(() => !document.querySelector('#members-refresh').hasAttribute('aria-disabled'), { timeout: 5000 }).catch(() => {});
      await sleep(300);
      const afterLog = await controls();
      check(`a trusted click on the log toggle reads the log (${lang})`,
        afterLog.logReads === beforeLog.logReads + 1, JSON.stringify({ before: beforeLog.logReads, after: afterLog.logReads }));
      // The other counter needs a positive control too, or "no ban request"
      // cannot be told apart from an endpoint that was never wired.
      await page.evaluate(() => { for (const sel of ['#member-bans', '#admin-log-controls']) { const d = document.querySelector(sel); if (d && d.open) d.close(); } });
      await reopen('ok');
      const beforeBan = await controls();
      await page.click('#manage-bans');
      await page.waitForFunction(() => document.querySelector('#member-bans').open, { timeout: 5000 }).catch(() => {});
      await sleep(400);
      const afterBan = await controls();
      check(`a trusted click on Manage bans reads the ban list (${lang})`,
        afterBan.banOpen === true && afterBan.bansReads === beforeBan.bansReads + 1,
        JSON.stringify({ before: beforeBan.bansReads, after: afterBan.bansReads, open: afterBan.banOpen }));
      await page.evaluate(() => { const d = document.querySelector('#member-bans'); if (d.open) d.close(); });
      await reopen('ok');
      await page.click('#admin-log-toggle');
      await page.waitForFunction(() => !document.querySelector('#members-refresh').hasAttribute('aria-disabled'), { timeout: 5000 }).catch(() => {});
      await sleep(300);

      // And the way back stays usable, which is the thing a withdrawn right
      // must not take away.
      await page.click('#admin-log-toggle');
      await sleep(400);
      const back = await controls();
      check(`the way back to the roster stays usable (${lang})`,
        back.log.hidden === false && (await page.$eval('#admin-log-toggle', el => el.disabled)) === false, JSON.stringify(back));

      // 6c. The way back works in the states where the log is not usable:
      //     a filter transition in flight, and a log read that failed.
      await reopen('ok');
      await page.click('#admin-log-toggle');
      await page.waitForSelector('#members-list .admin-event', { timeout: 5000 }).catch(() => {});
      await page.select('#admin-log-filter', 'rights');
      await page.waitForFunction(() => !!window.__releaseLog, { timeout: 5000 }).catch(() => {});
      const heldLog = Boolean(await page.evaluate(() => !!window.__releaseLog));
      await page.click('#admin-log-toggle');
      await sleep(400);
      const backHeld = await page.evaluate(() => ({
        logHidden: document.querySelector('#admin-log-controls').hidden,
        toggleDisabled: document.querySelector('#admin-log-toggle').disabled,
        filterHidden: document.querySelector('#admin-log-filter').hidden,
      }));
      await page.evaluate(() => { if (window.__releaseLog) { window.__releaseLog(); window.__releaseLog = null; } });
      check(`the way back works while a filter transition is in flight (${lang})`,
        heldLog && backHeld.toggleDisabled === false && backHeld.filterHidden === true, JSON.stringify({ heldLog, ...backHeld }));

      await page.click('#admin-log-toggle');
      await sleep(300);
      await page.select('#admin-log-filter', 'calls');
      await page.waitForFunction(() => (document.querySelector('#members-status').textContent || '').trim().length > 0, { timeout: 5000 }).catch(() => {});
      const failedLog = await page.evaluate(() => ({ status: document.querySelector('#members-status').textContent.trim(), toggleDisabled: document.querySelector('#admin-log-toggle').disabled }));
      await page.click('#admin-log-toggle');
      await sleep(400);
      const backFailed = await page.evaluate(() => ({ logHidden: document.querySelector('#admin-log-controls').hidden, rows: document.querySelectorAll('#members-list .member-row').length }));
      check(`the way back works after a log read that failed (${lang})`,
        failedLog.toggleDisabled === false && backFailed.logHidden === false && backFailed.rows > 0,
        JSON.stringify({ ...failedLog, ...backFailed }));

      // 6d. A 403 is an unverified answer, not a verdict: the core's log route
      //     returns it for a real denial and for transport and owner failures
      //     alike, so the page withdraws the controls without claiming the
      //     right is gone. After the 403 settles nothing can ask again - not
      //     the filter, not the cursor, not a trusted Refresh - and the way
      //     back still works, with a fresh roster read re-verifying the right
      //     so the log can be entered and read again.
      await reopen('ok');
      await page.click('#admin-log-toggle');
      await page.waitForSelector('#members-list .admin-event', { timeout: 5000 }).catch(() => {});
      await page.select('#admin-log-filter', 'calls');
      let refusedText = '';
      let refusedShown = false;
      for (let i = 0; i < 40; i++) {
        refusedText = await page.evaluate(() => document.querySelector('#members-status').textContent.trim());
        if (refusedText === words.logRefused) { refusedShown = true; break; }
        await sleep(100);
      }
      const denied = await controls();
      check(`an unverified log answer drops the refused filter and marks Refresh unavailable (${lang})`,
        denied.filter === 'all' && denied.filterDisabled === true && denied.refreshDisabled === 'true',
        JSON.stringify({ filter: denied.filter, filterDisabled: denied.filterDisabled, refreshDisabled: denied.refreshDisabled }));
      await page.evaluate(() => {
        document.querySelector('#admin-log-filter').dispatchEvent(new Event('change', { bubbles: true }));
        document.querySelector('#admin-log-older').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      });
      await page.click('#members-refresh');
      await sleep(500);
      const deniedAfter = await controls();
      check(`an unverified log answer withdraws the controls, so nothing asks again (${lang})`,
        refusedShown && deniedAfter.logReads === denied.logReads,
        JSON.stringify({ refusedShown, refusedText, before: denied.logReads, after: deniedAfter.logReads }));

      await page.click('#admin-log-toggle');
      await page.waitForFunction(() => document.querySelectorAll('#members-list .member-row').length > 0, { timeout: 5000 }).catch(() => {});
      const backFresh = await controls();
      check(`the way back returns a fresh roster after an unverified answer (${lang})`,
        backFresh.log.hidden === false, JSON.stringify(backFresh));

      await page.click('#admin-log-toggle');
      await page.waitForFunction(() => document.querySelectorAll('#members-list .admin-event').length > 0, { timeout: 5000 }).catch(() => {});
      await sleep(300);
      const grantedAgain = await controls();
      const recovered = await page.evaluate(() => ({
        events: document.querySelectorAll('#members-list .admin-event').length,
        status: document.querySelector('#members-status').textContent.trim(),
      }));
      // A request that was merely admitted proves nothing about recovery: the
      // filter that was refused would be asked again and refused again. So this
      // asserts the page that came back - rows drawn, the ordinary status line
      // rather than the refusal sentence, the unfiltered route selected, and
      // the cursor and Refresh live again.
      check(`a fresh roster read re-verifies the right and the log opens on the unfiltered route (${lang})`,
        grantedAgain.logReads === backFresh.logReads + 1 && recovered.events > 0 &&
        recovered.status === '' && grantedAgain.filter === 'all' &&
        grantedAgain.olderHidden === false && grantedAgain.refreshDisabled === null,
        JSON.stringify({ before: backFresh.logReads, after: grantedAgain.logReads, ...recovered,
          filter: grantedAgain.filter, olderHidden: grantedAgain.olderHidden, refreshDisabled: grantedAgain.refreshDisabled }));

      // 7. The account retires while the read is out: the answer belongs to an
      //    account that is no longer signed in, so it hands out nothing. The
      //    held read is the panel's own opening read, which is the path a
      //    person takes when the account changes underneath them.
      state.mode = 'slow';
      state.held = null;
      await page.evaluate(() => {
        for (const sel of ['#member-bans', '#members', '#admin-edit']) { const d = document.querySelector(sel); if (d && d.open) d.close(); }
      });
      await sleep(200);
      await page.evaluate(() => openPeer('channel:3'));
      await sleep(400);
      await openMenu();
      await page.click('#chat-header-menu [data-chat-header-action="members"]');
      for (let i = 0; i < 30 && !state.held; i++) await sleep(100);
      const retiredHeld = Boolean(state.held);
      await page.evaluate(() => { accountView.changing = true; });
      if (state.held) state.held();
      await sleep(400);
      const retired = await controls();
      await page.evaluate(() => { accountView.changing = false; });
      check(`an answer that lands after the account retired offers nothing (${lang})`,
        retiredHeld && retired.bans.hidden === true && retired.log.hidden === true, JSON.stringify({ retiredHeld, ...retired }));
      state.mode = 'ok';
      await page.evaluate(() => { for (const sel of ['#member-bans', '#members']) { const d = document.querySelector(sel); if (d && d.open) d.close(); } });
      await sleep(150);

      check(`no page errors (${lang})`, errors.length === 0, errors.join(' | '));
      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ` [${r.detail}]` : ''}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
})();
