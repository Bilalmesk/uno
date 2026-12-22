const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const url = process.argv[2];
  const route = '/__shell/download-preferences';
  try {
    for (const [lang, width] of [['en', 1000], ['ar', 320]]) {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.setViewport({ width, height: 700 });
      await page.evaluateOnNewDocument((lang, route) => {
        localStorage.setItem('uno-lang', lang);
        const peer = {key:'user:1', kind:'user', id:1, title:'Fixture chat'};
        const scope = 'a'.repeat(32);
        window.requests = [];
        window.fixtures = { data: { supported:true, always_ask:true, custom:false, folder_name:'' }, cancel:true, fail:false };
        window.ipc = { postMessage(raw) {
          const req = JSON.parse(raw);
          const parsed = new URL(req.path, location.href);
          window.requests.push(req);
          const send = (body, status = 200) => queueMicrotask(() => window.__unoReply(req.id, status, body, req.account_scope));
          if (req.path === route) {
            const data = window.fixtures.data;
            const action = req.body?.action;
            if (action && window.fixtures.fail) return send({error:'Uno could not save the download settings.'}, 400);
            if (action === 'ask') data.always_ask = req.body.always_ask;
            if (action === 'choose' && !window.fixtures.cancel) Object.assign(data, {custom:true, folder_name:'Project <b>مواد</b>'});
            if (action === 'reset') Object.assign(data, {custom:false, folder_name:''});
            return send({...data, cancelled:action === 'choose' && window.fixtures.cancel});
          }
          if (parsed.pathname === '/api/accounts/bootstrap') return send({active:'primary',scope, profiles:[{id:'primary',label:'Fixture'}]});
          if (parsed.pathname === '/api/state') return send({state:'ready', self:{id:90}, configured:true});
          if (parsed.pathname === '/api/dialogs') return send({dialogs:[{peer, dialog:{peer_key:peer.key, order_ts:10}}]});
          if (parsed.pathname === '/api/messages') return send({
            messages:[
              {peer_key:peer.key,msg_id:12,ts:100,media_kind:'video',media_json:'{"name":"fixture.webm","size":1000}'},
              {peer_key:peer.key,msg_id:13,ts:101,media_kind:'video',ttl:60},
            ], peers:{[peer.key]:peer},
          });
          if (parsed.pathname === '/api/video/save') return send({ok:true});
          return send({});
        }};
      },lang,route);
      await page.goto(url);
      await page.waitForSelector('#chatlist [data-peer="user:1"]');
      await page.click('#chatlist [data-peer="user:1"]');
      await page.waitForSelector('.msg[data-id="12"] [data-video-save]');
      assert.equal(await page.$('.msg[data-id="13"] [data-video-save]'), null, 'ephemeral video has no save control');
      assert.equal(await page.evaluate(() => requests.some(r => r.path.startsWith('/api/video/save'))), false);
            // Reading view below 900 hides the sidebar and the gear on it: back first.
      if (await page.evaluate(() => {
        const gear = document.querySelector('#btn-settings');
        return !!gear && gear.getBoundingClientRect().width === 0;
      })) {
        await page.click('#chat-back');
        await page.waitForFunction(() => !document.querySelector('#app').classList.contains('reading'));
      }
      await page.click('#btn-settings');
      // No stray Enter: Settings opens with focus on its close button, so an Enter
      // here dismisses the dialog instead of choosing a section.
      assert.equal(await page.evaluate(route => requests.some(r => r.path === route), route), false,
        'opening unrelated settings never sends a native downloads request');
      await page.click('#settings-tab-downloads');
      await page.waitForSelector('#download-preferences', {visible:true});
      assert.equal(await page.$eval('#download-always-ask', e => e.checked), true);
      assert.equal(await page.$eval('#download-folder-name', e => e.textContent),
        lang === 'ar' ? 'التنزيلات / Telegram Desktop' : 'Downloads / Telegram Desktop');
      assert.equal(await page.$eval('#download-reset-folder', e => e.disabled), true);
      assert.equal(await page.$eval('html', e => e.dir), lang === 'ar' ? 'rtl' : 'ltr');
      assert.equal(await page.$eval('#settings .settings-body', e => e.scrollWidth <= e.clientWidth), true);

      const ready = () => page.waitForFunction(() => document.querySelector('#download-preferences').getAttribute('aria-busy') === 'false');
      const press = async (selector, key) => {
        await page.focus(selector);
        await page.keyboard.press(key);
        await ready();
      };
      await press('#download-always-ask','Space');
      assert.equal(await page.$eval('#download-always-ask', e => !e.checked && e === document.activeElement), true);
      await press('#download-choose-folder','Enter');
      assert.equal(await page.$eval('#download-reset-folder', e => e.disabled), true, 'cancelling retains the default');
      await page.evaluate(() => { fixtures.cancel = false; });
      await press('#download-choose-folder','Enter');
      assert.equal(await page.$eval('#download-folder-name', e => e.textContent), 'Project <b>مواد</b>');
      assert.equal(await page.$('#download-folder-name b'), null, 'the native label is text, not markup');
      assert.equal(await page.$eval('#download-reset-folder', e => e.disabled), false);
      await page.evaluate(() => { fixtures.fail = true; });
      await press('#download-always-ask','Space');
      assert.equal(await page.$eval('#download-always-ask', e => e.checked), false, 'a failed setting keeps the last confirmed mode');
      assert.notEqual(await page.$eval('#download-preferences-status', e => e.textContent.trim()), '');
      await page.evaluate(() => { fixtures.fail = false; });
      await press('#download-reset-folder','Enter');
      assert.equal(await page.$eval('#download-reset-folder', e => e.disabled), true);
      assert.equal(await page.$eval('#download-choose-folder', e => e === document.activeElement), true);
      const prefs = await page.evaluate(route => requests.filter(r => r.path === route).map(r => [r.method,r.account_scope,r.body]), route);
      assert.deepEqual(prefs, [
        ['GET','',null],['POST','',{action:'ask',always_ask:false}],['POST','',{action:'choose'}],
        ['POST','',{action:'choose'}],['POST','',{action:'ask',always_ask:true}],['POST','',{action:'reset'}],
      ]);
      assert.equal(await page.evaluate(() => requests.some(r => /\/api\/(video\/save|play)/.test(r.path))), false,
        'settings must not fetch or save any received video');
      await page.keyboard.press('Escape');
      assert.equal(await page.$eval('#btn-settings', e => e === document.activeElement), true);
      // The back-press that reached Settings left the conversation, so go back
      // into it before driving the message's own control.
      if (await page.evaluate(() => !document.querySelector('#app').classList.contains('reading'))) {
        await page.click('#chatlist [data-peer="user:1"]');
        await page.waitForSelector('.msg[data-id="12"] [data-video-save]', { visible: true });
      }
      await press('.msg[data-id="12"] [data-video-save]', 'Enter');
      await page.waitForFunction(() => requests.some(r => r.path === '/api/video/save'));
      const saves = await page.evaluate(() => requests.filter(r=>r.path === '/api/video/save')
        .map(r => [r.account_scope,r.body,!!r.picked_video,!!r.automatic_video]));
      assert.deepEqual(saves, [['a'.repeat(32),{peer:'user:1',msg_id:12,format:'webm'},false,false]],
        'valid explicit Save carries account/chat/message only and never a destination grant');
      assert.deepEqual(errors, []);
      await page.close();
    }
    const standAlone = await browser.newPage();
    await standAlone.goto(url);
    await standAlone.waitForSelector('#btn-settings', {visible:true});
          // Reading view below 900 hides the sidebar and the gear on it: back first.
      if (await standAlone.evaluate(() => {
        const gear = document.querySelector('#btn-settings');
        return !!gear && gear.getBoundingClientRect().width === 0;
      })) {
        await standAlone.click('#chat-back');
        await standAlone.waitForFunction(() => !document.querySelector('#app').classList.contains('reading'));
      }
      await standAlone.click('#btn-settings');
    assert.equal(await standAlone.$eval('#download-preferences', e => e.hidden), true, 'standard HTTP is not a native save environment');
    assert.equal(await standAlone.$eval('#settings-tab-downloads', e => e.hidden), true);
    await standAlone.close();
    console.log('Desktop download preferences: keyboard, RTL, native chooser and cancel/reset, strict scoped save, no unsolicited transfer.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
