/* Capture Uno's actual interface for the public website using fictional data. */
const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('puppeteer-core');
const root = path.resolve(__dirname, '../../docs/assets');
const base = process.argv[2] || 'http://127.0.0.1:8665/';
const portrait = 'data:image/webp;base64,' + fs.readFileSync(path.join(__dirname, 'fixtures', 'demo-portraits.webp')).toString('base64');
// The sprite is Patrick Jane, Raylan Givens, then Harvey Specter.
const positions = { 'user:1': 'center center', 'user:2': 'left center', 'user:3': 'right center' };
const demos = [
  { id: 1, title: 'Bilal Meskine', preview: 'The next Uno demo is ready to preview.' },
  { id: 2, title: 'Karim El Yaagoubi', preview: 'Can we test it on a narrow window?' },
  { id: 3, title: 'Hamza Amrani', preview: 'The Arabic layout looks good.' },
  { id: 4, title: 'Youssef Bouziani', preview: 'I found the episode in the Vault.' },
];
const story = [
  ['Karim El Yaagoubi', 'Can you share the steps for the demo?'],
  ['Bilal Meskine', 'Sure. Start with the chat search, then open the sample media channel.'],
  ['Hamza Amrani', 'أضفتُ رسالةً تجريبية لاختبار الواجهة العربية.'],
  ['Youssef Bouziani', 'I found the episode. The Vault grouped both versions together.'],
  ['Bilal Meskine', 'Great. The download can be paused if we need the connection.'],
  ['Karim El Yaagoubi', 'Let’s include that in the walkthrough.'],
  ['Bilal Meskine', 'Agreed. These sample chats will be labeled as demo data.'],
];
const seed = 1731589200;

(async () => {
  const b = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-prefers-reduced-motion'],
    defaultViewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
  });
  const errors = [];
  try {
    async function demo(locale) {
      const p = await b.newPage();
      p.on('pageerror', e => errors.push(String(e)));
      await p.evaluateOnNewDocument((locale, demos, story, seed) => {
        localStorage.setItem('uno-lang', locale);
        // All visible text comes from the public screenshot fixture.
        const fetchStub = window.fetch.bind(window);
        const peers = {};
        for (const contact of demos) {
          peers['user:' + contact.id] = { key: 'user:' + contact.id, kind: 'user', id: contact.id, title: contact.title, photo_id: 0 };
        }
        peers['channel:80'] = { key: 'channel:80', kind: 'channel', id: 80, title: 'Sample Media Library', photo_id: 0 };
        const items = demos.map((contact, i) => ({
          peer: peers['user:' + contact.id],
          dialog: { peer_key: 'user:' + contact.id, pinned: i === 1, unread: i === 2 ? 2 : 0, order_ts: seed - i * 120 },
          last: { text: contact.preview, ts: seed - i * 120 },
        }));
        items.push({
          peer: peers['channel:80'],
          dialog: { peer_key: 'channel:80', unread: 0, order_ts: seed - 900 },
          last: { text: 'Sample episodes · different qualities', ts: seed - 900 },
        });
        window.fetch = async (target, options) => {
          const url = new URL(target, location.href);
          switch (url.pathname) {
            case '/api/state':
              return Response.json({state:'ready', self:{id:1,first_name:'Bilal',last_name:'Meskine',photo_id:0}, configured:true});
            case '/api/dialogs': return Response.json({dialogs:items, peers});
            case '/api/messages': {
              const peer = url.searchParams.get('peer') || 'user:2';
              const messages = story.map(([name, text], i) => ({
                msg_id: 200 + i, ts: seed + i * 180, text, peer_key: peer,
                sender_key: 'user:' + demos.find(x => x.title === name).id, out: name === 'Bilal Meskine',
              }));
              return Response.json({messages, peers, read_outbox:206});
            }
            case '/api/avatar-b64':
            case '/api/avatar': return new Response(null, {status:404});
            default: return fetchStub(target, options);
          }
        };
      }, locale, demos, story, seed);
      await p.goto(new URL('/#peer=user:2', base), {waitUntil:'networkidle2'});
      await p.waitForSelector('.msg[data-id="206"]');
      const names = await p.$eval('#chatlist', el => el.textContent);
      for (const n of demos) if (!names.includes(n.title)) throw new Error('Missing fixture contact: ' + n.title);
      await addPortraits(p);
      return p;
    }
    async function addPortraits(p) {
      await p.evaluate(async (portrait, positions) => {
        const image = new Image();
        image.src = portrait;
        await image.decode();
        for (const [peer, position] of Object.entries(positions)) {
          const avatars = document.querySelectorAll(`[data-avatar="${peer}"]`);
          if (!document.querySelector(`#chatlist [data-avatar="${peer}"]`)) throw new Error('Missing fixture contact avatar ' + peer);
          for (const avatar of avatars) {
            Object.assign(avatar.style, { backgroundImage: 'url(' + portrait + ')', backgroundSize:'300% auto', backgroundRepeat:'no-repeat', backgroundPosition:position, color:'transparent' });
          }
        }
      }, portrait, positions);
    }
    const en = await demo('en');
    await en.screenshot({path:path.join(root, 'demo-chat.webp'),type:'webp',quality:90});
    await en.evaluate(() => openPeer('channel:80'));
    await en.waitForSelector('.msg');
    await en.click('#btn-vault');
    await en.waitForSelector('.vault-series');
    await addPortraits(en);
    await en.screenshot({path:path.join(root, 'demo-vault.webp'),type:'webp',quality:92});
    const ar = await demo('ar');
    if (await ar.$eval('html', el => el.dir) !== 'rtl') throw new Error('Arabic preview is not RTL');
    await ar.screenshot({path:path.join(root, 'demo-arabic.webp'),type:'webp',quality:90});
    if (errors.length) throw new Error(errors.join('\n'));
  } finally { await b.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
