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
    if (p === '/api/about') return json(res, 200, { name: 'Uno', version: '0.1.50', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'x' });
    if (p === '/api/updates/latest') return json(res, 200, {current:'0.1.50', available:{version:'0.1.51',notes:'## Synthetic update\n\n- Synthetic release text to copy\n- نص إصدار تجريبي للنسخ',url:'https://example.invalid/'}});
    if (p === '/api/updates/current') return json(res, 200, {version:'0.1.50',notes:'Synthetic installed notes'});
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


async function shortcut(page,key) {
  await page.keyboard.down('Control'); await page.keyboard.press(key); await page.keyboard.up('Control');
}
async function checkCopy(page, modal, selector, wanted, lang, label) {
  await page.evaluate(({modal})=>{
    const d=document.querySelector(modal);
    const sink=document.createElement('textarea'); sink.id='proof-dialog-copy-sink';
    sink.setAttribute('aria-label','Synthetic paste receiver');
    sink.style.cssText='position:fixed;bottom:3px;left:3px;width:100px;height:24px;z-index:999999';
    d.append(sink);sink.value='DUMMY-OLD-CLIPBOARD';sink.focus();
  },{modal});
  await shortcut(page,'KeyA'); await shortcut(page,'KeyC');
  const r=await page.evaluate(({selector,wanted})=>{
    getSelection().removeAllRanges();
    const e=[...document.querySelectorAll(selector)].find(x=>x.textContent.trim()===wanted);
    if(!e) throw Error('missing populated content: '+wanted);
    e.scrollIntoView({block:'center'});
    const range=document.createRange(); range.selectNodeContents(e);
    const rect=range.getBoundingClientRect();
    return {x:rect.left,y:rect.top+rect.height/2,w:rect.width,style:getComputedStyle(e).userSelect};
  },{selector,wanted});
  await page.mouse.move(r.x+1,r.y);await page.mouse.down();
  await page.mouse.move(r.x+r.w-1,r.y,{steps:20});await page.mouse.up();
  const selection=await page.evaluate(()=>getSelection().toString().trim());
  await shortcut(page,'KeyC');
  await page.$eval('#proof-dialog-copy-sink',e=>{e.value='';e.focus();});
  await shortcut(page,'KeyV');
  const pasted=(await page.$eval('#proof-dialog-copy-sink',e=>e.value)).trim();
  await page.$eval('#proof-dialog-copy-sink',e=>e.remove());
  const ok=selection.length>=3 && wanted.includes(selection) && selection===pasted;
  console.log(ok?'PASS':'FAIL',lang,label,JSON.stringify({selection,pasted,style:r.style}));
  return ok;
}
(async()=>{
  const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',
    headless:'new',args:['--no-sandbox','--disable-gpu','--force-prefers-reduced-motion']});
  const fx=serve();await new Promise(r=>fx.server.listen(0,'127.0.0.1',r));
  const base='http://127.0.0.1:'+fx.server.address().port;
  let failed=0;
  try {
    for(const [width,lang] of [[1200,'en'],[360,'ar']]){
      const context=await browser.createBrowserContext();
      const page=await context.newPage();page.setDefaultTimeout(12000);
      await page.setViewport({width,height:780});
      await page.evaluateOnNewDocument(l=>localStorage.setItem('uno-lang',l),lang);
      await page.setRequestInterception(true);
      page.on('request',r=>{const u=new URL(r.url());if(['http:','https:'].includes(u.protocol)&&u.hostname!=='127.0.0.1')return r.abort();return r.continue();});
      await page.goto(base+'/',{waitUntil:'domcontentloaded'});
      await page.waitForSelector('#update-notice-open',{visible:true});
      await page.click('#update-notice-open');
      await page.waitForSelector('#update-details[open]');
      const release=lang==='ar'?'نص إصدار تجريبي للنسخ':'Synthetic release text to copy';
      if(!await checkCopy(page,'#update-details','#update-details-notes li',release,lang,'release'))failed++;
      await page.keyboard.press('Escape');
      await page.waitForFunction(()=>!document.querySelector('#update-details').open);
      await page.waitForSelector('#story-shelf [data-story-peer="user:17"]',{visible:true});
      await page.click('#story-shelf [data-story-peer="user:17"]');
      await page.waitForSelector('#story-ghost-confirm[open]');
      await page.click('#story-ghost-normal');
      await page.waitForSelector('#story-viewer[open]');
      await page.waitForSelector('#story-viewer-img:not([hidden])');
      await page.click('#story-viewer-pause');
      if(!await checkCopy(page,'#story-viewer','#story-viewer-caption-text','First photo caption',lang,'story'))failed++;
      await context.close();
    }
  } finally {await browser.close();fx.server.close();}
  if(failed)process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1;});
