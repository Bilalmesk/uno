// Controls for a gif. A gif arrives as a muted, looping video that starts by
// itself, which is what people expect, but until now it could not be stopped:
// a chat full of them kept moving with no way to hold one still.
//
// What the harness has to prove is not just that the buttons exist: that the
// gif can be stopped and restarted, that the speed steps, that the controls do
// not open the picture or the row underneath them, that pressing them fetches
// nothing, that a video sticker is left exactly as it was, and that an update
// to an unrelated message does not silently restart the gif the reader paused.
//
//   node test/ui/gif-controls.js
//
// Self-contained: it serves web/static, the clip and the event stream itself.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const CLIP = fs.readFileSync(path.join(__dirname, 'clip.mp4'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PEER = {
  key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Karim El Yaagoubi',
  username: 'karimel', photo_id: 0, photo_dc: 0, bot: false, self: false,
  verified: false, updated_at: 0, status: 'online', status_at: 0,
};
const NOW = Math.floor(Date.now() / 1000);
const GIF = {
  peer_key: 'user:1', msg_id: 702, sender_key: 'user:1', ts: NOW - 30,
  media_kind: 'gif', media_json: JSON.stringify({ mime: 'video/mp4', size: CLIP.length, duration: 2, w: 320, h: 180 }),
  text: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
};
const TEXT = {
  peer_key: 'user:1', msg_id: 701, sender_key: 'user:1', ts: NOW - 60,
  media_kind: '', media_json: '', text: 'the chat as it loads', out: false, reply_to: 0, edit_ts: 0, reactions: '',
};
// The message an unrelated update lands on.
const OTHER = {
  peer_key: 'user:1', msg_id: 703, sender_key: 'user:1', ts: NOW - 20,
  media_kind: '', media_json: '', text: 'a line that will be edited', out: false, reply_to: 0, edit_ts: 0, reactions: '',
};
// A video sticker, which must keep the behaviour it always had.
const OTHER_PEER = {
  key: 'user:2', kind: 'user', id: 2, access_hash: 0, title: 'Hamza Amrani',
  username: 'hamza', photo_id: 0, photo_dc: 0, bot: false, self: false,
  verified: false, updated_at: 0, status: 'online', status_at: 0,
};
const ELSEWHERE = {
  peer_key: 'user:2', msg_id: 801, sender_key: 'user:2', ts: NOW - 5,
  media_kind: '', media_json: '', text: 'another chat entirely', out: false, reply_to: 0, edit_ts: 0, reactions: '',
};
const STICKER = {
  peer_key: 'user:1', msg_id: 704, sender_key: 'user:1', ts: NOW - 10,
  media_kind: 'sticker', media_json: JSON.stringify({ mime: 'video/webm', size: CLIP.length }),
  text: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
};

function serve() {
  const mediaRequests = [];
  let sse = null;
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
        state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop',
        self: { id: 5012345678, first_name: 'Bilal', last_name: '', username: 'Bilalmesk', phone: '', photo_id: 0 },
      });
    }
    if (p === '/api/dialogs') {
      return json(res, {
        dialogs: [{
          peer: PEER,
          dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 704, read_outbox: 704, read_inbox: 704, folder: 0, order_ts: NOW },
          last: STICKER,
        }, {
          peer: OTHER_PEER,
          dialog: { peer_key: 'user:2', pinned: false, unread: 0, top_message: 801, read_outbox: 801, read_inbox: 801, folder: 0, order_ts: NOW - 5 },
          last: ELSEWHERE,
        }],
      });
    }
    if (p === '/api/messages') {
      const peer = url.searchParams.get('peer');
      if (peer === 'user:2') {
        return json(res, { messages: [ELSEWHERE], peers: { 'user:1': PEER, 'user:2': OTHER_PEER }, read_outbox: 801, read_inbox: 801 });
      }
      return json(res, {
        messages: [TEXT, GIF, OTHER, STICKER],
        peers: { 'user:1': PEER, 'user:2': OTHER_PEER },
        read_outbox: 704, read_inbox: 704,
      });
    }
    if (p === '/api/media-b64') {
      mediaRequests.push(url.searchParams.get('id'));
      return json(res, { mime: 'video/mp4', size: CLIP.length, data: CLIP.toString('base64') });
    }
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'This app uses the Telegram API.' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      sse = res;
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
  const push = (name, payload) => {
    if (sse) sse.write(`event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`);
  };
  return { server, mediaRequests, push };
}

const gif = '#messages .msg[data-id="702"]';
const sticker = '#messages .msg[data-id="704"]';

(async () => {
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok, detail: detail || '' });
  const app = serve();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--autoplay-policy=no-user-gesture-required', '--window-size=1200,900'],
    defaultViewport: { width: 1200, height: 900 },
  });
  try {
    for (const lang of ['en', 'ar']) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      if (lang === 'ar') await page.evaluateOnNewDocument(() => localStorage.setItem('uno-lang', 'ar'));
      await page.goto(`http://127.0.0.1:${port}/#peer=user:1`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector(`${gif} video[data-media]`, { timeout: 15000 });
      // A gif is fetched when it comes near the screen, so the reader's own
      // scroll has to happen before it will load.
      await page.evaluate((sel) => {
        const box = document.querySelector('#messages');
        document.querySelector(sel).scrollIntoView({ block: 'center' });
        box.dispatchEvent(new Event('scroll'));
      }, gif);
      await page.waitForFunction((sel) => {
        const card = document.querySelector(`${sel} .inline-anim`);
        return card && card.dataset.state === 'ready';
      }, { timeout: 15000 }, gif);
      await sleep(400);

      const read = () => page.evaluate((sel) => {
        const card = document.querySelector(sel);
        const video = card.querySelector('video');
        const bar = card.querySelector('.inline-anim-controls');
        const toggle = card.querySelector('[data-anim-toggle]');
        const speed = card.querySelector('[data-anim-speed]');
        return {
          barShown: !!bar && !bar.hidden,
          toggle: toggle ? toggle.textContent.trim() : '',
          pressed: toggle ? toggle.getAttribute('aria-pressed') : null,
          speed: speed ? speed.textContent.trim() : '',
          speedLabel: speed ? speed.getAttribute('aria-label') : null,
          paused: video.paused,
          rate: video.playbackRate,
          overlay: document.querySelector('#overlay').hidden,
          selected: document.querySelectorAll('#messages .msg.selected').length,
        };
      }, gif);

      const stickerRead = () => page.evaluate((sel) => ({
        controls: !!document.querySelector(`${sel} .inline-anim-controls`),
      }), sticker);

      const first = await read();
      check('a gif gets its controls', first.barShown && first.toggle && first.speed,
        JSON.stringify({ bar: first.barShown, toggle: first.toggle, speed: first.speed }));
      check('the controls are named for what they do', !!first.speedLabel && !!first.toggle,
        `${first.toggle} / ${first.speedLabel}`);
      const stick = await stickerRead();
      check('a video sticker is left alone', stick.controls === false, JSON.stringify(stick));

      // A known state to work from: playing.
      await page.evaluate((sel) => document.querySelector(`${sel} video`).play().catch(() => {}), gif);
      await sleep(300);
      const playing = await read();
      check('the gif plays on its own, as before', playing.paused === false && playing.toggle.length > 0,
        JSON.stringify({ paused: playing.paused, toggle: playing.toggle }));

      const requestsBefore = app.mediaRequests.length;
      await page.click(`${gif} [data-anim-toggle]`);
      await sleep(250);
      const paused = await read();
      check('pressing pause stops the gif', paused.paused === true, `paused=${paused.paused}`);
      check('the button then says play and reports the state',
        paused.toggle !== playing.toggle && paused.pressed === 'true',
        `${playing.toggle} -> ${paused.toggle}, pressed=${paused.pressed}`);
      await page.click(`${gif} [data-anim-toggle]`);
      await sleep(250);
      const resumed = await read();
      check('pressing it again plays the gif', resumed.paused === false && resumed.pressed === 'false',
        JSON.stringify({ paused: resumed.paused, pressed: resumed.pressed }));

      // Speed steps through half, normal and double in that order, and the
      // element follows each press.
      await page.click(`${gif} [data-anim-speed]`);
      await sleep(200);
      const faster = await read();
      check('the speed button steps to the next speed', Math.abs(faster.rate - 2) < 0.001 && faster.speed !== first.speed,
        `rate=${faster.rate} label=${faster.speed}`);
      await page.click(`${gif} [data-anim-speed]`);
      await sleep(200);
      const slower = await read();
      check('the next press steps to half speed', Math.abs(slower.rate - 0.5) < 0.001, `rate=${slower.rate}`);
      await page.click(`${gif} [data-anim-speed]`);
      await sleep(200);
      const back = await read();
      check('the third press returns to normal', Math.abs(back.rate - 1) < 0.001, `rate=${back.rate}`);

      check('the speed button names the rate it is set to',
        !!faster.speedLabel && faster.speedLabel.includes(faster.speed) &&
        !!slower.speedLabel && slower.speedLabel.includes(slower.speed),
        `${faster.speedLabel} / ${slower.speedLabel}`);
      check('the rate is written the same way in every language',
        [faster.speed, slower.speed, back.speed].every((label) => /^[0-9.]+x$/.test(label)),
        `${faster.speed}, ${slower.speed}, ${back.speed}`);
      check('the controls opened nothing', back.overlay === true && back.selected === 0,
        `overlay hidden=${back.overlay} selected=${back.selected}`);
      check('the controls asked for nothing over the network', app.mediaRequests.length === requestsBefore,
        `requests ${requestsBefore} -> ${app.mediaRequests.length}`);

      // Keyboard: the controls are real buttons, so they are reachable and
      // activate with the keys a button answers to.
      await page.focus(`${gif} [data-anim-toggle]`);
      const beforeEnter = await read();
      await page.keyboard.press('Enter');
      await sleep(250);
      const afterEnter = await read();
      check('Enter on the focused pause button stops the gif', afterEnter.paused !== beforeEnter.paused,
        `${beforeEnter.paused} -> ${afterEnter.paused}`);
      await page.focus(`${gif} [data-anim-speed]`);
      const beforeSpace = await read();
      await page.keyboard.press('Space');
      await sleep(250);
      const afterSpace = await read();
      check('Space on the focused speed button changes the speed', afterSpace.rate !== beforeSpace.rate,
        `${beforeSpace.rate} -> ${afterSpace.rate}`);

      // Leave it paused at half speed, then update a different message.
      await page.evaluate((sel) => {
        const video = document.querySelector(`${sel} video`);
        video.playbackRate = 0.5;
        video.pause();
      }, gif);
      await page.evaluate((sel) => {
        const toggle = document.querySelector(`${sel} [data-anim-toggle]`);
        toggle.dispatchEvent(new Event('play'));
      }, gif);
      await sleep(200);
      const beforeUpdate = await read();
      app.push('message', { ...OTHER, text: 'a line that was edited', edit_ts: Math.floor(Date.now() / 1000) });
      await sleep(700);
      const afterUpdate = await read();
      check('an update to another message does not restart the gif',
        afterUpdate.paused === true && Math.abs(afterUpdate.rate - beforeUpdate.rate) < 0.001,
        `before ${beforeUpdate.paused}/${beforeUpdate.rate} after ${afterUpdate.paused}/${afterUpdate.rate}`);
      check('the other message did update', await page.$eval('#messages .msg[data-id="703"]', (el) => /edited/.test(el.textContent)),
        await page.$eval('#messages .msg[data-id="703"]', (el) => el.textContent.trim().slice(0, 60)));

      // The same guarantee where the card really is rebuilt: leaving the chat
      // and coming back throws the whole list away, and a gif the reader
      // paused has to come back paused, at the speed they chose.
      await page.evaluate(() => openPeer('user:2'));
      await page.waitForSelector('#messages .msg[data-id="801"]', { timeout: 10000 });
      await sleep(300);
      await page.evaluate(() => openPeer('user:1'));
      await page.waitForSelector(`${gif} video[data-media]`, { timeout: 15000 });
      await page.evaluate((sel) => {
        const box = document.querySelector('#messages');
        document.querySelector(sel).scrollIntoView({ block: 'center' });
        box.dispatchEvent(new Event('scroll'));
      }, gif);
      await page.waitForFunction((sel) => {
        const card = document.querySelector(`${sel} .inline-anim`);
        return card && card.dataset.state === 'ready';
      }, { timeout: 15000 }, gif);
      await sleep(400);
      const reopened = await read();
      check('leaving the chat and coming back brings the gif back as the reader left it',
        reopened.paused === true && Math.abs(reopened.rate - 0.5) < 0.001,
        `paused=${reopened.paused} rate=${reopened.rate}`);

      // What a gif was paused at belongs to the account that paused it. A
      // media url carries a peer and a message id but no account, so without
      // the account in the key the same pair on another account would come
      // back paused at someone else's speed.
      await page.evaluate((sel) => {
        const video = document.querySelector(`${sel} video`);
        video.playbackRate = 0.5;
        video.pause();
        document.querySelector(`${sel} [data-anim-toggle]`).dispatchEvent(new Event('play'));
      }, gif);
      await sleep(200);
      app.push('state', {
        state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop',
        self: { id: 5099999999, first_name: 'Someone', last_name: 'Else', username: 'someoneelse', phone: '', photo_id: 0 },
      });
      await sleep(600);
      await page.evaluate(() => openPeer('user:2'));
      await page.waitForSelector('#messages .msg[data-id="801"]', { timeout: 10000 });
      await sleep(300);
      await page.evaluate(() => openPeer('user:1'));
      await page.waitForSelector(`${gif} video[data-media]`, { timeout: 15000 });
      await page.evaluate((sel) => {
        const box = document.querySelector('#messages');
        document.querySelector(sel).scrollIntoView({ block: 'center' });
        box.dispatchEvent(new Event('scroll'));
      }, gif);
      await page.waitForFunction((sel) => {
        const card = document.querySelector(`${sel} .inline-anim`);
        return card && card.dataset.state === 'ready';
      }, { timeout: 15000 }, gif);
      await sleep(400);
      const otherAccount = await read();
      check('another account does not inherit a gif paused on the first',
        otherAccount.rate === 1, `rate=${otherAccount.rate} paused=${otherAccount.paused}`);

      check(`no uncaught page errors (${lang})`, errors.length === 0, errors.slice(0, 2).join(' | '));
      await context.close();
    }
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
})().catch((err) => { console.error(err); process.exit(1); });
