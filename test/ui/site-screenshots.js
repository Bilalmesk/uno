/* Capture Uno's actual interface for the public website using fictional data. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('puppeteer-core');
const root = path.resolve(__dirname, '../../docs/assets');
// --check regenerates the pictures and compares them with the ones committed,
// instead of writing them. A picture that has gone stale is then a red run with
// the file named, rather than something a reader has to notice by eye: the
// Vault header gained an "All channels" button and the committed capture did not
// have it for as long as nothing compared the two.
//
// --report runs the same comparison and never fails on a difference: it prints
// every difference with its numbers and says that the verdict is CI's. It exists
// because the committed pictures are the runner's own renders - a capture from
// another machine differs at the glyph edges by 81 to 91 - so a local run cannot
// arbitrate. It is a separate mode rather than an exemption inside --check,
// because an exemption cannot tell a different rasteriser from a button that was
// removed: with one, hiding the real "All channels" button locally produced
// 24,940 pixels at a maximum of 234 and the run passed and called it
// rasterisation. --check stays strict everywhere, and a difference it reports is
// a difference wherever it is run.
const check = process.argv.includes('--check');
const report = !check && process.argv.includes('--report');
if (check && process.argv.includes('--report')) {
  console.error('--check and --report are different questions; pass one');
  process.exit(2);
}
const base = process.argv.slice(2).find((arg) => /^https?:\/\//.test(arg)) || 'http://127.0.0.1:8665/';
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
      p.on('response', report => {
        if (report.status() >= 400) errors.push(report.status() + ' ' + report.url());
      });
      await p.evaluateOnNewDocument(({locale, people, story, seed, avatars, group, vault, account}) => {
        localStorage.setItem('uno-lang', locale);
        const fetchStatic = window.fetch.bind(window);
        const audit = window.demoCaptureAudit = { requests: [], toasts: [] };
        const unexpected = (method, url) => {
          const message = 'Unmodelled demo request: ' + method + ' ' + url.pathname;
          audit.requests.push(message);
          return Response.json({error:message}, {status:501});
        };
        // This fictional library is idle. Do not fall through to a real
        // event stream (or the static server's 404) for a screenshot.
        window.EventSource = class extends EventTarget {
          constructor(target) {
            super();
            const url = new URL(target, location.href);
            if (url.origin !== location.origin || url.pathname !== '/api/events') unexpected('SSE', url);
          }
          close() {}
        };
        new MutationObserver(records => {
          for (const record of records) {
            for (const node of record.addedNodes) {
              if (node instanceof Element && node.matches('#toasts .toast.bad')) audit.toasts.push(node.textContent);
            }
          }
        }).observe(document, {subtree:true, childList:true});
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
          const method = (options?.method || 'GET').toUpperCase();
          if (url.origin !== location.origin) return unexpected(method, url);
          if (url.pathname === '/api/read' && method === 'POST') {
            // Any modelled chat, not only the group and the library: the demo
            // opens a person, and a person's chat is read like any other.
            const receipt = JSON.parse(options.body);
            if (peers[receipt.peer] && receipt.max_id > 0) return Response.json({ok:true});
            return unexpected(method, url);
          }
          // Nobody in this fictional account has posted a story.
          if (url.pathname === '/api/stories') return Response.json({peers:[]});
          // The startup asks for the platform's clock rules on every transport
          // now, so the demo models it: a machine with no rules of its own
          // answers an empty list, which is what a real one does off Windows.
          if (url.pathname === '/api/local-clock') return Response.json([]);
          if (url.pathname.startsWith('/api/') && method !== 'GET') return unexpected(method, url);
          switch (url.pathname) {
            case '/api/about': return Response.json({name:'Uno', version:'dev'});
            case '/api/premium': return Response.json({enabled:false});
            case '/api/state':
              // A normal build reports outgoing_calls, and the profile and chat
              // header draw their call buttons from it. The demo left it out,
              // so every picture the site and the README showed had no call
              // buttons at all - which is how a person came to ask whether they
              // had been forgotten.
              return Response.json({state:'ready', caps:{voice:true, outgoing_calls:true},
                self:{id:90, first_name:'Uno', last_name:'Demo', photo_id:1}, configured:true});
            case '/api/peer-profile': {
              // Every peer the demo models, not only the four people: the page
              // asks for the profile of whatever is open, and answering 501 for
              // a group or the account left the chat list short of its six rows
              // and the capture failing on a check that had nothing to do with
              // this picture.
              const asked = url.searchParams.get('peer') || '';
              const peer = peers[asked];
              if (!peer) return unexpected(method, url);
              const kind = peer.kind === 'chat' ? 'supergroup' : peer.kind;
              return Response.json({peer:asked, kind, live:true, name:peer.title || '',
                username: String(peer.title || '').split(' ')[0].toLowerCase()});
            }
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
              if (url.searchParams.get('peer') !== vault) return unexpected(method, url);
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
              return image ? Response.json({mime:'image/png', data:image.split(',')[1]}) : unexpected(method, url);
            }
            default: return url.pathname.startsWith('/api/') ? unexpected(method, url) : fetchStatic(target, options);
          }
        };
      }, {locale, people, story, seed, avatars, group, vault, account});
      await p.goto(new URL('/#peer=' + group, base), {waitUntil:'networkidle2'});
      await p.waitForSelector('.msg[data-id="204"]');
      await p.waitForFunction(src => {
        const photo = document.querySelector('#btn-me img');
        return photo?.src === src && photo.complete && photo.naturalWidth > 0;
      }, {}, avatars[account]);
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
      // Say what was actually there when the list is not what the picture
      // expects: a bare timeout says nothing about which half failed, and this
      // capture had been failing for reasons nobody could see from the message.
      await page.waitForFunction(() => {
        const rows = [...document.querySelectorAll('#chatlist .row[data-peer]')];
        // Seven, not six: the list draws Saved Messages first from the account's
        // own peer, with the bookmark shape instead of a photo. The demo fixture
        // had never modelled that row, so this capture had been failing on a
        // count that was right about the app and wrong about the fixture.
        return rows.length === 7 && rows.every(row => {
          if (row.querySelector('[data-saved-avatar]')) return true;
          const img = row.querySelector('.avatar img');
          return img?.complete && img.naturalWidth > 0;
        });
      }, {timeout: 15000}).catch(async () => {
        // Say what was actually there. A bare timeout does not say whether the
        // list had five rows, six without pictures, or a different markup
        // altogether, and this capture failed for a while with only the timeout.
        const seen = await page.evaluate(() => [...document.querySelectorAll('#chatlist .row[data-peer]')].map(row => ({
          peer: row.dataset.peer,
          img: !!row.querySelector('.avatar img'),
          done: !!row.querySelector('.avatar img')?.complete,
          w: row.querySelector('.avatar img')?.naturalWidth || 0,
        })));
        console.error('the chat list is not the demo list:', JSON.stringify(seen));
        throw new Error('the chat list did not settle on seven rows with loaded avatars');
      });
      const rows = await page.$$eval('#chatlist .row[data-peer]', nodes => nodes.map(node => ({
        peer: node.dataset.peer, name: node.querySelector('.row-name').textContent,
        src: node.querySelector('.avatar img')?.src || '', saved: !!node.querySelector('[data-saved-avatar]'),
      })));
      assert.equal(new Set(rows.map(row => row.peer)).size, rows.length);
      assert.equal(new Set(rows.map(row => row.name)).size, rows.length);
      // The account's own row is the app's Saved Messages row: its name is the
      // account's, and its face is the bookmark, not a photo. It sorts by its own
      // empty timestamp, so it is found by key rather than by position.
      const saved = rows.filter(row => row.peer === account);
      assert.deepEqual(saved.map(row => ({peer: row.peer, saved: row.saved, src: row.src})),
        [{peer: account, saved: true, src: ''}], 'the account row is not the Saved Messages row');
      assert.ok(saved[0].name, 'the Saved Messages row has no name');
      const contacts = rows.filter(row => row.peer !== account);
      assert.deepEqual(contacts, [
        {peer:group, name:'Uno Demo Group', src:avatars[group], saved:false},
        ...people.map(person => ({peer:person.key, name:person.title, src:avatars[person.key], saved:false})),
        {peer:vault, name:'Sample Media Library', src:avatars[vault], saved:false},
      ]);
    }

    // Arabic is the one script the app's stack leaves to the system: Segoe UI,
    // SF Pro, Inter, Roboto, Helvetica, Arial and generic sans-serif, none of
    // which is an Arabic family, so the glyphs come from whatever the machine
    // happens to have. Two machines then capture two different pictures - 16% of
    // the Arabic capture differed between the author's box and the runner - and a
    // stale-picture gate that has to tolerate that would tolerate a real change.
    //
    // The font is bundled with this harness, not with the app, and is pinned for
    // the capture only, by unicode range so Latin keeps the app's own families.
    // It is served from this fixture's own origin rather than as a data: URL
    // because the page sets `font-src 'self'`: a data: URL is refused before it
    // is used, and a font that silently fails to load leaves the picture stable
    // on one machine and different on the next - the exact bug this guards.
    // Noto Naskh Arabic, SIL Open Font License 1.1.
    const pinArabic = async (page) => {
      const report = await page.evaluate(async () => {
        if (!document.getElementById('capture-arabic-font')) {
          // The app's own value has to be read and written back explicitly: a
          // custom property that references itself is cyclic and becomes invalid,
          // which drops the page to the browser's default font rather than
          // prepending anything. That mistake is why the Arabic text was drawn in
          // DejaVu Sans while the font was loaded and measurable.
          const appFont = getComputedStyle(document.documentElement).getPropertyValue('--font').trim();
          const style = document.createElement('style');
          style.id = 'capture-arabic-font';
          style.textContent = "@font-face{font-family:'Capture Arabic';font-style:normal;font-weight:400;" +
            "src:url('/test/capture-arabic.ttf') format('truetype');" +
            'unicode-range:U+0600-06FF,U+0750-077F,U+08A0-08FF,U+FB50-FDFF,U+FE70-FEFF,U+200C-200F;}' +
            // The app draws its text with var(--font), so overriding the variable
            // once reaches every rule that uses it and survives any re-render. An
            // inline family set on the elements that exist right now does neither:
            // anything drawn afterwards loses it, which is a picture that depends
            // on when it was taken.
            ":root{--font:'Capture Arabic', " + appFont + " !important;}" +
            '';
          document.head.appendChild(style);
        }
        try { await document.fonts.load("16px 'Capture Arabic'", '\u0645\u0631\u062d\u0628\u0627'); } catch {}
        await document.fonts.ready;
        const face = [...document.fonts].find((f) => f.family.replace(/["']/g, '') === 'Capture Arabic');
        const probe = [...document.querySelectorAll('*')].find((el) => {
          if (el.children.length || !/[\u0600-\u06FF]/.test(el.textContent || '')) return false;
          const box = el.getBoundingClientRect();
          return box.width > 0 && box.height > 0;
        });
        if (probe) probe.id = 'capture-arabic-probe';
        const measure = (family) => {
          const span = document.createElement('span');
          span.textContent = '\u0645\u062d\u0645\u062f \u0631\u0633\u0627\u0644\u0629';
          span.style.cssText = 'position:absolute;visibility:hidden;font-size:16px;font-family:' + family;
          document.body.appendChild(span);
          const width = span.getBoundingClientRect().width;
          span.remove();
          return Math.round(width * 100) / 100;
        };
        return {
          state: face ? face.status : 'missing',
          check: document.fonts.check("16px 'Capture Arabic'", '\u0645\u0631\u062d\u0628\u0627'),
          probe: probe ? 'yes' : 'no Arabic text on the page',
          pinnedWidth: measure("'Capture Arabic'"),
          fallbackWidth: measure('sans-serif'),
        };
      });
      assert.equal(report.state, 'loaded', 'the pinned Arabic font did not load - the capture would fall back to the system font');
      assert.equal(report.check, true, 'the pinned Arabic font is not usable for Arabic text');
      // What the machine actually drew with, rather than what a pixel count
      // implies. Chrome reports the platform face behind a node.
      // The pinned face is in play when its metrics differ from the system
      // fallback: if the font were missing, the measured span would fall through
      // to sans-serif and the two widths would agree.
      assert.ok(Math.abs(report.pinnedWidth - report.fallbackWidth) > 0.5,
        `the pinned face is not in play - its metrics match the system fallback (${report.pinnedWidth} vs ${report.fallbackWidth})`);
      if (report.probe === 'yes') {
        const client = await page.createCDPSession();
        try {
          await client.send('DOM.enable');
          await client.send('CSS.enable');
          const { root } = await client.send('DOM.getDocument', { depth: -1 });
          const { nodeId } = await client.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#capture-arabic-probe' });
          const { fonts } = nodeId ? await client.send('CSS.getPlatformFontsForNode', { nodeId }) : { fonts: [] };
          const drawn = fonts.map((f) => `${f.familyName}${f.isCustomFont ? ' (webfont)' : ''} x${f.glyphCount}`).join(', ');
          console.log(`note  Arabic drawn with: ${drawn || 'nothing reported'}; widths pinned ${report.pinnedWidth} vs sans-serif ${report.fallbackWidth}`);
          assert.ok(fonts.some((f) => f.isCustomFont && /Noto Naskh Arabic/.test(f.familyName)),
            'the Arabic on the page is not drawn with the pinned face: ' + (drawn || 'no faces reported'));
        } finally { await client.detach().catch(() => {}); }
      }
    };

    async function capture(page, quality) {
      await pinArabic(page);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const audit = await page.evaluate(() => ({
        ...window.demoCaptureAudit,
        visibleError: document.querySelector('#toasts .toast.bad')?.textContent || '',
      }));
      assert.deepEqual(audit, {requests:[], toasts:[], visibleError:''}, 'Do not capture a failed demo state: ' + JSON.stringify(audit));
      assert.deepEqual(errors, [], 'Fix asset loading or page errors before capturing screenshots.');
      return page.screenshot({type:'webp', quality});
    }

    const english = await openDemo('en');
    // The hero opens a person rather than the group: a person's header is the
    // one that carries the two call icons, and a picture of the group would
    // hide them for the same reason the app does.
    await english.evaluate(peer => openPeer(peer), people[1].key);
    await english.waitForFunction(peer => document.querySelector('#chat-avatar')?.dataset.avatar === peer, {}, people[1].key);
    const chatShot = await capture(english, 90);
    // The profile panel, with the two call buttons the rule draws when the
    // account is settled and the profile is a person's.
    await english.click('#btn-peer-profile');
    await english.waitForSelector('#peer-profile-calls:not([hidden])', { timeout: 8000 });
    const callable = await english.evaluate(() => {
      const voice = document.querySelector('#peer-profile-voice'), video = document.querySelector('#peer-profile-video');
      return !!voice && !!video && !voice.disabled && !video.disabled &&
        getComputedStyle(document.querySelector('#peer-profile-calls')).display !== 'none';
    });
    assert.ok(callable, 'the profile picture must show the voice and video buttons, or it repeats the mistake it exists to fix');
    const profileShot = await capture(english, 92);
    await english.keyboard.press('Escape');
    await english.evaluate(peer => openPeer(peer), vault);
    await english.waitForFunction(peer => document.querySelector('#chat-avatar')?.dataset.avatar === peer, {}, vault);
    await english.click('#btn-vault');
    await english.waitForSelector('.vault-series');
    await checkContacts(english);
    assert.match(await english.$eval('#vault-body', el => el.textContent), /Midnight Express.*3 missing/s);
    const vaultShot = await capture(english, 92);

    const arabic = await openDemo('ar');
    assert.equal(await arabic.$eval('html', el => el.dir), 'rtl');
    const arabicShot = await capture(arabic, 90);
    assert.deepEqual(errors, []);
    // A browser capture is not byte-stable across machines, and it is byte-stable
    // on one. Measured, in this order:
    //
    // Six captures of one head on a development machine differed from their
    // committed twins by up to a maximum channel difference of 36 - the widest
    // was the profile at 25,085 pixels. The same page on the runner and on that
    // machine differs by 81 to 91, which is why the committed pictures are now
    // the runner's own renders, taken from the artifact this job uploads. Two
    // consecutive runs of this job on that commit then produced pictures
    // byte-identical to the committed ones: all four took the equals() fast
    // path, so the run-to-run residual in the environment that checks them is
    // 0 pixels at a maximum of 0.
    //
    // The defect this gate exists for is different in kind: the stale Vault
    // capture that started it differs from the current one in 27,947 pixels at
    // a maximum channel difference of 235, because a button appeared.
    //
    // Re-measured when the tolerance moved: that stale capture, planted over the
    // committed one, reds at 1,295,989 pixels and a maximum channel difference
    // of 248 - the page has moved on since the first measurement, and the defect
    // is larger, not smaller.
    //
    // So the rule is a maximum channel difference, which is what a colour or a
    // shape changing looks like, and a fraction of the picture as a second net
    // for something that moves without changing colour. 24 sits above the
    // measured run-to-run residual (0) with room for a glyph edge to land
    // differently, and fifteen times below the defect (235); 5% sits above the
    // widest noise fraction measured on the development machine (1.9%) and is
    // deliberately not the rule that catches the button, which is only 2.2% of
    // the picture - the maximum is. A byte comparison is still the fast path for
    // identical files.
    const MAX_CHANNEL_DIFF = 24;
    const MAX_CHANGED_FRACTION = 0.05;
    // The comparison is only meaningful where the pictures were made. The
    // committed demos are the runner's own renders - that is what makes them
    // checkable at all, since a capture from another machine differs at the
    // glyph edges by 81 to 91 - so the runner is the only place that can
    // arbitrate a difference. A local run can still regenerate the pictures and
    // look at them, but it cannot say whether the committed ones are wrong.
    //
    // So --check fails on a difference wherever it runs, and --report reports
    // one and says the verdict is CI's. The thresholds are the same in both.
    const CI = Boolean(process.env.CI);
    const compare = async (committed, shot) => {
      if (committed.equals(shot)) return { same: true };
      const probe = await browser.newPage();
      try {
        return await probe.evaluate(async (a, b) => {
          const load = (src) => new Promise((resolve, reject) => {
            const image = new Image();
            image.onload = () => resolve(image);
            image.onerror = reject;
            image.src = src;
          });
          const [one, two] = await Promise.all([load(a), load(b)]);
          // The picture that failed has to reach whoever looks at the build, and
          // the job that runs these shards uploads shots/*.png. So both pictures
          // leave here as PNG, re-encoded from the same decoded pixels that were
          // just compared - not as a second screenshot, which could differ from
          // the one measured.
          const asPng = (image) => {
            const canvas = document.createElement('canvas');
            canvas.width = image.width; canvas.height = image.height;
            canvas.getContext('2d').drawImage(image, 0, 0);
            return canvas.toDataURL('image/png');
          };
          if (one.width !== two.width || one.height !== two.height) {
            return { same: false, resized: true, candidatePng: asPng(two) };
          }
          const canvas = document.createElement('canvas');
          canvas.width = one.width; canvas.height = one.height;
          const context = canvas.getContext('2d', { willReadFrequently: true });
          context.drawImage(one, 0, 0);
          const left = context.getImageData(0, 0, canvas.width, canvas.height).data;
          context.clearRect(0, 0, canvas.width, canvas.height);
          context.drawImage(two, 0, 0);
          const right = context.getImageData(0, 0, canvas.width, canvas.height).data;
          let changed = 0; let max = 0;
          let minX = Infinity; let minY = Infinity; let maxX = -1; let maxY = -1;
          const width = canvas.width;
          for (let i = 0; i < left.length; i += 4) {
            const delta = Math.max(Math.abs(left[i] - right[i]), Math.abs(left[i + 1] - right[i + 1]),
              Math.abs(left[i + 2] - right[i + 2]));
            if (!delta) continue;
            changed++; if (delta > max) max = delta;
            const pixel = i / 4;
            const x = pixel % width; const y = (pixel - x) / width;
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
          }
          return { same: false, resized: false, pixels: left.length / 4, changed, max,
            region: changed ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } : null,
            candidatePng: asPng(two), committedPng: asPng(one) };
        }, 'data:image/webp;base64,' + committed.toString('base64'),
          'data:image/webp;base64,' + shot.toString('base64'));
      } finally { await probe.close(); }
    };

    let stale = 0;
    for (const [name, shot] of [['chat', chatShot], ['profile', profileShot], ['vault', vaultShot], ['arabic', arabicShot]]) {
      const file = path.join(root, 'demo-' + name + '.webp');
      if (!check && !report) { fs.writeFileSync(file, shot); continue; }
      const committed = fs.existsSync(file) ? fs.readFileSync(file) : null;
      if (!committed) {
        // A picture that is not in the tree is a fact about the tree, not a
        // pixel count, and it is wrong in both modes.
        stale++;
        console.error(`FAIL  docs/assets/demo-${name}.webp is not in the tree - ` +
          `capture it with: node test/ui/site-screenshots.js ${base}`);
        continue;
      }
      const result = await compare(committed, shot);
      if (result.same) continue;
      if (result.resized) {
        stale++;
        console.error(`FAIL  docs/assets/demo-${name}.webp is a different size from the page - ` +
          `capture it with: node test/ui/site-screenshots.js ${base}`);
        continue;
      }
      const fraction = result.pixels ? result.changed / result.pixels : 1;
      const overThreshold = result.max > MAX_CHANNEL_DIFF || fraction > MAX_CHANGED_FRACTION;
      const detail = `${result.changed} pixels differ, maximum channel difference ${result.max}` +
        (result.region ? `, changed region x${result.region.x} y${result.region.y} ` +
          `${result.region.w}x${result.region.h}` : '');
      if (!overThreshold) {
        console.log(`note  docs/assets/demo-${name}.webp differs only by re-rasterisation (${detail})`);
        continue;
      }
      if (report) {
        // Reported, not failed, and never called rasterisation: this mode knows
        // the difference is real and does not know whether it is a different
        // renderer or a different page. That is CI's question.
        console.log(`note  docs/assets/demo-${name}.webp differs (${detail}) - reported, not failed. ` +
          `The committed pictures are captured in CI, so a capture here differs by rasterisation; ` +
          `this mode cannot tell that from a page that changed, and CI can.`);
        continue;
      }
      stale++;
      // The picture that failed, and the one it was compared with, go where the
      // build already uploads screenshots: the next person should be able to look
      // at the two images instead of inferring a face from a pixel count. They go
      // as PNG because the shard job that uploads them is a frozen job - its
      // artifact path is shots/*.png and a freeze that moves when it is
      // inconvenient is not a freeze. The PNG is the compared pixels re-encoded,
      // so what is uploaded is exactly what was measured.
      const shotDir = process.env.SHOT_DIR;
      if (shotDir) {
        fs.mkdirSync(shotDir, { recursive: true });
        const writePng = (file, dataUrl) => {
          const base64 = String(dataUrl || '').split(',')[1];
          if (base64) fs.writeFileSync(path.join(shotDir, file), Buffer.from(base64, 'base64'));
        };
        writePng(`demo-${name}-candidate.png`, result.candidatePng);
        writePng(`demo-${name}-committed.png`, result.committedPng);
      }
      const where = result.region ? `, changed region x${result.region.x} y${result.region.y} ` +
        `${result.region.w}x${result.region.h}` : '';
      console.error(`FAIL  docs/assets/demo-${name}.webp does not match the page - regenerate it with: ` +
        `node test/ui/site-screenshots.js ${base}` +
        (result.resized ? ' (the picture changed size)' :
          ` (${result.changed} pixels differ, maximum channel difference ${result.max}${where})`));
    }
    if (check || report) {
      assert.equal(stale, 0, `${stale} committed picture(s) no longer match the page they show`);
      console.log(report
        ? 'The picture comparison ran in report mode; any difference from the committed demos is printed above with its numbers, and the verdict on one is CI\'s.'
        : 'The four committed demos match what the page draws today.');
      return;
    }
    console.log('Captured four demos with unique contacts and matching avatars in English, Arabic, Vault and the profile panel.');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
