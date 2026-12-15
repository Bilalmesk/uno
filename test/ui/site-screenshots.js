/* Capture Uno's actual interface for the public website using fictional data. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('puppeteer-core');
const root = path.resolve(__dirname, '../../docs/assets');
const base = process.argv[2] || 'http://127.0.0.1:8665/';
const readFixture = name => 'data:image/webp;base64,' + fs.readFileSync(path.join(__dirname, 'fixtures', name)).toString('base64');
const people = [
  { key: 'user:1', title: 'Bilal Meskine', preview: 'The next Uno demo is ready.' },
  { key: 'user:2', title: 'Karim El Yaagoubi', preview: 'Can we try a narrower window?' },
  { key: 'user:3', title: 'Hamza Amrani', preview: 'The Arabic layout looks good.' },
  { key: 'user:4', title: 'Youssef Bouziani', preview: 'I found the episode in the Vault.' },
];
const group = 'chat:70';
const vault = 'channel:80';
const account = 'user:90';
const story = [
  ['user:2', 'Can you share the steps for the demo?'],
  ['user:1', 'Start with chat search, then open the sample media channel.'],
  ['user:3', 'أضفتُ رسالةً تجريبية لاختبار الواجهة العربية.'],
  ['user:4', 'The Vault grouped both versions of the episode together.'],
  [account, 'Perfect. Let’s include that in the walkthrough.'],
];
const seed = 1731589200;

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-prefers-reduced-motion'],
    defaultViewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
  });
  const errors = [];
  try {
    const assetPage = await browser.newPage();
    const avatars = await assetPage.evaluate(async (sprite, fourth, brand) => {
      async function decode(url) {
        const image = new Image();
        image.src = url;
        await image.decode();
        return image;
      }
      const [portraits, extra] = await Promise.all([decode(sprite), decode(fourth)]);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 192;
      const ctx = canvas.getContext('2d');
      const out = {};
      // The portrait sprite is Patrick Jane, Raylan Givens, then Harvey Specter.
      for (const [key, index] of Object.entries({'user:1':1, 'user:2':0, 'user:3':2})) {
        const tile = portraits.width / 3;
        ctx.drawImage(portraits, index * tile, 0, tile, portraits.height, 0, 0, 192, 192);
        out[key] = canvas.toDataURL('image/png');
      }
      ctx.drawImage(extra, 0, 0, 192, 192);
      out['user:4'] = canvas.toDataURL('image/png');
      out['user:90'] = brand;
      for (const [key, color, glyph] of [['chat:70','#355e8a','✦'], ['channel:80','#5c467f','▶']]) {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 192, 192);
        ctx.fillStyle = '#fff';
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'center';
        ctx.font = '96px sans-serif';
        ctx.fillText(glyph, 96, 102);
        out[key] = canvas.toDataURL('image/png');
      }
      return out;
    }, readFixture('demo-portraits.webp'), readFixture('demo-youssef.webp'), 'data:image/png;base64,' + fs.readFileSync(path.join(root, 'uno-64.png')).toString('base64'));
    await assetPage.close();

    async function openDemo(locale) {
      const p = await browser.newPage();
      p.on('pageerror', e => errors.push(String(e)));
      await p.evaluateOnNewDocument(({locale, people, story, seed, avatars, group, vault, account}) => {
        localStorage.setItem('uno-lang', locale);
        const fetchStub = window.fetch.bind(window);
        const peers = {};
        for (const contact of people) {
          peers[contact.key] = { key: contact.key, kind: 'user', id: Number(contact.key.split(':')[1]), title: contact.title, photo_id: 1 };
        }
        peers[group] = { key: group, kind: 'chat', id: 70, title: 'Uno Demo Group', photo_id: 1 };
        peers[vault] = { key: vault, kind: 'channel', id: 80, title: 'Sample Media Library', photo_id: 1 };
        peers[account] = { key: account, kind: 'user', id: 90, title: 'Uno Demo', photo_id: 1 };
        const rows = [
          { key: group, preview: 'The Uno walkthrough', pinned: true },
          ...people,
          { key: vault, preview: 'Sample episodes · different qualities' },
        ];
        const items = rows.map(({key, preview, pinned}, i) => ({
          peer: peers[key],
          dialog: { peer_key: key, pinned: !!pinned, unread: key === 'user:3' ? 2 : 0, order_ts: seed - i * 120 },
          last: { text: preview, ts: seed - i * 120 },
        }));
        window.fetch = async (target, options) => {
          const url = new URL(target, location.href);
          switch (url.pathname) {
            case '/api/state':
              return Response.json({state:'ready', self:{id:90, first_name:'Uno', last_name:'Demo', photo_id:1}, configured:true});
            case '/api/dialogs': return Response.json({dialogs:items, peers});
            case '/api/messages': {
              const peer = url.searchParams.get('peer') || group;
              const lines = peer === group ? story : [[peer, peer === vault ? 'Sample episodes and available qualities.' : 'This is a sample conversation.']];
              const messages = lines.map(([sender, text], i) => ({
                msg_id: 200 + i, ts: seed + i * 180, text, peer_key: peer,
                sender_key: sender, out: sender === account,
              }));
              return Response.json({messages, peers, read_outbox:204});
            }
            case '/api/vault':
              if (url.searchParams.get('peer') !== vault) return new Response(null, {status:404});
              return Response.json({
                scan:{complete:true,watermark_id:871},
                series:[
                  {key:'midnight-express',title:'Midnight Express',year:2026,seasons:[
                    {season:1,missing:[3],episodes:[
                      {episode:1,quality:'1080p',msg_id:861},
                      {episode:2,quality:'1080p',msg_id:863},
                      {episode:2,quality:'720p',msg_id:864},
                      {episode:4,quality:'1080p',msg_id:871},
                    ]},
                  ]},
                ],
              });
            case '/api/downloads': return Response.json({jobs:[]});
            case '/api/avatar-b64': {
              const image = avatars[url.searchParams.get('peer')];
              return image ? Response.json({mime:'image/png', data:image.split(',')[1]}) : new Response(null, {status:404});
            }
            default: return fetchStub(target, options);
          }
        };
      }, {locale, people, story, seed, avatars, group, vault, account});
      await p.goto(new URL('/#peer=' + group, base), {waitUntil:'networkidle2'});
      await p.waitForSelector('.msg[data-id="204"]');
      // Older builds use initials for the account button; the signed-in demo
      // account uses the Uno mark. This never modifies a working installation.
      await p.evaluate(src => {
        const rail = document.querySelector('#btn-me');
        if (rail.querySelector('img')) return;
        const photo = new Image();
        photo.alt = '';
        photo.src = src;
        Object.assign(photo.style, {width:'100%', height:'100%', borderRadius:'50%', objectFit:'cover', display:'block'});
        rail.replaceChildren(photo);
      }, avatars[account]);
      await checkContacts(p);
      const actual = await p.$$eval('.msg .avatar', nodes => nodes.map(node => ({
        peer: node.dataset.avatar, name: node.closest('.msg').querySelector('.sender')?.textContent,
        src: node.querySelector('img')?.src,
      })));
      const expected = story.filter(([peer]) => peer !== account).map(([peer]) => ({
        peer, name: people.find(person => person.key === peer).title, src: avatars[peer],
      }));
      assert.deepEqual(actual, expected, 'Each incoming group message must show the avatar and name for its real demo sender.');
      return p;
    }

    async function checkContacts(page) {
      await page.waitForFunction(() => {
        const rows = [...document.querySelectorAll('#chatlist .row[data-peer]')];
        return rows.length === 6 && rows.every(row => {
          const img = row.querySelector('.avatar img');
          return img?.complete && img.naturalWidth > 0;
        });
      });
      const rows = await page.$$eval('#chatlist .row[data-peer]', nodes => nodes.map(node => ({
        peer: node.dataset.peer, name: node.querySelector('.row-name').textContent, src: node.querySelector('.avatar img').src,
      })));
      assert.equal(new Set(rows.map(row => row.peer)).size, rows.length);
      assert.equal(new Set(rows.map(row => row.name)).size, rows.length);
      assert.deepEqual(rows, [
        {peer:group, name:'Uno Demo Group', src:avatars[group]},
        ...people.map(person => ({peer:person.key, name:person.title, src:avatars[person.key]})),
        {peer:vault, name:'Sample Media Library', src:avatars[vault]},
      ]);
    }

    const english = await openDemo('en');
    await english.screenshot({path:path.join(root, 'demo-chat.webp'), type:'webp', quality:90});
    await english.evaluate(peer => openPeer(peer), vault);
    await english.waitForFunction(peer => document.querySelector('#chat-avatar')?.dataset.avatar === peer, {}, vault);
    await english.click('#btn-vault');
    await english.waitForSelector('.vault-series');
    await checkContacts(english);
    await english.screenshot({path:path.join(root, 'demo-vault.webp'), type:'webp', quality:92});

    const arabic = await openDemo('ar');
    assert.equal(await arabic.$eval('html', el => el.dir), 'rtl');
    await arabic.screenshot({path:path.join(root, 'demo-arabic.webp'), type:'webp', quality:90});
    assert.deepEqual(errors, []);
    console.log('Captured three demos with unique contacts and matching avatars in English, Arabic, and Vault.');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
