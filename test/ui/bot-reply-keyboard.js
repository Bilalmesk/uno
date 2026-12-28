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
      const held = [], reads = [], commands = [], effects = [], errors = [];
      let mode = 'held', holdReady;
      const waitHold = () => new Promise(resolve => { holdReady = resolve; });
      const active = key => ({ peer: key, state: 'active', source: { message_id: 30, date: 100, edit_date: 110 }, rows: [['  بحث <label>  ', 'Help'], ['Second row']] });
      page.on('pageerror', e => errors.push(e.message));
      await page.setRequestInterception(true);
      page.on('request', request => {
        const u = new URL(request.url()), key = u.searchParams.get('peer');
        const answer = (body, status = 200) => request.respond({ status, contentType: 'application/json', body: JSON.stringify(body) });
        switch (u.pathname) {
          case '/api/dialogs': return answer({ dialogs });
          case '/api/messages': return answer({
            peers: { [key]: peers[key] },
            messages: key === 'user:10' ? [] : [
              { peer_key: key, msg_id: 30, text: 'Existing keyboard chat', ts: 100 },
              { peer_key: key, msg_id: 31, text: 'Later ordinary message', ts: 120 },
            ],
          });
          case '/api/bot/intro': return answer({ intro: { attempt: 'a'.repeat(32), description: 'Fresh' } });
          case '/api/bot/commands': {
            commands.push(key);
            return answer({ peer: key, menu: 'commands', commands: [{ command: 'help', description: 'Command' }] });
          }
          case '/api/bot/reply-keyboard': {
            reads.push(key);
            const out = active(key);
            if (mode === 'held') { held.push(() => answer(out)); holdReady?.(); return; }
            if (mode === 'error') return answer({ error: 'DUMMY' }, 503);
            if (mode === 'foreign') return answer({ ...out, peer: 'user:7' });
            if (mode === 'revision') return answer({ ...out, source: { ...out.source, edit_date: 90 } });
            if (mode === 'action') return answer({ ...out, action: 'send' });
            if (mode === 'unknown' || mode === 'absent') return answer({ peer: key, state: mode, rows: [] });
            if (['hidden', 'force_reply', 'unsupported'].includes(mode)) return answer({ peer: key, state: mode, source: out.source, rows: [] });
            return answer(out);
          }
          case '/api/send':
          case '/api/upload':
          case '/api/bot/start':
          case '/api/bot-button':
          case '/api/open-link':
            effects.push(u.pathname);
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
        if (key !== 'user:10') await page.waitForFunction(key => state.active === key && !!document.querySelector('.msg[data-id="31"]'), {}, key);
      };
      const button = '#btn-bot-reply-keyboard', panel = '#bot-reply-keyboard-panel', list = '#bot-reply-keyboard-list', status = '#bot-reply-keyboard-status';
      const waitButton = () => page.waitForSelector(button, { visible: true });
      const closed = () => page.$eval(panel, el => el.hidden);
      const waitStatus = phrase => page.waitForFunction((sel, phrase) => document.querySelector(sel).textContent.includes(t(phrase)), {}, status, phrase);
      const waitRows = () => page.waitForSelector(list + ' button', { visible: true });
      const noRows = () => page.$eval(list, el => el.childElementCount === 0);
      const toggle = async () => {
        if (width === 380) {
          await page.focus(button);
          await page.keyboard.press('Enter');
        } else await page.click(button);
      };
      await open('user:7');
      await waitButton();
      assert.equal(reads.length, 0, 'automatic keyboard read');
      let receipt = waitHold();
      await toggle();
      await receipt;
      await open('user:8');
      assert.ok(await closed());
      await held.shift()();
      await waitButton();
      assert.ok(await closed(), 'held preview opened another chat');
      assert.ok(await noRows());
      mode = 'ok';
      await page.type('#composer', 'Keep this draft');
      await toggle();
      await waitRows();
      assert.equal(await page.$eval(list + ' button', el => el.textContent), '  بحث <label>  ');
      assert.equal(await page.$eval(list, el => el.querySelectorAll('img').length), 0);
      assert.ok(await page.$eval(list, el => [...el.querySelectorAll('button')].every(b => b.disabled)));
      await waitStatus('Preview only. These buttons cannot send messages yet.');
      assert.ok((await page.$eval(status, el => el.textContent)).includes('30'));
      assert.equal(await page.$eval(button, el => el.getAttribute('aria-expanded')), 'true');
      assert.ok(await page.evaluate(() => {
        const pane = document.querySelector('#chat-pane');
        return document.documentElement.scrollWidth <= innerWidth + 2 && pane.scrollWidth <= pane.clientWidth + 2;
      }));
      assert.ok(await page.evaluate(sel => [sel, '#composer', '#btn-bot-commands', '#btn-plus'].every(id => {
        const el = document.querySelector(id), r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return r.width > 0 && r.height > 0 && (hit === el || el.contains(hit));
      }), button));
      if (lang === 'ar') assert.equal(await page.$eval(button, el => el.textContent), 'معاينة لوحة مفاتيح الرد');
      await page.click(list + ' button');
      assert.equal(await page.$eval('#composer', el => el.value), 'Keep this draft');
      assert.equal(effects.length, 0);
      // A separately identified other chat does not invalidate this view.
      await page.evaluate(() => handleEvent('message', { peer_key: 'user:7', message: { peer_key: 'user:7', msg_id: 70, text: 'Other bot', ts: 130 } }));
      assert.equal(await closed(), false);
      // Escape from the focused status restores the disclosure trigger.
      await page.focus(status);
      await page.keyboard.press('Escape');
      assert.ok(await closed());
      assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-bot-reply-keyboard');
      await toggle();
      await waitRows();
      await page.evaluate(() => handleEvent('message', { peer_key: 'user:8', edited: true, message: { peer_key: 'user:8', msg_id: 30, text: 'Edited source', ts: 100, edit_ts: 140 } }));
      assert.ok(await closed(), 'live edit left visible labels');
      assert.ok(await noRows());
      mode = 'held';
      receipt = waitHold();
      await toggle();
      await receipt;
      await page.evaluate(() => handleEvent('message', { peer_key: 'user:8', message: { peer_key: 'user:8', msg_id: 32, text: 'New state', ts: 150 } }));
      await held.shift()();
      assert.ok(await closed(), 'held keyboard survived newer message');
      assert.ok(await noRows());
      mode = 'ok';
      await toggle();
      await waitRows();
      await page.evaluate(() => handleEvent('delete', { peer_key: 'user:8', ids: [30] }));
      assert.ok(await closed(), 'deleted source retained labels');
      assert.ok(await noRows());
      await toggle();
      await waitRows();
      await page.evaluate(() => handleEvent('delete', { ids: [999] }));
      assert.ok(await closed(), 'ambiguous deletion retained labels');

      for (const [next, phrase] of [
        ['hidden', 'The bot hid its reply keyboard.'],
        ['force_reply', 'The bot requested a reply; this action is not supported.'],
        ['unsupported', 'This reply keyboard is not supported.'],
        ['absent', 'No reply keyboard is available.'],
        ['unknown', 'Could not verify the current reply keyboard.'],
        ['foreign', 'Could not verify the current reply keyboard.'],
        ['revision', 'Could not verify the current reply keyboard.'],
        ['action', 'Could not verify the current reply keyboard.'],
        ['error', 'Could not verify the current reply keyboard.'],
      ]) {
        mode = next;
        await toggle();
        await waitStatus(phrase);
        assert.ok(await noRows(), 'nonactive or malformed output showed buttons');
        await page.click('#bot-reply-keyboard-close');
      }
      mode = 'ok';
      await toggle();
      await waitRows();
      await page.click('#btn-bot-commands');
      await page.waitForSelector('#bot-commands-list button', { visible: true });
      assert.ok(await closed(), 'command menu did not close keyboard preview');
      assert.equal(commands.at(-1), 'user:8');
      await page.click('#bot-commands-close');
      await toggle();
      await waitRows();
      await page.evaluate(() => { setAccountSwitchBusy(true); setAccountSwitchBusy(false); });
      assert.ok(await closed(), 'account switch retained labels');
      mode = 'held';
      receipt = waitHold();
      await toggle();
      await receipt;
      await page.evaluate(() => {
        const ready = state.status;
        state.status = { state: 'need_phone' };
        renderLogin(state.status);
        state.status = ready;
        renderLogin(ready);
      });
      await held.shift()();
      assert.ok(await closed(), 'same ID re-login retained stale keyboard');
      assert.ok(await noRows());
      assert.equal(await page.$eval(button, el => el.hidden), true);
      await open('user:9');
      assert.equal(await page.$eval(button, el => el.hidden), true);
      assert.equal(await page.$eval('#btn-plus', el => el.disabled), false);
      await open('user:10');
      await page.waitForSelector('#bot-start', { visible: true });
      assert.equal(await page.$eval(button, el => el.hidden), true);
      assert.equal(effects.length, 0, 'preview attempted send, upload or launch');
      assert.deepEqual(errors, []);
      console.log(lang + '@' + width + ' reply keyboard preview PASS: explicit read-only, geometry, source/revision, event/scope retirement, states, ordinary/Start');
      await context.close();
    }
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
