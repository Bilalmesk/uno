// The translator: the menu action, the translation painted in place, the way
// back, the language a chat remembers, and what happens when the core refuses.
//
// The provider list is part of the row: Telegram's own service is the free one
// and the only one wired, so the harness checks that the others are named and
// disabled rather than quietly missing.
//
//   node test/ui/translate.js
//
// Self-contained: it serves web/static itself and answers /api/translate.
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

const ORIGINAL = 'the release is tagged and the installer is on the page';
const MESSAGES = [
  {
    peer_key: 'user:1', msg_id: 601, sender_key: 'user:1', ts: NOW - 300,
    text: ORIGINAL, media_kind: '', media_json: '', entities: '', out: false,
    reply_to: 0, edit_ts: 0, reactions: '', noforwards: 'allowed',
  },
  {
    peer_key: 'user:1', msg_id: 602, sender_key: 'user:1', ts: NOW - 200,
    text: '', media_kind: 'photo', media_json: '', entities: '',
    out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
];

const TRANSLATIONS = { 601: { fr: 'la version est étiquetée', ar: 'تم وسم الإصدار' }, 602: { fr: 'photo' } };

function serve(state) {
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
          dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 601, read_outbox: 601, read_inbox: 601, folder: 0, order_ts: NOW },
          last: MESSAGES[0],
        }],
        chat_folders: { filters: [] },
      });
    }
    if (p === '/api/messages') {
      return json(res, { messages: MESSAGES, peers: { 'user:1': PEER }, read_outbox: 601, read_inbox: 601 });
    }
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'x' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/media-b64' && url.searchParams.get('id') === '601') {
      // A real decoded synthetic 2×2 thumbnail makes the pointer test
      // independent of the transient loading/fallback geometry.
      return json(res, { mime: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFElEQVR4nGP4z8DAAMIM////ZwAAHu8E/KPItPcAAAAASUVORK5CYII=' });
    }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      streams.push(res);
      return;
    }
    if (p === '/api/translate') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        let asked = {};
        try { asked = JSON.parse(body || '{}'); } catch (err) { asked = {}; }
        state.asked.push(asked);
        if (state.fail) {
          const answer = Buffer.from(JSON.stringify({ error: state.fail }));
          res.writeHead(state.status || 502, { 'Content-Type': 'application/json', 'Content-Length': answer.length });
          return res.end(answer);
        }
        const texts = {};
        for (const id of asked.ids || []) {
          const row = TRANSLATIONS[String(id)] || {};
          texts[String(id)] = row[asked.to_lang] || '';
        }
        if (state.hold) { state.held.push(text => json(res, { texts: { 601: text } })); return; }
        return json(res, { texts });
      });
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

async function openMenu(page, id) {
  const row = await page.$(`.msg[data-id="${id}"] .bubble`);
  const box = row ? await row.boundingBox() : null;
  if (!box) return false;
  await page.mouse.click(box.x + Math.min(24, box.width / 2), box.y + Math.min(16, box.height / 2), { button: 'right' });
  await sleep(250);
  return page.evaluate(() => !document.querySelector('#message-menu').hidden);
}

async function openCaptionMenu(page, id) {
  const body = `.msg[data-id="${id}"] .bubble .body`;
  await page.$eval(body, el => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
  const point = await page.$eval(body, el => {
    for (const rect of el.getClientRects()) {
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      if (hit !== el && !el.contains(hit)) continue;
      // Proof-only observer, fixture data: capture actual trusted dispatch, not
      // a hit test performed two seconds after failure. No product calls.
      const trace = [], row = el.closest('.msg'), list = document.getElementById('messages');
      const menu = document.getElementById('message-menu');
      const snapshot = (kind, target, extra={}) => ({
        kind, ms: Math.round(performance.now()), targetTag: target?.tagName || null,
        targetClass: typeof target?.className === 'string' ? target.className : null,
        sameBody: target === el || !!(target && el.contains(target)),
        sameRow: !!(target?.closest && target.closest('.msg') === row),
        originalRowConnected: row.isConnected, originalBodyConnected: el.isConnected,
        rowTop: Math.round(row.getBoundingClientRect().top),
        bodyTop: Math.round(el.getBoundingClientRect().top),
        scrollTop: Math.round(list.scrollTop), selectionCollapsed: window.getSelection()?.isCollapsed,
        menuHidden: menu.hidden, actionCount: menu.querySelectorAll('[data-message-menu-action]').length,
        ...extra,
      });
      trace.push(snapshot('sample', hit, {x:Math.round(x),y:Math.round(y)}));
      const listener = e => trace.push(snapshot(e.type, e.target, {
        trusted:e.isTrusted, x:e.clientX, y:e.clientY, button:e.button, defaultPrevented:e.defaultPrevented,
      }));
      const types=['pointerdown','mousedown','contextmenu','mouseup','pointerup'];
      for(const type of types) document.addEventListener(type,listener,true);
      const menuObserver = new MutationObserver(records=>{
        for(const record of records) if(trace.length<80) trace.push(snapshot('menu-mutation',record.target,{
          mutation:record.type,attribute:record.attributeName,oldHidden:record.attributeName==='hidden'?record.oldValue:null,
        }));
      });
      menuObserver.observe(menu,{attributes:true,attributeOldValue:true,attributeFilter:['hidden'],childList:true,subtree:true});
      const scrollListener = ()=>{if(trace.length<80)trace.push(snapshot('scroll',document.elementFromPoint(x,y)));};
      list.addEventListener('scroll',scrollListener,{passive:true});
      window.__dot33CaptionFinish = () => {
        for(const type of types) document.removeEventListener(type,listener,true);
        list.removeEventListener('scroll',scrollListener);
        menuObserver.disconnect();
        trace.push(snapshot('final',document.elementFromPoint(x,y)));
        return trace;
      };
      return {x,y};
    }
    return null;
  });
  if (!point) return false;
  await page.mouse.click(point.x, point.y, { button: 'right' });
  // The app builds the menu's actions and only then unhides it, so what it
  // promises is a visible menu with actions in it - not that both are true in
  // the same tick as the click. Reading the menu immediately was asserting the
  // timing of an implementation detail, and it failed about once in seventy
  // runs, in both languages, on a page that defers image loads by up to 120 ms.
  // The bound is on the promise, not on the assertion: if the menu never opens
  // this still fails, and the assertion that follows still has to find the
  // caption's own action.
  try {
    await page.waitForFunction(() => {
      const menu = document.querySelector('#message-menu');
      return !!menu && !menu.hidden && !!menu.querySelector('[data-message-menu-action]');
    }, { timeout: 2000 });
    return true;
  } catch (err) {
    // The click did not open a menu. Say what the pointer was over at the
    // moment it was sent, and what the caption's row looked like then, rather
    // than only that a menu failed to appear.
    const miss = await page.evaluate(({ x, y }) => {
      const hit = document.elementFromPoint(x, y);
      const row = document.querySelector('.msg[data-id="601"]');
      const body = row && row.querySelector('.bubble .body');
      const img = row && row.querySelector('.shot img[data-media]');
      return {
        hit: hit ? hit.tagName + '.' + (hit.className || '') : null,
        rowTop: row ? Math.round(row.getBoundingClientRect().top) : null,
        bodyTop: body ? Math.round(body.getBoundingClientRect().top) : null,
        imgVisible: !!(img && !img.hidden),
        selCollapsed: window.getSelection() ? window.getSelection().isCollapsed : null,
        selText: String(window.getSelection() ? window.getSelection().toString() : '').slice(0, 40),
        menuHidden: document.getElementById('message-menu')?.hidden ?? null,
        x: Math.round(x), y: Math.round(y),
      };
    }, { x: point.x, y: point.y });
    console.log('CAPTIONMISS ' + JSON.stringify(miss));
    return false;
  }
}

async function openRowMenuByKeyboard(page, id) {
  await page.$eval(`.msg[data-id="${id}"]`, row => { row.tabIndex = -1; row.focus({ preventScroll: true }); });
  await page.keyboard.down('Shift');
  await page.keyboard.press('F10');
  await page.keyboard.up('Shift');
  await sleep(250);
  return page.evaluate(() => !document.querySelector('#message-menu').hidden);
}

const menuActions = (page) => page.$$eval('#message-menu [data-message-menu-action]',
  (items) => items.map((item) => item.dataset.messageMenuAction));

// bubbleText is what the message actually shows: the translated words live in
// the same body element the original did, which is what "in place" means.
const bubbleText = (page, id) => page.$eval(`.msg[data-id="${id}"] .bubble .body`, (el) => el.textContent.trim());
const bar = (page, id) => page.evaluate((row) => {
  const found = document.querySelector(`.msg[data-id="${row}"] .translate-bar`);
  if (!found) return null;
  return {
    note: found.querySelector('.translate-note')?.textContent || '',
    back: found.querySelector('.translate-back')?.textContent || '',
    target: found.querySelector('.translate-target')?.value || '',
    providers: found.querySelector('.translate-providers')?.textContent || '',
  };
}, id);

async function exerciseScopeModule() {
  const checks = {}, calls = [], notices = [], fixtures = [];
  let account = 'a', peer = 'channel:1', generation = 1;
  const revision = (name, chat = peer) => ({
    peer_key: chat, msg_id: 17, edit_ts: 0, text: name,
    entities: '', media_kind: '', noforwards: 'allowed',
  });
  const makeRow = message => {
    const row = document.createElement('div');
    row.className = 'msg';
    row.dataset.id = String(message.msg_id);
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    const body = document.createElement('div');
    body.className = 'body';
    const original = document.createTextNode(message.text);
    body.append(original);
    bubble.append(body);
    row.append(bubble);
    document.body.append(row);
    fixtures.push(row);
    return { row, body, original };
  };
  const api = (path, options) => new Promise((resolve, reject) =>
    calls.push({ path, payload: JSON.parse(options.body), resolve, reject }));
  const profileKey = key => 'fixture-translation-' + account + ':' + key;
  const captureScope = (message, row) => {
    const expected = { account, peer, generation, edit: message.edit_ts };
    return () => account === expected.account && peer === expected.peer &&
      peer === message.peer_key && generation === expected.generation &&
      message.edit_ts === expected.edit && row.isConnected;
  };
  const deps = { t: value => value, toast: value => notices.push(value), profileKey, api, captureScope };
  const translator = window.createTranslate(deps);
  const respond = (call, text) => call.resolve({ texts: { 17: text } });
  const bars = row => row.querySelectorAll('.translate-bar').length;
  const choose = (row, value) => {
    const picker = row.querySelector('.translate-target');
    picker.value = value;
    picker.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  try {
    const a = revision('DUMMY-A');
    const one = makeRow(a);
    const first = translator.toggle(a, one.row);
    const originalRequest = calls.at(-1);
    checks.exactSource = originalRequest.payload.peer === a.peer_key &&
      originalRequest.payload.ids[0] === 17 &&
      originalRequest.payload.sources['17'].text === 'DUMMY-A' &&
      originalRequest.payload.sources['17'].edit_ts === 0;
    respond(originalRequest, 'FIRST');
    await first;
    choose(one.row, 'ar');
    const earlier = calls.at(-1);
    choose(one.row, 'en');
    const later = calls.at(-1);
    respond(later, 'LATEST');
    await tick();
    respond(earlier, 'STALE');
    await tick();
    checks.latestOnly = one.body.textContent === 'LATEST' && bars(one.row) === 1;
    await translator.toggle(a, one.row);
    checks.exactRestore = one.body.firstChild === one.original && bars(one.row) === 0;
    // Same-number rows in two chats, with the earlier row still connected.
    const pending = translator.toggle(a, one.row);
    const old = calls.at(-1);
    peer = 'channel:2';
    generation++;
    const b = revision('DUMMY-B');
    const two = makeRow(b);
    const second = translator.toggle(b, two.row);
    respond(calls.at(-1), 'B-TRANSLATION');
    await second;
    respond(old, 'A-TRANSLATION');
    await pending;
    checks.crossPeer = two.body.textContent === 'B-TRANSLATION' &&
      one.body.textContent === 'DUMMY-A' && bars(one.row) === 0;
    await translator.toggle(b, two.row);
    checks.crossPeerRestore = two.body.firstChild === two.original && bars(two.row) === 0;
    // A prior account's held error cannot notify or repaint the current one.
    const held = translator.toggle(b, two.row);
    const oldError = calls.at(-1);
    const noticeCount = notices.length;
    account = 'b';
    generation++;
    translator.retire();
    oldError.reject(new Error('DUMMY-OLD-FAILURE'));
    await held;
    checks.retiredError = notices.length === noticeCount && bars(two.row) === 0;
    const newer = translator.toggle(b, two.row);
    respond(calls.at(-1), 'NEW-ACCOUNT');
    await newer;
    // Renderer replacement, even in the same DOM body, wins over restore.
    two.body.replaceChildren(document.createTextNode('NEW-REVISION'));
    b.edit_ts++;
    b.text = 'NEW-REVISION';
    translator.retire(two.row);
    checks.newRevision = two.body.textContent === 'NEW-REVISION' && bars(two.row) === 0;
    const outstanding = translator.toggle(b, two.row);
    const stale = calls.at(-1);
    b.edit_ts++;
    b.text = 'AFTER';
    two.body.replaceChildren(document.createTextNode('AFTER'));
    respond(stale, 'STALE-EDIT');
    await outstanding;
    checks.heldEdit = two.body.textContent === 'AFTER' && bars(two.row) === 0;
    translator.retire();
    const before = calls.length;
    const denied = revision('DUMMY-SPOILER');
    denied.entities = '[{"type":"spoiler"}]';
    const three = makeRow(denied);
    await translator.toggle(denied, three.row);
    denied.entities = '';
    denied.noforwards = 'protected';
    await translator.toggle(denied, three.row);
    const noScope = window.createTranslate({ ...deps, captureScope: undefined });
    await noScope.toggle(b, two.row);
    checks.deniedBeforeRequest = calls.length === before && bars(three.row) === 0;
  } finally {
    translator.retire();
    for (const row of fixtures) row.remove();
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('fixture-translation-')) localStorage.removeItem(key);
    }
  }
  return checks;
}

async function open(browser, port, lang) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    // These expected HTTP refusals are asserted as visible notices below.
    // Do not suppress unrelated 409/503 errors or uncaught exceptions.
    const expectedRefusal = /\/api\/translate$/.test(m.location().url || '') &&
      /Failed to load resource.*(?:409|503)/.test(m.text());
    if (!expectedRefusal && !/avatar|404|502/.test(m.text())) errors.push(m.text());
  });
  await page.evaluateOnNewDocument((value) => {
    if (value) localStorage.setItem('uno-lang', value);
    // The window's own language decides the default target, so the harness sets
    // it rather than inheriting the browser's: French in the English window and
    // Arabic in the Arabic one.
    Object.defineProperty(Navigator.prototype, 'language', {
      configurable: true, get: () => (value === 'ar' ? 'ar-SA' : 'fr-FR'),
    });
  }, lang || '');
  await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForSelector('.msg[data-id="601"]', { timeout: 15000 });
  await sleep(500);
  return { page, errors };
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--window-size=1280,860'],
    defaultViewport: { width: 1280, height: 860 },
  });
  const state = { asked: [], fail: '', status: 0, hold: false, held: [] };
  const app = serve(state);
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  try {
    const { page, errors } = await open(browser, port);
    const scopeChecks = await page.evaluate(exerciseScopeModule);
    for (const [name, ok] of Object.entries(scopeChecks)) check('direct module / ' + name, ok);

    // 1. The action is offered on a message with words, and not on one without.
    await openMenu(page, 601);
    check('the menu offers a translation', (await menuActions(page)).includes('translate'), (await menuActions(page)).join(','));
    await page.keyboard.press('Escape');
    await sleep(150);
    await openMenu(page, 602);
    check('a message with no words is not offered a translation', !(await menuActions(page)).includes('translate'),
      (await menuActions(page)).join(','));
    await page.keyboard.press('Escape');
    await sleep(150);

    // 2. A chat that has never been translated uses the window's own language.
    const storedBefore = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes('uno-translate')));
    check('nothing is remembered for a chat nobody has translated', storedBefore.length === 0, storedBefore.join(','));

    // 3. The action replaces the words in place.
    await openMenu(page, 601);
    await page.click('#message-menu [data-message-menu-action="translate"]');
    await sleep(600);
    check('the translation replaces the message in place', (await bubbleText(page, 601)) === TRANSLATIONS[601].fr,
      await bubbleText(page, 601));
    check('the request names the chat, the message and the language',
      state.asked.length === 1 && state.asked[0].peer === 'user:1' &&
        Array.isArray(state.asked[0].ids) && state.asked[0].ids[0] === 601 && state.asked[0].to_lang === 'fr' &&
        state.asked[0].sources?.['601']?.text === ORIGINAL && state.asked[0].sources?.['601']?.edit_ts === 0,
      JSON.stringify(state.asked[0] || {}));

    // 4. The bar says where it came from and offers the way back, and names the
    // providers that are not wired instead of hiding them.
    const shown = await bar(page, 601);
    check('the bar says what language it translated into', shown && shown.note === 'Translated into French', shown && shown.note);
    check('the bar offers the original', shown && shown.back === 'Show original', shown && shown.back);
    check('the bar names the providers that need a key',
      shown && /Google/.test(shown.providers) && /Yandex/.test(shown.providers) && /Microsoft/.test(shown.providers),
      shown && shown.providers);
    // A picture of the bar in the bubble for a person to look at; the CI job
    // uploads these, and a run by hand can point SHOT_DIR somewhere.
    if (process.env.SHOT_DIR) {
      await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'translate-in-place.png') });
    }
    check('an untouched chat translates into the window\'s own language', shown && shown.target === 'fr', shown && shown.target);

    // 5. Pressing the action again restores the original exactly.
    await openMenu(page, 601);
    await page.click('#message-menu [data-message-menu-action="translate"]');
    await sleep(400);
    check('pressing it again restores the original words', (await bubbleText(page, 601)) === ORIGINAL, await bubbleText(page, 601));
    check('the bar goes with it', (await bar(page, 601)) === null);

    // 6. Choosing a language translates again and the chat remembers it.
    await openMenu(page, 601);
    await page.click('#message-menu [data-message-menu-action="translate"]');
    await sleep(500);
    await page.select('.msg[data-id="601"] .translate-target', 'ar');
    await sleep(600);
    check('choosing a language translates into it', (await bubbleText(page, 601)) === TRANSLATIONS[601].ar, await bubbleText(page, 601));
    const remembered = await page.evaluate(() => Object.entries(localStorage)
      .filter(([key]) => key.includes('uno-translate')).map(([key, value]) => `${key}=${value}`));
    check('the chat remembers the language', remembered.length === 1 && /user:1=ar$/.test(remembered[0]), remembered.join(','));

    // 7. A refusal from the core is its own sentence and leaves the words alone.
    await page.focus('.msg[data-id="601"] .translate-back');
    await page.keyboard.press('Enter');
    await sleep(300);
    check('English Show original returns keyboard focus to the row',
      (await bubbleText(page, 601)) === ORIGINAL && (await bar(page, 601)) === null &&
      await page.evaluate(() => document.activeElement.closest('.msg')?.dataset.id === '601'));
    state.fail = 'Telegram will not translate for this account right now.';
    state.status = 502;
    await openMenu(page, 601);
    await page.click('#message-menu [data-message-menu-action="translate"]');
    await sleep(600);
    check('a refusal leaves the message as it was', (await bubbleText(page, 601)) === ORIGINAL, await bubbleText(page, 601));
    const toastText = await page.evaluate(() => document.querySelector('.toast, #toast')?.textContent || '');
    check('a refusal is said in the core\'s own words', /will not translate for this account/.test(toastText), toastText);
    state.fail = '';
    state.status = 0;

    // A real held HTTP response through the page adapter must not repaint an
    // edited, protected or retired row. Give each response distinguishable text.
    async function holdTranslation() {
      state.hold = true;
      const before = state.held.length;
      await openMenu(page, 601);
      await page.click('#message-menu [data-message-menu-action="translate"]');
      for (let i = 0; i < 50 && state.held.length === before; i++) await sleep(30);
      if (state.held.length !== before + 1) throw new Error('held page request was not dispatched');
      state.hold = false;
      return state.held.pop();
    }
    const edited = await holdTranslation();
    await page.evaluate(() => {
      const m = state.messages.find(m => m.msg_id === 601);
      appendMessage({ ...m, text: 'DUMMY-EDITED-ROW', edit_ts: m.edit_ts + 1 }, true);
    });
    edited('DUMMY-STALE-EDIT');
    await sleep(300);
    check('actual page retires a held edit', (await bubbleText(page, 601)) === 'DUMMY-EDITED-ROW' &&
      (await bar(page, 601)) === null, await bubbleText(page, 601));

    const protectedReply = await holdTranslation();
    await page.evaluate(() => {
      const m = state.messages.find(m => m.msg_id === 601);
      appendMessage({ ...m, noforwards: 'protected' }, true);
    });
    protectedReply('DUMMY-STALE-POLICY');
    await sleep(300);
    check('actual page retires a held protection change', (await bubbleText(page, 601)) === 'DUMMY-EDITED-ROW' &&
      (await bar(page, 601)) === null);
    await openMenu(page, 601);
    check('protected rows do not offer translation', !(await menuActions(page)).includes('translate'));
    await page.keyboard.press('Escape');

    await page.evaluate(() => openPeer('user:1', 0, null, { latest: true }));
    await page.waitForSelector('.msg[data-id="601"]');
    const accountReply = await holdTranslation();
    await page.evaluate(() => setAccountSwitchBusy(true));
    await page.evaluate(() => setAccountSwitchBusy(false));
    accountReply('DUMMY-STALE-ACCOUNT');
    await sleep(300);
    check('actual page retires a held account switch even if cancelled', (await bubbleText(page, 601)) === ORIGINAL &&
      (await bar(page, 601)) === null);

    const reopened = await holdTranslation();
    await page.evaluate(() => openPeer('user:1', 0, null, { latest: true }));
    await page.waitForSelector('.msg[data-id="601"]');
    reopened('DUMMY-STALE-LOAD');
    await sleep(300);
    check('actual page retires a held previous load with the same message ID', (await bubbleText(page, 601)) === ORIGINAL &&
      (await bar(page, 601)) === null);

    // Preserve visible formatting and real attachment caption markup. The
    // translated view is plain text; Show original must restore the same DOM
    // nodes, not recreate an approximation or remove the attachment.
    async function exerciseVisibleTranslation(targetPage, locale) {
      const styles = '[{"t":"bold","o":0,"l":3},{"t":"italic","o":4,"l":7}]';
      const cases = [
        {kind:'', info:'', entities:styles, label:'formatted ordinary text', selector:null},
        {kind:'file', info:'{"kind":"file","doc_id":9007199254740993,"name":"DUMMY.pdf","size":1024}',
          entities:styles, label:'formatted document caption', selector:'[data-document]'},
        {kind:'photo', info:'{"kind":"photo","photo_id":9007199254740993,"w":640,"h":480,"size":1024}',
          entities:'', label:'ordinary photo caption', selector:'.shot'},
      ];
      for (const candidate of cases) {
        await targetPage.evaluate(({kind,info,entities}) => {
          const m = state.messages.find(m => m.msg_id === 601);
          appendMessage({...m, text:'the release is tagged and the installer is on the page',
            edit_ts:m.edit_ts+1, media_kind:kind, media_json:info, entities, noforwards:'allowed'}, true);
        }, candidate);
        const initial = await targetPage.evaluate(selector => {
          const row = document.querySelector('.msg[data-id="601"]');
          const body = row.querySelector('.bubble .body');
          window.savedTranslationFixture = {body, original:Array.from(body.childNodes),
            html:body.innerHTML, attachment:selector ? row.querySelector(selector) : null};
          return {html:body.innerHTML, attachment:!!window.savedTranslationFixture.attachment};
        }, candidate.selector);
        if (candidate.kind === 'photo') {
          await targetPage.waitForFunction(() => {
            const img = document.querySelector('.msg[data-id="601"] .shot img[data-media]');
            return img && !img.hidden && img.naturalWidth === 2 && img.naturalHeight === 2;
          });
          // Right-click the actual rendered photo: the image has its own
          // action and the message menu deliberately excludes that target.
          const img = '.msg[data-id="601"] .shot img[data-media]';
          await targetPage.$eval(img, el => el.scrollIntoView({ block: 'center' }));
          const beforePhoto = state.asked.length;
          await targetPage.click(img, { button: 'right' });
          await sleep(100);
          check(locale + ' decoded image does not open message caption menu',
            await targetPage.$eval('#message-menu', el => el.hidden) && state.asked.length === beforePhoto);
          await targetPage.keyboard.press('Escape');
          const caption = await openCaptionMenu(targetPage, 601);
          const actualActions = caption ? await menuActions(targetPage) : [];
          check(locale + ' actual caption pointer opens Translate', caption && actualActions.includes('translate'));
          const trace = await targetPage.evaluate(() => window.__dot33CaptionFinish?.());
          console.log('CAPTIONACTION ' + JSON.stringify({locale, caption, actualActions, trace}));

          await targetPage.keyboard.press('Escape');
          check(locale + ' actual row keyboard opens photo caption menu', await openRowMenuByKeyboard(targetPage, 601));
        } else {
          await openMenu(targetPage, 601);
        }
        check(locale + ' offers ' + candidate.label, (await menuActions(targetPage)).includes('translate'));
        const before = state.asked.length;
        await targetPage.click('#message-menu [data-message-menu-action="translate"]');
        await sleep(450);
        const asked = state.asked.at(-1)?.sources?.['601'];
        const shown = await bar(targetPage, 601);
        check(locale + ' exact request / ' + candidate.label,
          state.asked.length === before + 1 && asked?.text === ORIGINAL &&
          asked.entities === candidate.entities && asked.media_kind === candidate.kind &&
          Object.keys(asked).sort().join(',') === 'edit_ts,entities,media_kind,text' &&
          !!shown && (candidate.entities === '' || (locale === 'ar' ?
            shown.note.startsWith('ترجمة نصية إلى') : shown.note.startsWith('Plain translation into'))));
        await targetPage.focus('.msg[data-id="601"] .translate-back');
        await targetPage.keyboard.press('Enter');
        await sleep(150);
        const restored = await targetPage.evaluate(selector => {
          const row = document.querySelector('.msg[data-id="601"]');
          const saved = window.savedTranslationFixture;
          return saved.body.innerHTML === saved.html && saved.original.every((node,i) => saved.body.childNodes[i] === node) &&
            saved.body.childNodes.length === saved.original.length &&
            (!selector || (saved.attachment && row.querySelector(selector) === saved.attachment)) &&
            document.activeElement.closest('.msg') === row;
        }, candidate.selector);
        check(locale + ' restores exact original / ' + candidate.label, restored &&
          (!candidate.selector || initial.attachment) && (await bar(targetPage, 601)) === null &&
          (candidate.entities === '' || /<b>the<\/b>/.test(initial.html)));
      }
      const denied = [
        '[{"t":"spoiler","o":0,"l":3}]',
        '[{"t":"quote","o":0,"l":3,"collapsed":true}]',
        '[{"t":"unknown","o":0,"l":3}]',
        '[{"t":"bold","o":0,"l":1000}]',
      ];
      for (const entities of denied) {
        await targetPage.evaluate(entities => {
          const m = state.messages.find(m => m.msg_id === 601);
          appendMessage({...m, media_kind:'', media_json:'', entities, edit_ts:m.edit_ts+1}, true);
        }, entities);
        await openMenu(targetPage, 601);
        check(locale + ' withholds ambiguous or concealed span ' + entities,
          !(await menuActions(targetPage)).includes('translate'));
        await targetPage.keyboard.press('Escape');
      }
      await targetPage.evaluate(() => openPeer('user:1', 0, null, {latest:true}));
    }
    await exerciseVisibleTranslation(page, 'en');

    // 8. The Arabic window translates and says so in Arabic.
    const ar = await open(browser, port, 'ar');
    await openMenu(ar.page, 601);
    check('the Arabic window offers a translation', (await menuActions(ar.page)).includes('translate'));
    await ar.page.click('#message-menu [data-message-menu-action="translate"]');
    await sleep(700);
    const arBar = await bar(ar.page, 601);
    check('the Arabic bar is Arabic', arBar && arBar.note.startsWith('مترجمة إلى') && arBar.back === 'إظهار الأصل',
      arBar ? `${arBar.note} / ${arBar.back}` : 'no bar');
    await ar.page.focus('.msg[data-id="601"] .translate-back');
    await ar.page.keyboard.press('Enter');
    await sleep(250);
    check('Arabic Show original returns keyboard focus to the row',
      (await bubbleText(ar.page, 601)) === ORIGINAL && (await bar(ar.page, 601)) === null &&
      await ar.page.evaluate(() => document.activeElement.closest('.msg')?.dataset.id === '601'));
    const arabicFailures = [
      ['Telegram will not translate for this account right now.', 502, 'الترجمة غير متاحة لهذا الحساب على تيليغرام حاليًا.'],
      ['Could not confirm the original message for translation.', 409, 'تعذّر التحقق من الرسالة الأصلية لترجمتها.'],
      ['not connected to Telegram yet, try again in a moment', 503, 'لم يتم الاتصال بتيليغرام بعد. حاول مرة أخرى بعد قليل.'],
      ['Telegram did not translate every message. Try again.', 502, 'لم يترجم تيليغرام جميع الرسائل. حاول مرة أخرى.'],
      ['DUMMY-UNRECOGNIZED-TRANSPORT-DETAIL', 502, 'تعذّرت ترجمة هذه الرسالة.'],
    ];
    for (const [failure, status, expected] of arabicFailures) {
      state.fail = failure;
      state.status = status;
      const before = state.asked.length;
      await openMenu(ar.page, 601);
      await ar.page.click('#message-menu [data-message-menu-action="translate"]');
      await sleep(550);
      const notice = await ar.page.evaluate(() => Array.from(document.querySelectorAll('#toasts .toast')).at(-1)?.textContent || '');
      check('Arabic refusal: ' + status + ' / ' + expected,
        state.asked.length === before + 1 && notice === expected &&
        (await bubbleText(ar.page, 601)) === ORIGINAL && (await bar(ar.page, 601)) === null, notice);
    }
    state.fail = '';
    state.status = 0;
    await exerciseVisibleTranslation(ar.page, 'ar');
    check('no uncaught page errors', errors.length === 0 && ar.errors.length === 0,
      [...errors, ...ar.errors].slice(0, 2).join(' | '));
    await ar.page.close();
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
