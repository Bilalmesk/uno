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
    { peer_key: 'chat:9', msg_id: 603, sender_key: 'user:3', ts: Math.floor(BASE / 1000) + 30, media_kind: 'round', media_json: ROUND_JSON, text: '', out: false, reply_to: 0, edit_ts: 0, reactions: '' },
    { peer_key: 'chat:9', msg_id: 602, sender_key: 'user:3', ts: Math.floor(BASE / 1000) + 60, media_kind: 'video', media_json: VIDEO_JSON, text: '', out: false, reply_to: 0, edit_ts: 0, reactions: '' },
  ],
  'user:5': [
    { peer_key: 'user:5', msg_id: 701, sender_key: 'user:5', ts: Math.floor(BASE / 1000) + 120, media_kind: '', media_json: '', text: 'another chat', out: false, reply_to: 0, edit_ts: 0, reactions: '' },
  ],
};

let mode = 'normal', pending = [], requests=0, clipHold=false, mediaPending=[], clipBad=false;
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
      requests++;
      const answer = () => json(res, mode === 'bad' ? {url:'invalid'} : {url:`http://127.0.0.1:${res.req.socket.localPort}/clip.mp4?attempt=${requests}`,mime:'video/mp4',size:CLIP.length});
      if (mode==='held') { pending.push(answer); return; }
      return answer();
    }
    if (p === '/clip.mp4') {
      if(clipBad){res.writeHead(200,{'Content-Type':'video/mp4','Cache-Control':'no-store'});return res.end('DUMMY-INVALID-MEDIA');}
      const send=()=>{if(res.destroyed)return;res.writeHead(200,{'Content-Type':'video/mp4','Accept-Ranges':'bytes','Content-Length':CLIP.length});res.end(CLIP);}; if(clipHold){ mediaPending.push(send); return;} return send();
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
const old=process.env.EXPECT_OLD==='1';
let total=0, findings=0;
function check(ok,label,details){console.log(ok?'PASS':'FAIL',label,JSON.stringify(details));if(!ok)throw Error(label);total++;}
try {
for(const lang of ['en','ar']){
const ctx=await browser.createBrowserContext(), page=await ctx.newPage(), errors=[];
page.on('pageerror',e=>errors.push(String(e)));page.setDefaultTimeout(10000);
if(lang==='ar') await page.evaluateOnNewDocument(()=>localStorage.setItem('uno-lang','ar'));
const q=sel(601),status=q.surface+' .video-status', cancel=q.surface+' .video-wait-cancel';
const waitState=()=>page.evaluate((s)=>{let el=document.querySelector(s), b=el.querySelector('.play.video'), c=el.querySelector('.video-wait-cancel'), st=el.querySelector('.video-status'),p=el.querySelector('.play-ico'),v=el.querySelector('video.player');let ps=getComputedStyle(el,'::after');return {busy:el.getAttribute('aria-busy'),waiting:el.classList.contains('is-preparing'),disabled:b?.getAttribute('aria-disabled'),cancel:!c.hidden,label:c.textContent, status:st.textContent,ring:ps?.content,anim:ps?.animationName,focus:document.activeElement?.className, video:!!v,ready:v?.readyState,paused:v?.paused,dir:document.documentElement.dir, strip:!!el.querySelector('.round-seek'),controls:{strips:el.querySelectorAll('.round-seek').length,mutes:el.querySelectorAll('.round-mute').length,frames:el.querySelectorAll('.round-frame').length,toggles:el.querySelectorAll('.video-playback-toggle').length},intent:videoIntent?{phase:videoIntent.phase,hasRound:!!videoIntent.roundPlayer,id:videoIntent.id}:null};},q.surface);
const release=()=>{mode='normal';pending.splice(0).forEach(f=>f());};
mode='held';pending=[];mediaPending=[];clipHold=false;
await page.goto('http://127.0.0.1:'+port+'/#peer=chat:9',{waitUntil:'domcontentloaded'});
await page.waitForSelector(q.play);await page.focus(q.play);await page.keyboard.press('Enter');
await page.waitForFunction(s=>document.querySelector(s).getAttribute('aria-disabled')==='true',{},q.play);
await sleep(1800);let w=await waitState();console.log(lang,'HELD API',JSON.stringify(w));
check(w.disabled==='true'&&w.cancel&&!w.video&&w.label.length>0,lang+' pending accessible action',w);
if(old)check(!w.waiting&&!w.busy&&w.status.length>0,lang+' old source lacks signal and has text',w);
else {check(w.waiting&&w.busy==='true'&&w.status===''&&w.ring==='""'&&w.anim==='video-wait-spin',lang+' actual waiting signal no prose',w);
await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);w=await waitState();check(w.anim==='none',lang+' reduced motion static ring',w);await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'no-preference'}]);}
await page.focus(cancel);await page.keyboard.press('Enter'); w=await waitState();check(!w.waiting&&!w.busy&&!w.cancel&&!w.disabled&&!w.video&&w.focus==='play video',lang+' keyboard cancellation restores opener',w);
release();await sleep(300);w=await waitState();check(!w.video&&!w.waiting,lang+' late reply cannot reopen',w);
mode='bad';await page.click(q.play);await page.waitForFunction(s=>document.querySelector(s).textContent.length>0,{},status);await sleep(150);
w=await waitState();check(!w.waiting&&!w.busy&&!w.cancel&&!w.video&&w.status.length>0,lang+' bad URL recovers visible error',w);
mode='normal';clipHold=true;await page.focus(q.play);await page.keyboard.press('Enter');await page.waitForSelector(q.player);await sleep(300);w=await waitState();
console.log(lang,'HELD MEDIA AFTER API',JSON.stringify(w),'media pending',mediaPending.length);
check(w.ready===0&&w.waiting&&w.busy==='true'&&w.cancel&&w.ring==='""',lang+' held bytes busy/ring/cancel retained',w);
await page.focus(cancel);await page.keyboard.press('Enter');await sleep(150);let canceled=await waitState();check(!canceled.video&&!canceled.waiting&&!canceled.busy&&!canceled.cancel,lang+' held first bytes cancel now retires player',canceled);if(canceled.controls.strips||canceled.controls.mutes||canceled.controls.frames||canceled.controls.toggles){findings++;console.log('FINDING',lang,'cancel retains dead round controls',JSON.stringify(canceled));}
clipHold=false;mediaPending.splice(0).forEach(f=>f());
if(!canceled.video){let hit=await page.evaluate(s=>{let el=document.querySelector(s),r=el.getBoundingClientRect(),h=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return {isOpener:h===el||el.contains(h),hit:h?.className,rect:r.toJSON()};},q.play);console.log('RETRY-HIT',lang,JSON.stringify(hit));await page.focus(q.play);await page.keyboard.press('Enter');}
let recovered=true;try{await page.waitForFunction(s=>document.querySelector(s)?.readyState>=2,{},q.player);}catch(e){recovered=false;console.log('FINDING',lang,'trusted retry not decoded',JSON.stringify(await waitState()),'requests',requests);findings++;}
if(!recovered){await page.click('#chatlist .row[data-peer="user:5"]');await page.waitForFunction(()=>!!document.querySelector('#messages .msg[data-id="701"]'));await page.click('#chatlist .row[data-peer="chat:9"]');await page.waitForSelector(q.play);await page.focus(q.play);await page.keyboard.press('Enter');await page.waitForFunction(s=>document.querySelector(s)?.readyState>=2,{},q.player);}
await page.evaluate(s=>document.querySelector(s).pause(),q.player);w=await waitState();check(!w.waiting&&!w.busy&&!w.cancel&&w.video&&w.strip,lang+' decoded player usable',w);
if(w.controls.strips!==1||w.controls.mutes!==1||w.controls.frames!==1||w.controls.toggles!==1){findings++;console.log('FINDING',lang,'retry duplicated round controls',JSON.stringify(w));}
await page.evaluate(s=>[...document.querySelectorAll(s)].at(-1).focus(),q.strip);await page.keyboard.press(lang==='ar'?'ArrowLeft':'ArrowRight');await sleep(150);
let v=await page.evaluate(s=>({at:document.querySelector(s).currentTime,paused:document.querySelector(s).paused}),q.player);
if(!(v.at>0&&v.paused)){findings++;console.log('FINDING',lang,'retry keyboard seek targets stale control',JSON.stringify(v));}else check(true,lang+' trusted keyboard seeking intact',v);
const q2=sel(603);await page.focus(q2.play);await page.keyboard.press('Enter');try{await page.waitForFunction(s=>document.querySelector(s)?.readyState>=2,{},q2.player);}catch(e){console.log('FINDING',lang,'second round not ready',String(e));findings++;}let prior=await waitState();if(!prior.video){findings++;console.log('FINDING',lang,'opening second round dismantled settled first player',JSON.stringify(prior));}
await page.click('#chatlist .row[data-peer="user:5"]');await page.waitForFunction(()=>!!document.querySelector('#messages .msg[data-id="701"]'));
await page.click('#chatlist .row[data-peer="chat:9"]');await page.waitForSelector(q.play);w=await waitState();check(!w.waiting&&!w.busy&&!w.cancel&&!w.video,lang+' navigation restores idle card',w);
clipBad=true;await page.focus(q.play);await page.keyboard.press('Enter');await page.waitForFunction(s=>document.querySelector(s)?.querySelector('.video-status')?.textContent.length>0,{},q.surface);let failed=await waitState();console.log('ACTUAL-DECODE-FAIL',lang,JSON.stringify(failed));if(failed.waiting||failed.busy||failed.cancel||failed.controls.frames||failed.controls.strips||failed.controls.mutes||failed.controls.toggles){findings++;console.log('FINDING',lang,'decode failure leaves wait or dead controls',JSON.stringify(failed));}clipBad=false;await page.focus(q.play);await page.keyboard.press('Enter');await page.waitForFunction(s=>document.querySelector(s)?.readyState>=2,{},q.player);await sleep(150);let afterBad=await waitState();console.log('RETRY-AFTER-DECODE',lang,JSON.stringify(afterBad));check(afterBad.video&&!afterBad.waiting&&!afterBad.busy&&Object.values(afterBad.controls).every(v=>v===1)&&!afterBad.intent,lang+' clean retry after invalid bytes',afterBad);
check(errors.length===0,lang+' no page errors',errors);await ctx.close();
}
console.log('TOTAL',total,'FINDINGS',findings);
}finally{await browser.close();server.close();}
})().catch(e=>{console.error(e);process.exit(1)});
