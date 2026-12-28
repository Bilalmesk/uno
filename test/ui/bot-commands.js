const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

(async () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'uno-bot-command-attachment-'));
  const file = path.join(fixture, 'bot-command-dummy.txt');
  const dummy = 'Uno bot command attachment fixture, not user data.\n';
  fs.writeFileSync(file, dummy);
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
      const held = [], reads = [], sends = [], errors = [], drafts = [];
      let mode = 'held', holdReady;
      const waitHold = () => new Promise(resolve => { holdReady = resolve; });
      page.on('pageerror', e => errors.push(e.message));
      await page.setRequestInterception(true);
      page.on('request', request => {
        const u = new URL(request.url()), key = u.searchParams.get('peer');
        const answer = (body, status = 200) => request.respond({ status, contentType: 'application/json', body: JSON.stringify(body) });
        if (u.pathname.startsWith('/api/upload') || u.pathname.startsWith('/api/large-upload/')) {
          sends.push(u.pathname);
          return answer({}, 403);
        }
        switch (u.pathname) {
          case '/api/draft': drafts.push(request.postData()); return answer({});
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

      // A reply is genuine UI state, not a synthetic mutable assignment. A
      // command cannot silently replace its destination or an attachment.
      if (lang === 'en') {
        await page.hover('.msg[data-id="30"]');
        const reply = '.msg[data-id="30"] .msg-actions [data-act="reply"]';
        await page.waitForSelector(reply, { visible:true });
        await page.click(reply);
        await page.waitForFunction(() => state.replyTo === 30 && !document.querySelector('#reply-bar').hidden);
        await page.click('#bot-commands-list button');
        assert.equal(await page.$eval('#composer', el => el.value), '');
        assert.equal(await page.evaluate(() => state.replyTo), 30);
        await page.click('#reply-cancel');
        await page.waitForFunction(() => state.replyTo === null);
      }

      // Settle the preceding explicit draft clear before counting requests
      // emitted by the staged-file review and the refused command selection.
      await page.waitForFunction(() => pendingDraftSave === null && pendingServerDraft === null && serverDraftQueue.size === 0);
      const mutations = { sends: sends.length, drafts: drafts.length };
      await page.click('#btn-plus');
      const awaitingFile = page.waitForFileChooser();
      await page.click('#btn-attach-file');
      await (await awaitingFile).accept([file]);
      await page.waitForSelector('#attachment-review[open]');
      // Read/hold the actual object produced by the picker; never set
      // pendingAttachment, file, draft, or destination fields ourselves.
      const staged = await page.evaluate(async () => {
        window.__botStaged = pendingAttachment;
        window.__botCommandClicks = [];
        const row = document.querySelector('#bot-commands-list button');
        row.addEventListener('click', event => window.__botCommandClicks.push(event.isTrusted));
        return {
          peer: pendingAttachment.target.peer, name: pendingAttachment.file.name,
          size: pendingAttachment.file.size, bytes: await pendingAttachment.file.text(),
          caption: document.querySelector('#attachment-caption').value,
          draft: document.querySelector('#composer').value,
          visibleName: document.querySelector('#attachment-filename').textContent,
          destination: document.querySelector('#attachment-destination').textContent,
        };
      });
      assert.equal(staged.peer, 'user:8');
      assert.equal(staged.name, 'bot-command-dummy.txt');
      assert.equal(staged.visibleName, staged.name);
      assert.equal(staged.bytes, dummy);
      assert.equal(staged.size, Buffer.byteLength(dummy));
      assert.equal(staged.draft, '');
      assert.equal(staged.caption, '');
      assert.equal(staged.destination, 'Second bot');

      // The modal makes the underlying command inert to trusted pointer
      // input. Click only a safe background point on its geometry, never a
      // point inside the review (which could be the real Send button).
      const safe = await page.evaluate(() => {
        const row = document.querySelector('#bot-commands-list button'), dialog = document.querySelector('#attachment-review');
        const r = row.getBoundingClientRect(), d = dialog.getBoundingClientRect();
        const points = [0.1, 0.5, 0.9].flatMap(x => [0.1, 0.5, 0.9].map(y => [r.x + x*r.width, r.y + y*r.height]));
        for (const [x,y] of points) {
          const hit = document.elementFromPoint(x,y);
          if (row.contains(hit)) throw Error('underlying command is not inert during attachment review');
          if (x >= 0 && x < innerWidth && y >= 0 && y < innerHeight &&
              (x < d.left || x > d.right || y < d.top || y > d.bottom) && hit === dialog) return {x,y};
        }
        return null;
      });
      if (safe) await page.mouse.click(safe.x, safe.y);
      assert.deepEqual(await page.evaluate(() => window.__botCommandClicks), []);
      // This is deliberately NOT a trusted activation: invoke the existing
      // button handler to exercise defense in depth against a stale event.
      await page.evaluate(() => document.querySelector('#bot-commands-list button').click());
      assert.deepEqual(await page.evaluate(() => window.__botCommandClicks), [false]);
      const unchanged = await page.evaluate(async () => ({
        same: pendingAttachment === window.__botStaged,
        peer: pendingAttachment.target.peer, name: pendingAttachment.file.name,
        size: pendingAttachment.file.size, bytes: await pendingAttachment.file.text(),
        caption: document.querySelector('#attachment-caption').value,
        draft: document.querySelector('#composer').value,
        visibleName: document.querySelector('#attachment-filename').textContent,
        destination: document.querySelector('#attachment-destination').textContent,
        open: document.querySelector('#attachment-review').open,
        warning: document.querySelector('#bot-commands-status').textContent,
      }));
      assert.deepEqual(unchanged, { ...staged, same:true, open:true,
        warning: await page.evaluate(() => t('Keep your draft or clear it before choosing a command.')) });
      assert.equal(sends.length, mutations.sends);
      assert.equal(drafts.length, mutations.drafts);
      console.log(lang + '@' + width + ' attachment guard PASS: real chooser, modal pointer ' + (safe ? 'blocked' : 'inert; no safe outside point') + ', synthetic stale click refused, same file/draft/review, zero mutations');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#attachment-review[open]', { hidden:true });
      assert.equal(await page.evaluate(() => pendingAttachment === null), true);
      assert.equal(await page.$eval('#composer', el => el.value), '');
      assert.equal(sends.length, mutations.sends);
      assert.equal(drafts.length, mutations.drafts);
      // A fresh open still permits a normal command in this empty composer.
      if (!(await closed())) await page.click('#btn-bot-commands');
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
  } finally { await browser.close(); fs.rmSync(fixture, { recursive: true, force: true }); }
})().catch(e => { console.error(e); process.exit(1); });
