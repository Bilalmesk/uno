const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new', args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    for (const [lang, width] of [['en', 1120], ['ar', 540], ['ar', 380]]) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      await page.setViewport({ width, height: 760 });
      await page.evaluateOnNewDocument(lang => localStorage.setItem('uno-lang', lang), lang);
      const peers = Object.fromEntries([
        ['user:7', 'First bot', true], ['user:8', 'Second bot', true],
        ['user:9', 'Ordinary contact', false], ['user:10', 'Fresh bot', true],
      ].map(([key, title, bot]) => [key, { key, title, kind: 'user', bot }]));
      const dialogs = Object.values(peers).map(peer => ({ peer, dialog: { peer_key: peer.key, unread: 0 } }));
      const held = [], reads = [], sends = [], errors = [];
      let mode = 'held', holdReady;
      const waitHold = () => new Promise(resolve => { holdReady = resolve; });
      page.on('pageerror', e => errors.push(e.message));
      await page.setRequestInterception(true);
      page.on('request', request => {
        const u = new URL(request.url()), key = u.searchParams.get('peer');
        const answer = (body, status = 200) => request.respond({ status, contentType: 'application/json', body: JSON.stringify(body) });
        switch (u.pathname) {
          case '/api/dialogs': return answer({ dialogs });
          case '/api/messages': return answer({
            peers: { [key]: peers[key] },
            messages: key === 'user:10' ? [] : [{ peer_key: key, msg_id: 30, text: 'Existing chat', ts: 100 }],
          });
          case '/api/bot/intro': return answer({ intro: { attempt: 'a'.repeat(32), description: 'Fresh' } });
          case '/api/bot/commands': {
            reads.push(key);
            const result = { peer: key, menu: 'commands', commands: [{ command: 'help', description: '<img src=x> بحث' }] };
            if (mode === 'held') { held.push(() => answer(result)); holdReady?.(); return; }
            if (mode === 'empty') return answer({ peer: key, menu: 'web_app', commands: [] });
            if (mode === 'error') return answer({ error: 'DUMMY' }, 503);
            return answer(result);
          }
          case '/api/send':
          case '/api/bot/start':
          case '/api/bot-button':
          case '/api/open-link':
            sends.push(u.pathname);
            return answer({}, 403);
          default: return request.continue();
        }
      });
      await page.goto(process.argv[2] || 'http://127.0.0.1:8901/', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#chatlist [data-peer="user:7"]');
      const open = async key => {
        if (lang === 'en' && await page.$eval('#chatlist', el => !!el.getBoundingClientRect().width)) {
          await page.click('#chatlist [data-peer="' + key + '"]');
        } else await page.evaluate(key => { void openPeer(key); }, key);
        if (key !== 'user:10') await page.waitForFunction(key => state.active === key && !!document.querySelector('.msg[data-id="30"]'), {}, key);
      };
      const waitButton = () => page.waitForSelector('#btn-bot-commands', { visible: true });
      const closed = () => page.$eval('#bot-commands-panel', el => el.hidden);
      await open('user:7');
      await waitButton();
      assert.equal(reads.length, 0, 'opening chat automatically fetched command list');
      let receipt = waitHold();
      await page.click('#btn-bot-commands');
      await receipt;
      await open('user:8');
      assert.ok(await closed());
      await held.shift()();
      await waitButton();
      assert.ok(await closed(), 'held answer opened another chat');
      assert.equal(await page.$eval('#bot-commands-list', el => el.childElementCount), 0);
      mode = 'ok';
      await page.click('#btn-bot-commands');
      await page.waitForSelector('#bot-commands-list button', { visible: true });
      assert.equal(await page.$eval('#bot-commands-list button span', el => el.textContent), '<img src=x> بحث');
      assert.equal(await page.$eval('#bot-commands-list', el => el.querySelectorAll('img').length), 0);
      assert.equal(await page.$eval('#btn-bot-commands', el => el.getAttribute('aria-expanded')), 'true');
      if (lang === 'ar') {
        assert.equal(await page.$eval('#btn-bot-commands', el => el.textContent), 'الأوامر');
        assert.equal(await page.$eval('#bot-commands-title', el => el.textContent), 'أوامر البوت');
      }
      assert.ok(await page.$eval('#bot-commands-panel', el => el.scrollWidth <= el.clientWidth + 2));
      assert.ok(await page.evaluate(() => {
        const hit = selector => {
          const el = document.querySelector(selector), r = el.getBoundingClientRect();
          const node = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return r.width > 8 && r.height > 8 && el.contains(node);
        };
        const pane = document.querySelector('#chat-pane');
        return document.documentElement.scrollWidth <= window.innerWidth + 1 &&
          pane.scrollWidth <= pane.clientWidth + 2 && hit('#composer') && hit('#btn-bot-commands');
      }), 'root/pane overflow or blocked composer/command hit area');
      await page.type('#composer', 'Keep this draft');
      await page.click('#bot-commands-list button');
      assert.equal(await page.$eval('#composer', el => el.value), 'Keep this draft');
      await page.keyboard.press('Escape');
      assert.ok(await closed());
      assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-bot-commands');
      await page.click('#composer');
      await page.keyboard.down('Control');
      await page.keyboard.press('A');
      await page.keyboard.up('Control');
      await page.keyboard.press('Backspace');
      await page.click('#btn-bot-commands');
      await page.waitForSelector('#bot-commands-list button', { visible: true });
      if (width === 380) {
        assert.equal(await page.evaluate(() => document.activeElement.id), 'bot-commands-status');
        await page.keyboard.press('Tab');
        assert.ok(await page.evaluate(() => document.activeElement.matches('#bot-commands-list button')));
        await page.keyboard.press('Enter');
      } else await page.click('#bot-commands-list button');
      assert.equal(await page.$eval('#composer', el => el.value), '/help');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'composer');
      assert.ok(await closed());
      assert.equal(sends.length, 0, 'choosing draft tried to send or launch');
      mode = 'empty';
      await page.click('#btn-bot-commands');
      await page.waitForFunction(() => document.querySelector('#bot-commands-status').textContent.includes(t('No commands are available for this bot.')));
      assert.equal(await page.$eval('#bot-commands-list', el => el.childElementCount), 0);
      await page.click('#bot-commands-close');
      mode = 'error';
      await page.click('#btn-bot-commands');
      await page.waitForFunction(() => document.querySelector('#bot-commands-status').textContent === t('Bot commands are unavailable. Close and reopen to retry.'));
      await page.click('#bot-commands-close');
      mode = 'held';
      receipt = waitHold();
      await page.click('#btn-bot-commands');
      await receipt;
      await page.evaluate(() => {
        const ready = state.status;
        state.status = { state: 'need_phone' };
        renderLogin(state.status);
        state.status = ready;
        renderLogin(ready);
      });
      await held.shift()();
      assert.ok(await closed(), 'same-ID relogin retained old command menu');
      assert.equal(await page.$eval('#btn-bot-commands', el => el.hidden), true, 'same-ID relogin admitted old visit');
      assert.equal(await page.$eval('#bot-commands-list', el => el.childElementCount), 0);
      await open('user:9');
      assert.equal(await page.$eval('#btn-bot-commands', el => el.hidden), true);
      await open('user:10');
      await page.waitForSelector('#bot-start', { visible: true });
      assert.equal(await page.$eval('#btn-bot-commands', el => el.hidden), true);
      assert.equal(sends.length, 0);
      assert.deepEqual(errors, []);
      console.log(lang + '@' + width + ' bot command menu PASS: held scope, text-only, draft, empty/error, same-ID retirement, ordinary/Start');
      await context.close();
    }
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
