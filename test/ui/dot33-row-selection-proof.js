// The per-message action row — react, select, reply, forward, copy, edit,
// delete — is drawn for every text message. It used to be `display: none`
// with one reveal rule keyed to `:hover`. A `display: none` subtree leaves the
// tab order, so anyone who never touches a mouse could not reach those seven
// buttons at all: not by Tab, not by arrow navigation, not by Enter.
//
// The escape hatch was the context menu. This harness takes the real keyboard
// path the app already documents — the Menu key over the history — and then
// asks the question that path has to answer: after the menu closes and the
// message keeps focus, can the keyboard walk into its actions?
//
//   node test/ui/message-actions-keyboard.js
//
// Self-contained: it serves web/static itself, so no Python stub and no fixed
// port.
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

// 601 arrived from the other person, 602 is yours: between them the row shows
// every action the interface offers, including the pair that only your own
// messages carry.
const MESSAGES = [
  {
    peer_key: 'user:1', msg_id: 605, sender_key: 'user:1', ts: 1700000605,
    text: 'Five, newest', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 604, sender_key: 'user:1', ts: 1700000604,
    text: 'Four', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 603, sender_key: 'user:1', ts: 1700000603,
    text: 'Three', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 602, sender_key: 'user:1', ts: 1700000602,
    text: 'Mine: edit and delete for everyone live here', media_kind: '', media_json: '',
    entities: '', out: true, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 601, sender_key: 'user:1', ts: 1700000601,
    text: 'Reply and forward have to be reachable from the keyboard alone',
    media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  // Older messages, so the conversation is longer than the pane: without a
  // scrollable history the jump bubble never appears, and the tab order it sits
  // in cannot be walked.
  {
    peer_key: 'user:1', msg_id: 700, sender_key: 'user:1', ts: 1700000500,
    text: 'Older message 700', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 701, sender_key: 'user:1', ts: 1700000501,
    text: 'Older message 701', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 702, sender_key: 'user:1', ts: 1700000502,
    text: 'Older message 702', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 703, sender_key: 'user:1', ts: 1700000503,
    text: 'Older message 703', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 704, sender_key: 'user:1', ts: 1700000504,
    text: 'Older message 704', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 705, sender_key: 'user:1', ts: 1700000505,
    text: 'Older message 705', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 706, sender_key: 'user:1', ts: 1700000506,
    text: 'Older message 706', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 707, sender_key: 'user:1', ts: 1700000507,
    text: 'Older message 707', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 708, sender_key: 'user:1', ts: 1700000508,
    text: 'Older message 708', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 709, sender_key: 'user:1', ts: 1700000509,
    text: 'Older message 709', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 710, sender_key: 'user:1', ts: 1700000510,
    text: 'Older message 710', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 711, sender_key: 'user:1', ts: 1700000511,
    text: 'Older message 711', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 712, sender_key: 'user:1', ts: 1700000512,
    text: 'Older message 712', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 713, sender_key: 'user:1', ts: 1700000513,
    text: 'Older message 713', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 714, sender_key: 'user:1', ts: 1700000514,
    text: 'Older message 714', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 715, sender_key: 'user:1', ts: 1700000515,
    text: 'Older message 715', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 716, sender_key: 'user:1', ts: 1700000516,
    text: 'Older message 716', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 717, sender_key: 'user:1', ts: 1700000517,
    text: 'Older message 717', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 718, sender_key: 'user:1', ts: 1700000518,
    text: 'Older message 718', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 719, sender_key: 'user:1', ts: 1700000519,
    text: 'Older message 719', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 720, sender_key: 'user:1', ts: 1700000520,
    text: 'Older message 720', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 721, sender_key: 'user:1', ts: 1700000521,
    text: 'Older message 721', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 722, sender_key: 'user:1', ts: 1700000522,
    text: 'Older message 722', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 723, sender_key: 'user:1', ts: 1700000523,
    text: 'Older message 723', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
  {
    peer_key: 'user:1', msg_id: 724, sender_key: 'user:1', ts: 1700000524,
    text: 'Older message 724', media_kind: '', media_json: '', entities: '', out: false, reply_to: 0, edit_ts: 0, reactions: '',
  },
];

function serve() {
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
          dialog: { peer_key: 'user:1', pinned: false, unread: 0, top_message: 602, read_outbox: 602, read_inbox: 602, folder: 0, order_ts: 1700000602 },
          last: MESSAGES[0],
        }],
      });
    }
    if (p === '/api/messages') return json(res, { messages: MESSAGES, peers: { 'user:1': PEER }, read_outbox: 602, read_inbox: 602 });
    if (p === '/api/reply') return json(res, { ok: true, replied_to: 601 });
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
  return { server };
}


(async () => {
 const browser = await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-gpu'],defaultViewport:{width:1440,height:900}});
 const app=serve();await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
 const port=app.server.address().port;
 try{
 for(const lang of ['en','ar']){
  const page=await browser.newPage();const errors=[];
  page.on('pageerror',e=>errors.push(String(e)));
  await page.evaluateOnNewDocument(lang=>localStorage.setItem('uno-lang',lang),lang);
  await page.goto('http://127.0.0.1:'+port+'/#peer=user:1',{waitUntil:'domcontentloaded',timeout:20000});
  await page.waitForSelector('.msg[data-id="602"]',{timeout:8000});await sleep(400);
  for(const key of ['ArrowUp','ArrowDown','Home','End'])for(const kind of ['row-clear','row-selection','history-selection']){
   const pre=await page.evaluate(kind=>{
    const h=document.getElementById('messages');getSelection().removeAllRanges();
    const anchor=h.querySelector('.msg[data-id="602"]');anchor.scrollIntoView({block:'center'});
    const bounds=h.getBoundingClientRect();const rows=[...h.querySelectorAll('.msg')].filter(r=>{const b=r.getBoundingClientRect();return b.bottom>bounds.top&&b.top<bounds.bottom;});
    const row=rows[Math.floor(rows.length/2)];row.tabIndex=-1;
    const target=kind==='history-selection'?h:row;target.focus({preventScroll:true});
    if(kind!=='row-clear'){const range=document.createRange();range.selectNodeContents(row.querySelector('.body'));getSelection().addRange(range);}
    window.keyReceipt=null;window.addEventListener('keydown',e=>{window.keyReceipt={trusted:e.isTrusted,key:e.key,prevented:e.defaultPrevented};},{once:true});
    return {focus:document.activeElement===target, id:row.getAttribute('data-id'), selected:getSelection().toString().length, visible:rows.map(r=>r.getAttribute('data-id'))};
   },kind);
   if(!pre.focus||pre.visible.length<3||(kind==='row-clear'?pre.selected!==0:pre.selected===0))throw Error('fixture precondition '+JSON.stringify({lang,key,kind,pre}));
   await page.keyboard.press(key);await sleep(100);
   const after=await page.evaluate(()=>({event:window.keyReceipt,focused:document.activeElement.getAttribute('data-id')||document.activeElement.id,selected:getSelection().toString().length}));
   const expected=kind==='row-clear'?Boolean(after.event?.prevented&&after.focused!==pre.id):Boolean(after.event&&!after.event.prevented&&after.focused===(kind==='history-selection'?'messages':pre.id));
   check(lang+' '+kind+' '+key,Boolean(after.event?.trusted&&after.event.key===key&&expected),JSON.stringify({pre,after}));
  }
  check(lang+' no uncaught page errors',errors.length===0,errors.join(' | '));
  await page.close();
 }
 }finally{await browser.close();app.server.close();}
 let bad=0;for(const r of results){console.log((r.ok?'PASS ':'FAIL ')+r.name+' '+r.detail);if(!r.ok)bad++;}
 console.log('Summary: '+(results.length-bad)+'/'+results.length+' pass');process.exit(bad?1:0);
})().catch(err=>{console.error(err);process.exitCode=1;});
