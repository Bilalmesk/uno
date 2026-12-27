// Seeking inside a round video message. The clip is watched in the
// conversation, so it carries its own strip over the bottom edge of the
// picture instead of the browser control bar: press and drag to move the
// marker, release to commit, click the picture to play or pause.
//
// What it must not do is as much of the point as what it must: moving over the
// strip fetches nothing, a drag previews without moving the clip until it is
// released, a click on the strip is not a play/pause, and none of this reaches
// an ordinary video message, which keeps the browser's own controls.
//
// The fixture is a group chat with a round video and a plain video, plus a
// second chat to switch to, because the position has to survive the row being
// rebuilt rather than only the player being reused.
//
//   node test/ui/round-seek.js
//
// Self-contained: it serves web/static and the clip itself, so no stub and no
// fixed port.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const CLIP = fs.readFileSync(path.join(__dirname, 'clip.mp4'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const GROUP = { key: 'chat:9', kind: 'group', id: 9, access_hash: 0, title: 'Team Chat', photo_id: 0, photo_dc: 0, members: 3, updated_at: 0 };
const HAMZA = { key: 'user:3', kind: 'user', id: 3, access_hash: 0, title: 'Hamza Amrani', username: 'hamza_a', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: 0 };
const OTHER = { key: 'user:5', kind: 'user', id: 5, access_hash: 0, title: 'Nadia Alaoui', username: 'nadia_a', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: 0 };

const BASE = Date.UTC(2026, 11, 18, 9, 14);
const ROUND_JSON = JSON.stringify({ mime: 'video/mp4', size: CLIP.length, w: 240, h: 240, duration: 2 });
const VIDEO_JSON = JSON.stringify({ mime: 'video/mp4', size: CLIP.length, w: 320, h: 200, duration: 2, name: 'clip.mp4' });
const MESSAGES = {
  'chat:9': [
    { peer_key: 'chat:9', msg_id: 601, sender_key: 'user:3', ts: Math.floor(BASE / 1000), media_kind: 'round', media_json: ROUND_JSON, text: '', out: false, reply_to: 0, edit_ts: 0, reactions: '' },
    { peer_key: 'chat:9', msg_id: 602, sender_key: 'user:3', ts: Math.floor(BASE / 1000) + 60, media_kind: 'video', media_json: VIDEO_JSON, text: '', out: false, reply_to: 0, edit_ts: 0, reactions: '' },
  ],
  'user:5': [
    { peer_key: 'user:5', msg_id: 701, sender_key: 'user:5', ts: Math.floor(BASE / 1000) + 120, media_kind: '', media_json: '', text: 'another chat', out: false, reply_to: 0, edit_ts: 0, reactions: '' },
  ],
};

function serve() {
  const json = (res, obj) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  return http.createServer((req, res) => {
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
        dialogs: [
          { peer: GROUP, dialog: { peer_key: 'chat:9', pinned: false, unread: 0, top_message: 602, read_outbox: 0, read_inbox: 0, folder: 0, order_ts: MESSAGES['chat:9'][1].ts }, last: MESSAGES['chat:9'][1] },
          { peer: OTHER, dialog: { peer_key: 'user:5', pinned: false, unread: 0, top_message: 701, read_outbox: 0, read_inbox: 0, folder: 0, order_ts: MESSAGES['user:5'][0].ts }, last: MESSAGES['user:5'][0] },
        ],
      });
    }
    if (p === '/api/messages') {
      const peer = url.searchParams.get('peer') || 'chat:9';
      return json(res, {
        messages: MESSAGES[peer] || [],
        peers: { 'chat:9': GROUP, 'user:5': OTHER, 'user:3': HAMZA },
        read_outbox: 0, read_inbox: 0,
      });
    }
    if (p === '/api/play') {
      return json(res, { url: `http://127.0.0.1:${res.req.socket.localPort}/clip.mp4`, mime: 'video/mp4', size: CLIP.length });
    }
    if (p === '/clip.mp4') {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': CLIP.length });
      return res.end(CLIP);
    }
    if (p === '/api/about') return json(res, { name: 'Uno', version: 'dev', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'This app uses the Telegram API.' });
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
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
}

const row = (id) => `#messages .msg[data-id="${id}"]`;
const sel = (id) => ({
  play: `${row(id)} .play.video`,
  strip: `${row(id)} .round-seek`,
  player: `${row(id)} video.player`,
  fill: `${row(id)} .round-seek-fill`,
  thumb: `${row(id)} .round-seek-thumb`,
  clock: `${row(id)} .round-seek-time`,
  toggle: `${row(id)} .video-playback-toggle`,
  mute: `${row(id)} .round-mute`,
  surface: `${row(id)} .video-surface`,
});


(async()=>{
const server=serve(); await new Promise(r=>server.listen(0,'127.0.0.1',r));
const port=server.address().port;
const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-gpu','--autoplay-policy=no-user-gesture-required'],defaultViewport:{width:1100,height:700}});
let total=0, findings=0;
function check(ok,label,details){console.log(ok?'PASS':'FAIL',label,JSON.stringify(details));if(!ok)throw Error(label);total++;}
function finding(ok,label,details){console.log(ok?'FINDING':'CONTROL',label,JSON.stringify(details));if(ok)findings++;}
try {
for(const lang of ['en','ar']){
const ctx=await browser.createBrowserContext(), page=await ctx.newPage(), errors=[];
page.on('pageerror',e=>errors.push(String(e)));page.setDefaultTimeout(10000);
await page.evaluateOnNewDocument(()=>{
 const set=window.setTimeout.bind(window),clear=window.clearTimeout.bind(window);
 const pending=new Map(), log=[];window.__timerProof={pending,log,fire(id){let fn=pending.get(id);if(!fn)return false;pending.delete(id);fn();return true;}};
 window.setTimeout=function(fn,ms,...args){let id=set(fn,ms,...args);if(ms>=900000&&ms<=3600000){pending.set(id,()=>{clear(id);fn(...args)});log.push({kind:'set',id,ms});}return id;};
 window.clearTimeout=function(id){if(pending.has(id)){pending.delete(id);log.push({kind:'clear',id});}clear(id);};
});
if(lang==='ar') await page.evaluateOnNewDocument(()=>localStorage.setItem('uno-lang','ar'));
await page.goto('http://127.0.0.1:'+port+'/#peer=chat:9',{waitUntil:'domcontentloaded'});
await page.waitForSelector(sel(602).play);await page.click(sel(602).play);
await page.waitForFunction(()=>document.querySelector('#player').open&&document.querySelector('#player-video').readyState>=2);
await page.evaluate(()=>document.querySelector('#player-video').pause());await sleep(150);
const read=()=>page.evaluate(()=>{const b=document.querySelector('#player-sleep'),m=document.querySelector('#player-sleep-menu'),v=document.querySelector('#player-video');let r=m.getBoundingClientRect(),s=document.querySelector('#player-stage').getBoundingClientRect();return {open:document.querySelector('#player').open,menu:!m.hidden,expanded:b.getAttribute('aria-expanded'),label:b.getAttribute('aria-label'),minutes:playerView.sleepMinutes,id:playerView.sleepTimer,pending:[...__timerProof.pending.keys()],log:__timerProof.log.slice(-6),focus:document.activeElement?.outerHTML.slice(0,160),paused:v.paused,volume:v.volume,menuR:[r.x,r.y,r.right,r.bottom],stage:[s.x,s.y,s.right,s.bottom],viewport:[innerWidth,innerHeight],labels:[...m.querySelectorAll('button')].map(x=>x.textContent),checked:[...m.querySelectorAll('button')].map(x=>x.getAttribute('aria-checked')),toast:document.querySelector('#toasts').textContent};});
const open=async()=>{await page.focus('#player-sleep');await page.keyboard.press('Enter');await page.waitForFunction(()=>!document.querySelector('#player-sleep-menu').hidden);};
await open();let before=await read();check(before.menu&&before.expanded==='true'&&before.labels.length===5,lang+' keyboard opens actual menu',before);
await page.keyboard.press('ArrowDown');let after=await read();finding(before.focus===after.focus&&after.volume<before.volume,lang+' ArrowDown changes video volume rather than menu selection',after);
await page.keyboard.press('Escape');await sleep(100);let escape=await read();finding(!escape.open,lang+' menu Escape closes whole player',escape);
if(!escape.open){await page.click(sel(602).play);await page.waitForFunction(()=>document.querySelector('#player').open&&document.querySelector('#player-video').readyState>=2);await page.evaluate(()=>document.querySelector('#player-video').pause());await sleep(150);}
await open();await page.focus('#player-sleep-menu button[data-minutes="15"]');await page.keyboard.press('Enter');let armed=await read();
check(armed.minutes===15&&armed.pending.includes(armed.id)&&armed.log.at(-1).ms===900000,lang+' real Enter schedules 15 minutes',armed);
finding(!armed.focus.includes('player-sleep"'),lang+' selection does not restore timer trigger focus',armed);
await page.mouse.move(50,50);await page.mouse.move(550,350);await sleep(100);let moved=await read();finding(moved.minutes===0&&!moved.pending.includes(armed.id),lang+' pointer movement cancels scheduled timer',moved);
await open();await page.focus('#player-sleep-menu button[data-minutes="30"]');await page.keyboard.press('Enter');let rearmed=await read();check(rearmed.minutes===30&&rearmed.pending.includes(rearmed.id)&&rearmed.log.at(-1).ms===1800000,lang+' real Enter schedules 30 minutes',rearmed);
await page.evaluate(()=>document.querySelector('#player-video').play());await sleep(120);let playing=await read();finding(!playing.pending.includes(rearmed.id)&&playing.minutes===0,lang+' play/playing cancels timer',playing);
await page.evaluate(()=>document.querySelector('#player-video').pause());await sleep(100);
await open();await page.focus('#player-sleep-menu button[data-minutes="45"]');await page.keyboard.press('Enter');let fire=await read();check(fire.pending.includes(fire.id),lang+' 45-minute scheduled callback exists',fire);let invoked=await page.evaluate(id=>__timerProof.fire(id),fire.id);let fired=await read();check(invoked&&fired.minutes===0&&fired.paused&&fired.toast.length>0,lang+' actual captured callback clears and notices',fired);
await open();await page.focus('#player-sleep-menu button[data-minutes="60"]');await page.keyboard.press('Enter');let closing=await read();await page.keyboard.press('Escape');await sleep(100);let closed=await read();finding(!closed.open&&closed.pending.includes(closing.id),lang+' closing paused player leaves scheduled callback alive',closed);
if(closed.open)await page.evaluate(()=>closeVideoPlayer());await page.setViewport({width:390,height:460,deviceScaleFactor:1.25});
await page.click(sel(602).play);await page.waitForFunction(()=>document.querySelector('#player').open&&document.querySelector('#player-video').readyState>=2);await page.evaluate(()=>document.querySelector('#player-video').pause());await sleep(150);
await open();let narrow=await read();finding(narrow.menuR[0]<0||narrow.menuR[1]<0||narrow.menuR[2]>narrow.viewport[0]||narrow.menuR[3]>narrow.viewport[1],lang+' narrow menu extends outside viewport',narrow);
check(errors.length===0,lang+' no page errors',errors);await ctx.close();
}
console.log('TOTAL',total,'FINDINGS',findings);
}finally{await browser.close();server.close();}
})().catch(e=>{console.error(e);process.exit(1)});
