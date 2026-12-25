// Telegram Stories: the active-story shelf and viewer, with the per-story
// Ghost Mode choice. Self-contained: it serves web/static and a synthetic
// core. A story is not marked seen by hover, preload, opening the prompt or a
// failed media render. The prompt precedes every open: View normally posts a
// view, View as ghost posts the same request with ghost=true and the core is
// asserted to receive no view increment/read receipt in the ghost fixture (the
// core's Go test owns the Telegram-side suppression; here the page must not
// fall back to a normal view). A held frame whose viewer closed, moved on or
// changed account is neither displayed nor counted as a view. Focus returns
// only to a still-current launcher. English and compact Arabic.
//
//   node test/ui/stories.js
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const peerSara = { key: 'user:17', kind: 'user', id: 17, access_hash: 5, title: 'Sara Amrani', username: 'sara', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: NOW };
const peerNews = { key: 'channel:9', kind: 'channel', id: 9, access_hash: 99, title: 'Oujda News', username: 'oujdanews', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: true, updated_at: NOW };
const peerQuiet = { key: 'channel:10', kind: 'channel', id: 10, access_hash: 110, title: 'Quiet Channel', username: '', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: NOW };

function storyPeers(mode) {
  if (mode === 'empty') return [];
  const sara = {
    peer: { key: 'user:17', kind: 'user', title: 'Sara Amrani', username: 'sara' },
    max_read_id: 0, has_unread: true,
    stories: [
      { id: 3, date: NOW - 300, expire_at: NOW + 7200, caption: 'First photo caption', media_kind: 'photo', width: 320, height: 200, has_thumb: true, read: false, views: 4 },
      { id: 4, date: NOW - 200, expire_at: NOW + 7200, caption: 'Second video story', media_kind: 'video', width: 320, height: 200, duration: 2, read: false, views: 2 },
    ],
  };
  if (mode === 'one') {
    sara.stories = [sara.stories[0]];
  }
  const news = {
    peer: { key: 'channel:9', kind: 'channel', title: 'Oujda News', username: 'oujdanews', verified: true },
    max_read_id: 4, has_unread: true,
    stories: [
      { id: 5, date: NOW - 100, expire_at: NOW + 7200, caption: 'Channel story', media_kind: 'photo', width: 320, height: 200, has_thumb: true, read: false, views: 12 },
    ],
  };
  return [news, sara];
}

function serve() {
  const state = {
    mode: 'full',
    account: 1,
    self: { id: 5012345678, first_name: 'Bilal', last_name: '', username: 'Bilalmesk', phone: '', photo_id: 0 },
    views: [],
    hideRead: false,
    mediaRequests: [],
    mediaFail: {},
    holdMedia: {},
    held: [],
    streams: [],
    dialogs: [
      { peer: peerSara, dialog: { peer_key: 'user:17', pinned: false, unread: 0, top_message: 61, folder: 0, order_ts: NOW - 60 }, last: { peer_key: 'user:17', msg_id: 61, sender_key: 'user:17', ts: NOW - 60, text: 'hello', media_kind: '', media_json: '', out: false, reply_to: 0, edit_ts: 0 } },
      { peer: peerNews, dialog: { peer_key: 'channel:9', pinned: false, unread: 0, top_message: 71, folder: 0, order_ts: NOW - 120 }, last: { peer_key: 'channel:9', msg_id: 71, sender_key: 'channel:9', ts: NOW - 120, text: 'news', media_kind: '', media_json: '', out: false, reply_to: 0, edit_ts: 0 } },
    ],
  };
  const publish = (name, payload) => {
    for (const res of state.streams.slice()) {
      try { res.write(`event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`); } catch (e) { /* closed */ }
    }
  };
  const json = (res, code, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) });
    res.end(body);
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (p === '/api/state') {
      return json(res, 200, { state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop', self: state.self });
    }
    if (p === '/api/accounts/bootstrap') {
      return json(res, 404, { error: 'not found' });
    }
    if (p === '/api/dialogs') {
      return json(res, 200, { dialogs: state.dialogs, chat_folders: { filters: [] } });
    }
    if (p === '/api/messages') {
      return json(res, 200, { messages: [], peers: { [peerSara.key]: peerSara, [peerNews.key]: peerNews }, read_outbox: 61, read_inbox: 61 });
    }
    if (p === '/api/ghost') {
      return json(res, 200, { hide_online: false, hide_read: state.hideRead === true, hide_typing: false });
    }
    if (p === '/api/stories') {
      return json(res, 200, { peers: storyPeers(state.mode) });
    }
    if (p === '/api/stories/view' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}');
        state.views.push(parsed);
        if (parsed.ghost) return json(res, 200, { peer: parsed.peer, story_id: parsed.id, ghost: true, viewed: false, read_max_id: 0 });
        const max = parsed.peer === 'user:17' ? parsed.id : 5;
        return json(res, 200, { peer: parsed.peer, story_id: parsed.id, ghost: false, viewed: true, read_max_id: max });
      });
      return;
    }
    if (p === '/api/story/media') {
      const peer = url.searchParams.get('peer'), id = Number(url.searchParams.get('id'));
      state.mediaRequests.push({ peer, id });
      const key = `${peer}:${id}`;
      if (state.holdMedia[key]) {
        delete state.holdMedia[key];
        state.held.push({ res, key, reply });
        return;
      }
      return reply();
      function reply() {
        if ((state.mediaFail[key] || 0) > 0) {
          state.mediaFail[key]--;
          return json(res, 502, { error: 'Telegram is busy' });
        }
        if (peer === 'user:17' && id === 4) {
          const clip = fs.readFileSync(path.join(__dirname, 'clip.mp4'));
          return json(res, 200, { mime: 'video/mp4', size: clip.length, data: clip.toString('base64') });
        }
        return json(res, 200, { mime: 'image/png', size: PNG.length, data: PNG.toString('base64') });
      }
    }
    if (p === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write(': open\n\n');
      state.streams.push(res);
      req.on('close', () => { const i = state.streams.indexOf(res); if (i >= 0) state.streams.splice(i, 1); });
      return;
    }
    if (p === '/test/config' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const cfg = JSON.parse(body || '{}');
        if (cfg.mode) state.mode = cfg.mode;
        if (typeof cfg.hideRead === 'boolean') state.hideRead = cfg.hideRead;
        if (cfg.account) {
          state.account = cfg.account;
          state.self = { ...state.self, id: cfg.account === 2 ? 6012345678 : 5012345678, first_name: cfg.account === 2 ? 'Second' : 'Bilal' };
          publish('state', { state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop', self: state.self });
        }
        if (cfg.publishStories) publish('stories', {});
        if (cfg.hold) state.holdMedia[cfg.hold] = () => {};
        if (cfg.fail) state.mediaFail[cfg.fail] = cfg.failCount || 1;
        json(res, 200, { ok: true });
      });
      return;
    }
    if (p === '/test/release') {
      const next = state.held.shift();
      if (next) next.reply();
      json(res, 200, { released: next ? next.key : null });
      return;
    }
    if (p === '/test/stats') {
      return json(res, 200, { views: state.views, mediaRequests: state.mediaRequests, held: state.held.length });
    }
    if (p === '/api/about') return json(res, 200, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'x' });
    if (p === '/api/media-b64' || p === '/api/avatar-b64') return json(res, 200, { error: 'none' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.html') ? 'text/html' : file.endsWith('.png') ? 'image/png' : 'application/octet-stream';
    res.writeHead(200, { 'content-type': type });
    fs.createReadStream(file).pipe(res);
  });
  // Held requests need their connection kept open; expose a release hook.
  state.releaseOne = () => {
    const next = state.held.shift();
    if (!next) return false;
    return next;
  };
  return { server, state, publish };
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-prefers-reduced-motion', '--autoplay-policy=no-user-gesture-required'],
  });
  const fx = serve();
  await new Promise((r) => fx.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${fx.server.address().port}`;
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
  try {
    for (const [width, lang] of [[1200, 'en'], [360, 'ar']]) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      await page.setViewport({ width, height: 780 });
      await page.evaluateOnNewDocument((l) => {
        localStorage.setItem('uno-lang', l);
        if (window.__copiedInit) return;
      }, lang);
      // Fresh fixture state for the second language run.
      fx.state.mode = 'full'; fx.state.account = 1; fx.state.views.length = 0; fx.state.mediaRequests.length = 0;
      fx.state.self = { id: 5012345678, first_name: 'Bilal', last_name: '', username: 'Bilalmesk', phone: '', photo_id: 0 };
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));
      const url = base + (width <= 500 ? '/' : '/#peer=user:17');
      const goto = async () => {
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#chatlist .row[data-peer="user:17"]');
        await page.waitForSelector('#story-shelf:not([hidden]) [data-story-peer="user:17"]');
        await sleep(250);
      };
      await goto();
      const ar = lang === 'ar';
      const T = {
        title: ar ? 'العرض كشبح؟' : 'View as a ghost?',
        normal: ar ? 'عرض عادي' : 'View normally',
        ghost: ar ? 'العرض كشبح' : 'View as ghost',
        cancel: ar ? 'إلغاء' : 'Cancel',
        scope: ar ? 'ينطبق اختيارك على كل قصص هذا الناشر في هذا العارض حتى تغلقه.' : 'Your choice applies to all stories from this author in this viewer until you close it.',
        ghostNote: ar ? 'في وضع الشبح، لن يرسل أونو إشعار مشاهدة ولن يحتسب مشاهدة لأي قصة في هذا العارض' : 'In ghost mode, Uno will not send a view receipt or count a view for any story in this viewer',
        ghostStatus: ar ? 'لم يرسل أونو إشعار مشاهدة.' : 'Uno did not send a view receipt.',
        ghostRisk: ar ? 'هذا يخالف شروط واجهة تيليجرام' : "This goes against Telegram's API terms",
        pause: ar ? 'إيقاف مؤقت' : 'Pause', resume: ar ? 'استئناف' : 'Resume',
        unmute: ar ? 'إلغاء كتم الصوت' : 'Unmute', mute: ar ? 'كتم الصوت' : 'Mute',
        loading: ar ? 'جارٍ تحميل القصة…' : 'Loading story…',
        failed: ar ? 'تعذّر عرض هذه القصة.' : 'Could not show this story.',
      };
      const visible = (sel) => page.$eval(sel, (el) => !el.hidden && el.getClientRects().length > 0).catch(() => false);
      const text = (sel) => page.$eval(sel, (el) => el.textContent.trim()).catch(() => '');
      const views = () => page.evaluate(() => fetch('/test/stats').then((r) => r.json()).then((s) => s.views));
      const stats = () => page.evaluate(() => fetch('/test/stats').then((r) => r.json()));
      const config = (cfg) => page.evaluate((c) => fetch('/test/config', { method: 'POST', body: JSON.stringify(c) }).then((r) => r.json()), cfg);

      // 1. Shelf is compact, shows unread rings, and nothing is requested or
      //    marked seen merely by rendering or hovering.
      const chips = await page.$$eval('#story-shelf [data-story-peer]', (els) => els.map((el) => ({
        key: el.dataset.storyPeer, unread: el.classList.contains('unread'), label: el.getAttribute('aria-label'), title: el.getAttribute('title'),
      })));
      check('active stories appear in a compact shelf above the chat list, unread first',
        chips.length === 2 && chips[0].key === 'channel:9' && chips[0].unread && chips[1].key === 'user:17' && chips[1].unread, JSON.stringify(chips));
      check('the shelf is named and separate from chat folders', await text('#story-shelf').then(() => page.$eval('#story-shelf', (el) => el.getAttribute('aria-label') === (document.documentElement.lang === 'ar' ? 'القصص' : 'Stories'))));
      const shelfTop = await page.$eval('#story-shelf', (el) => el.getBoundingClientRect().top);
      const listTop = await page.$eval('#chatlist', (el) => el.getBoundingClientRect().top);
      check('the shelf sits above the chat list', shelfTop < listTop);
      await page.hover('#story-shelf [data-story-peer="user:17"]');
      await sleep(200);
      let s = await stats();
      check('rendering and hovering the shelf request no media and mark nothing seen', s.mediaRequests.length === 0 && s.views.length === 0, JSON.stringify(s));

      // 2. Clicking a story opens the Ghost choice first, centered over a dimmed
      //    backdrop; Cancel and Escape open nothing and post no view.
      await page.click('#story-shelf [data-story-peer="user:17"]');
      await page.waitForSelector('#story-ghost-confirm[open]');
      await sleep(180); // let the dialog's rise animation settle before reading its box
      const promptPos = await page.$eval('#story-ghost-confirm', (el) => {
        const r = el.getBoundingClientRect();
        return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, vw: innerWidth, vh: innerHeight, open: el.open };
      });
      check('the Ghost choice is centered over the app', promptPos.open && Math.abs(promptPos.cx - promptPos.vw / 2) < 2 && Math.abs(promptPos.cy - promptPos.vh / 2) < 2, JSON.stringify(promptPos));
      check('the prompt title and explanation are shown', (await text('#story-ghost-title')) === T.title && (await text('#story-ghost-note')).startsWith(T.ghostNote), `${await text('#story-ghost-title')} | ${await text('#story-ghost-note')}`);
      check('the prompt says the choice applies to every story of this author in the viewer', (await text('#story-ghost-scope')) === T.scope, await text('#story-ghost-scope'));
      // The risk the Privacy extras state has to be here too, or the ghost
      // choice contradicts a promise the product already makes.
      check('the prompt carries the same risk the Privacy extras state', (await text('#story-ghost-risk')).startsWith(T.ghostRisk), await text('#story-ghost-risk'));
      check('the ordinary view is the primary choice until it is decided otherwise',
        (await page.$eval('#story-ghost-normal', (el) => el.classList.contains('primary'))) &&
        !(await page.$eval('#story-ghost-yes', (el) => el.classList.contains('primary'))), 'primary classes');
      check('the prompt names the story author and offers the three choices', (await text('#story-ghost-who')) === 'Sara Amrani' &&
        (await text('#story-ghost-normal')) === T.normal && (await text('#story-ghost-yes')) === T.ghost && (await text('#story-ghost-cancel')) === T.cancel);
      check('nothing opens or is marked seen while the prompt is up', !(await visible('#story-viewer')) && (await stats()).views.length === 0);
      // With hide read receipts on, both buttons send no receipt, so the only
      // difference left is the view count. The prompt has to say that, or the
      // two choices read as if they differed in something they do not.
      check('with hide read off, the prompt does not claim a difference it does not have', await page.$eval('#story-ghost-hideread', (el) => el.hidden));
      await page.click('#story-ghost-cancel');
      // hide read on in the core, and Settings never opened in this page: the
      // state the form control could not report. The note has to be there
      // anyway, because the core is already suppressing the receipt.
      await config({ hideRead: true });
      await page.click('#story-shelf [data-story-peer="user:17"]');
      await page.waitForSelector('#story-ghost-confirm[open]');
      await sleep(250); // the prompt asks the core as it opens
      check('with hide read on and Settings never opened, the note is present', !(await page.$eval('#story-ghost-hideread', (el) => el.hidden)));
      check('and the Settings checkbox was never the source', !(await page.evaluate(() => document.querySelector('#ghost-read').checked)));
      await config({ hideRead: false });
      await page.click('#story-ghost-cancel');
      await page.waitForFunction(() => !document.querySelector('#story-ghost-confirm').open);
      check('Cancel closes the prompt without opening a story or sending a receipt',
        !(await visible('#story-viewer')) && (await stats()).views.length === 0);
      check('Cancel returns focus to the launcher', await page.evaluate(() => document.activeElement?.dataset?.storyPeer === 'user:17'));
      await page.keyboard.press('Enter');
      await page.waitForSelector('#story-ghost-confirm[open]');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#story-ghost-confirm').open);
      check('Escape closes the prompt without opening a story, sending a receipt or losing focus',
        !(await visible('#story-viewer')) && (await stats()).views.length === 0 && await page.evaluate(() => document.activeElement?.dataset?.storyPeer === 'user:17'));

      // 3. View as ghost: the viewer opens only after the choice; the page
      //    posts ghost=true and never a normal view. Photo shows, caption shows,
      //    pause/resume works, next moves to the video and Escape returns focus.
      await page.click('#story-shelf [data-story-peer="user:17"]');
      await page.waitForSelector('#story-ghost-confirm[open]');
      await page.click('#story-ghost-yes');
      await page.waitForSelector('#story-viewer[open]');
      await page.waitForSelector('#story-viewer-img:not([hidden])');
      await page.waitForFunction((msg) => document.querySelector('#story-viewer-mode').textContent === msg, {}, T.ghostStatus);
      check('photo story renders with its caption and progress segments', await visible('#story-viewer-img') && (await text('#story-viewer-caption-text')) === 'First photo caption' && (await page.$$eval('#story-viewer-progress .story-seg', (e) => e.length)) === 2, JSON.stringify({ visible: await visible('#story-viewer-img'), caption: await text('#story-viewer-caption-text'), segs: await page.$$eval('#story-viewer-progress .story-seg', (e) => e.length) }));
      check('the first story of a peer hides the previous button and shows next', !(await visible('#story-viewer-prev')) && (await visible('#story-viewer-next')));
      const v = await views();
      check('View as ghost posts exactly one ghost view and no normal view', v.length === 1 && v[0].peer === 'user:17' && v[0].id === 3 && v[0].ghost === true, JSON.stringify(v));
      check('the ghost viewer says no view receipt was sent', (await text('#story-viewer-mode')) === T.ghostStatus);
      const beforePause = await page.$eval('#story-viewer-progress .story-seg.active i', (el) => el.style.transform);
      await sleep(350);
      await page.click('#story-viewer-pause');
      const pausedText = await text('#story-viewer-pause');
      const pausedPressed = await page.$eval('#story-viewer-pause', (el) => el.getAttribute('aria-pressed'));
      const pausedAt = await page.$eval('#story-viewer-progress .story-seg.active i', (el) => el.style.transform);
      await sleep(300);
      const stillPaused = await page.$eval('#story-viewer-progress .story-seg.active i', (el) => el.style.transform);
      check('Pause stops progress and changes its label to Resume and pressed state', pausedText === T.resume && pausedPressed === 'true' && pausedAt === stillPaused, `${beforePause} -> ${pausedAt} -> ${stillPaused} ${pausedText}`);
      await page.click('#story-viewer-pause');
      check('Resume restores the Pause label and clears the pressed state', (await text('#story-viewer-pause')) === T.pause && (await page.$eval('#story-viewer-pause', (el) => el.getAttribute('aria-pressed'))) === 'false');

      // Next: video first frame, controls, sound toggle, caption change.
      await page.click('#story-viewer-next');
      await page.waitForSelector('#story-viewer-video:not([hidden])');
      await page.waitForFunction(() => document.querySelector('#story-viewer-video').readyState >= 2);
      check('the next story is a playing video with its own caption', await visible('#story-viewer-video') &&
        (await text('#story-viewer-caption-text')) === 'Second video story' && (await page.$eval('#story-viewer-video', (el) => el.muted)));
      check("the video's Mute toggle is visible and switches to unmuted", (await visible('#story-viewer-sound')) && (await text('#story-viewer-sound')) === T.unmute &&
        (await page.click('#story-viewer-sound'), await text('#story-viewer-sound')) === T.mute &&
        (await page.$eval('#story-viewer-video', (el) => el.muted)) === false);
      await page.waitForFunction(() => fetch('/test/stats').then((r) => r.json()).then((s) => s.views.length >= 2));
      const vBefore = (await views()).length;
      check('the video story reports the same ghost scope as the first slide', vBefore === 2 && (await views())[1].id === 4 && (await views())[1].ghost === true && (await text('#story-viewer-mode')) === T.ghostStatus);
      // Keyboard: ArrowLeft returns to the photo and posts no duplicate view.
      await page.keyboard.press('ArrowLeft');
      await page.waitForSelector('#story-viewer-img:not([hidden])');
      await sleep(200);
      check('ArrowLeft goes back without sending another view', (await views()).length === 2 && (await text('#story-viewer-caption-text')) === 'First photo caption');
      check('the first story hides the previous button and shows next', !(await visible('#story-viewer-prev')) && (await visible('#story-viewer-next')), JSON.stringify({ prevHidden: await page.$eval('#story-viewer-prev', (el) => el.hidden), nextHidden: await page.$eval('#story-viewer-next', (el) => el.hidden), nextRects: await page.$eval('#story-viewer-next', (el) => el.getClientRects().length), prevVis: await visible('#story-viewer-prev'), nextVis: await visible('#story-viewer-next') }));
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#story-viewer').open);
      check('Escape closes the viewer and restores focus to the still-current launcher',
        await page.evaluate(() => document.activeElement?.dataset?.storyPeer === 'user:17'));

      // 4. View normally: posts ghost=false, updates the unread ring/floor.
      //    First on a two-story peer, advancing and going back, so it is clear
      //    the chosen mode applies to every slide of that viewing session.
      fx.state.views.length = 0;
      await page.click('#story-shelf [data-story-peer="user:17"]');
      await page.waitForSelector('#story-ghost-confirm[open]');
      await page.click('#story-ghost-normal');
      await page.waitForSelector('#story-viewer[open]');
      await page.waitForSelector('#story-viewer-img:not([hidden])');
      await page.waitForFunction(() => fetch('/test/stats').then((r) => r.json()).then((s) => s.views.length === 1));
      await page.click('#story-viewer-next');
      await page.waitForSelector('#story-viewer-video:not([hidden])');
      await page.waitForFunction(() => document.querySelector('#story-viewer-video').readyState >= 2);
      await page.waitForFunction(() => fetch('/test/stats').then((r) => r.json()).then((s) => s.views.length >= 2));
      const focusInside = await page.evaluate(() => document.querySelector('#story-viewer').contains(document.activeElement) &&
        document.activeElement !== document.querySelector('#story-viewer-next'));
      await page.keyboard.press('ArrowLeft');
      await page.waitForFunction(() => !document.querySelector('#story-viewer-img').hidden && document.querySelector('#story-viewer-video').hidden);
      await sleep(200);
      const normalSlides = await views();
      check('a normal viewing sends normal views for both slides (not just the first) and none on going back',
        normalSlides.length === 2 && normalSlides.every((x) => x.peer === 'user:17' && x.ghost === false) &&
        normalSlides[0].id === 3 && normalSlides[1].id === 4, JSON.stringify(normalSlides));
      check('advancing to the last slide keeps keyboard focus inside the viewer so ArrowLeft still goes back', focusInside);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#story-viewer').open);
      fx.state.views.length = 0;
      await page.click('#story-shelf [data-story-peer="channel:9"]');
      await page.waitForSelector('#story-ghost-confirm[open]');
      await page.click('#story-ghost-normal');
      await page.waitForSelector('#story-viewer[open]');
      await page.waitForSelector('#story-viewer-img:not([hidden])');
      await page.waitForFunction(() => fetch('/test/stats').then((r) => r.json()).then((s) => s.views.length === 1));
      const normal = (await views())[0];
      check('View normally posts a non-ghost view for the selected channel story', normal.peer === 'channel:9' && normal.id === 5 && normal.ghost === false, JSON.stringify(normal));
      check('a normal view says nothing about ghost mode', (await text('#story-viewer-mode')) === '');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#story-viewer').open);
      // The shelf reflects the confirmed read marker: channel:9 has no unread ring.
      await page.waitForFunction(() => { const el = document.querySelector('#story-shelf [data-story-peer="channel:9"]'); return el && !el.classList.contains('unread'); });
      check("the confirmed read marker clears that channel's unread ring", true);

      // 5. Failed render, then Retry: no view until the frame is displayed.
      fx.state.views.length = 0;
      await config({ fail: 'user:17:3', failCount: 1 });
      await page.click('#story-shelf [data-story-peer="user:17"]');
      await page.waitForSelector('#story-ghost-confirm[open]');
      await page.click('#story-ghost-yes');
      await page.waitForSelector('#story-viewer[open]');
      await page.waitForFunction((msg) => document.querySelector('#story-viewer-status').textContent === msg && !document.querySelector('#story-viewer-feedback').hidden, {}, T.failed);
      await sleep(200);
      check('a failed media render posts no view', (await views()).length === 0 && (await visible('#story-viewer-retry')));
      await page.click('#story-viewer-retry');
      await page.waitForSelector('#story-viewer-img:not([hidden])');
      await page.waitForFunction(() => fetch('/test/stats').then((r) => r.json()).then((s) => s.views.length === 1));
      check('Retry that displays the frame posts the ghost view only then', (await views())[0].ghost === true && (await views())[0].id === 3);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#story-viewer').open);

      // 6. Held frame from A: closing the viewer before it arrives keeps it
      //    hidden and uncounted; releasing it sends no view and shows no media.
      fx.state.views.length = 0; fx.state.mediaRequests.length = 0;
      await config({ hold: 'user:17:3', fail: 'user:17:3', failCount: 0 });
      await page.click('#story-shelf [data-story-peer="user:17"]');
      await page.waitForSelector('#story-ghost-confirm[open]');
      await page.click('#story-ghost-yes');
      await page.waitForSelector('#story-viewer[open]');
      await page.waitForFunction(() => fetch('/test/stats').then((r) => r.json()).then((s) => s.held === 1));
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#story-viewer').open);
      await page.evaluate(() => fetch('/test/release').then((r) => r.json()));
      await sleep(350);
      s = await stats();
      check('a released frame after the viewer closed is neither shown nor counted as a view', s.views.length === 0 && !(await visible('#story-viewer')), JSON.stringify(s));

      // 7. Held frame from A, then the account changes: stale media and the
      //    stale answer are discarded, the viewer closes, focus is not restored
      //    to the previous account's launcher and the new account reloads.
      fx.state.views.length = 0; fx.state.mediaRequests.length = 0;
      await config({ hold: 'user:17:3', fail: 'user:17:4', failCount: 1 });
      await page.click('#story-shelf [data-story-peer="user:17"]');
      await page.waitForSelector('#story-ghost-confirm[open]');
      await page.click('#story-ghost-yes');
      await page.waitForSelector('#story-viewer[open]');
      await page.waitForFunction(() => fetch('/test/stats').then((r) => r.json()).then((s) => s.held === 1));
      await config({ account: 2 });
      await page.waitForFunction(() => !document.querySelector('#story-viewer').open);
      await page.evaluate(() => fetch('/test/release').then((r) => r.json()));
      await sleep(350);
      s = await stats();
      check('a held frame released after an account switch shows nothing and posts no view', s.views.length === 0 && !(await visible('#story-viewer')) && !(await page.$eval('#story-viewer-img', (el) => el.getAttribute('src') || '')), JSON.stringify(s));
      check('after an account switch focus is not restored to the previous launcher',
        await page.evaluate(() => !document.querySelector('#story-viewer').open && document.activeElement?.closest?.('#story-shelf') == null));
      // Back to the first account for the remaining checks.
      fx.state.mediaFail['user:17:4'] = 0;
      await config({ account: 1 });
      await page.waitForFunction(() => document.querySelector('#story-shelf [data-story-peer="user:17"]'));
      await sleep(250);

      // 8. A live stories update keeps the chat rows stable (the same row nodes)
      //    while the shelf refreshes; an empty list hides the shelf.
      const rowNode = await page.evaluateHandle(() => document.querySelector('#chatlist .row[data-peer="user:17"]'));
      await config({ publishStories: true });
      await sleep(250);
      const sameRow = await page.evaluate((el) => el && el.isConnected && el === document.querySelector('#chatlist .row[data-peer="user:17"]'), rowNode);
      check('a live stories update leaves chat rows in place', sameRow);
      await config({ mode: 'empty', publishStories: true });
      await page.waitForFunction(() => document.querySelector('#story-shelf').hidden === true);
      check('the shelf hides when the active story list is empty', (await page.$$eval('#story-shelf [data-story-peer]', (e) => e.length)) === 0 && (await visible('#chatlist')));
      await config({ mode: 'full', publishStories: true });
      await page.waitForSelector('#story-shelf:not([hidden]) [data-story-peer="user:17"]');

      // 9. Mixed direction: Arabic prompt/viewer follow RTL and Latin names stay
      //    readable; layout stays within a compact 360px viewport.
      if (ar) {
        await page.click('#story-shelf [data-story-peer="user:17"]');
        await page.waitForSelector('#story-ghost-confirm[open]');
        const dir = await page.evaluate(() => document.documentElement.dir);
        const rect = await page.$eval('#story-ghost-confirm', (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, vw: innerWidth }; });
        check('Arabic prompt uses RTL and fits the compact viewport', dir === 'rtl' && rect.left >= 0 && rect.right <= rect.vw && (await text('#story-ghost-title')) === T.title, JSON.stringify(rect));
        await page.click('#story-ghost-yes');
        await page.waitForSelector('#story-viewer[open]');
        await page.waitForSelector('#story-viewer-img:not([hidden])');
        const vrect = await page.$eval('#story-viewer', (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, vw: innerWidth }; });
        const nameInfo = await page.$eval('#story-viewer-name', (el) => ({ dir: el.getAttribute('dir'), text: el.textContent }));
        const progressDir = await page.$eval('#story-viewer-progress .story-seg.active', (el) => {
          const r = el.getBoundingClientRect();
          const inner = el.querySelector('i');
          const originX = parseFloat(getComputedStyle(inner).transformOrigin) || 0;
          return { originX, width: r.width };
        });
        check('Arabic viewer fits the compact viewport, keeps the Latin author name on its own direction and grows the RTL progress from the right', vrect.left >= 0 && vrect.right <= vrect.vw &&
          nameInfo.dir === 'auto' && nameInfo.text === 'Sara Amrani' &&
          progressDir.width > 0 && Math.abs(progressDir.originX - progressDir.width) < 2, JSON.stringify({ vrect, nameInfo, progressDir }));
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('#story-viewer').open);
      }

      check(`no page errors (${lang})`, errors.length === 0, JSON.stringify(errors));
      await context.close();
    }
    // The switch that removes stories: the same fixture that shows a shelf for
    // this peer must show none once the switch is on, and there must be nothing
    // to click, so the viewer has no door left.
    {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      await page.setViewport({ width: 1200, height: 780 });
      await page.evaluateOnNewDocument(() => localStorage.setItem('uno-no-stories', '1'));
      fx.state.mode = 'full'; fx.state.account = 1;
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));
      await page.goto(base + '/#peer=user:17', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#chatlist .row[data-peer="user:17"]');
      await sleep(400);
      const off = await page.evaluate(() => ({
        attr: document.documentElement.hasAttribute('data-no-stories'),
        hidden: document.querySelector('#story-shelf') ? document.querySelector('#story-shelf').hidden : null,
        peers: document.querySelectorAll('#story-shelf [data-story-peer]').length,
        viewer: !!document.querySelector('#story-viewer') && document.querySelector('#story-viewer').open,
      }));
      check('disabling stories leaves the shelf hidden for a peer that has them', off.attr === true && off.hidden === true && off.peers === 0 && off.viewer === false, JSON.stringify(off));
      check('no page errors with stories disabled', errors.length === 0, JSON.stringify(errors));
      await context.close();
    }
  } catch (err) {
    check('the run reached its end', false, String(err && err.stack ? err.stack : err));
  } finally {
    await browser.close();
    fx.server.close();
  }
  let failed = 0;
  for (const r of results) {
    console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.ok ? '' : '  -> ' + r.detail));
    if (!r.ok) failed++;
  }
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
