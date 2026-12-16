const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    defaultViewport: { width: 1100, height: 780 },
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const extra = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const pending = 'cccccccccccccccccccccccccccccccc';
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.evaluateOnNewDocument((extra, pending) => {
      const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+rY0cAAAAASUVORK5CYII=';
      window.fixtureSwitch = { bootstraps: [], switches: [], holdBootstrap: false, holdSwitch: false, avatarPeers: [] };
      const key = () => sessionStorage.fixtureActive || 'primary';
      const scope = () => key() === 'primary' ? 'a'.repeat(32) : key() === extra ? 'b'.repeat(32) : 'c'.repeat(32);
      const profile = () => key() === 'primary' ? 'First Account' : 'Second <Account>';
      const chats = () => [{
        peer: { key: 'user:7', kind: 'user', title: key() === 'primary' ? 'Private in First' : 'Private in Second' },
        dialog: { peer_key: 'user:7', order_ts: 4, unread: 0 },
      }];
      const readRequests = [];
      const histories = [];
      window.fixtureReads = readRequests;
      window.fixtureHistories = histories;
      window.ipc = { postMessage(raw) {
        const req = JSON.parse(raw);
        const { id, path, account_scope: view } = req;
        const reply = (status, body, scopeForReply = view) => {
          queueMicrotask(() => window.__unoReply(id, status, body, scopeForReply));
        };
        if (path === '/api/accounts/bootstrap') {
          const result = {
            active: key(), scope: scope(),
            profiles: [
              { id: 'primary', label: 'First Account' }, { id: extra, label: 'Second <Account>' },
              ...(sessionStorage.fixtureAdded ? [{ id: pending }] : []),
            ],
          };
          if (window.fixtureSwitch.holdBootstrap) {
            window.fixtureSwitch.bootstraps.push(patch => reply(200, {...result, ...patch}));
            return;
          }
          return reply(200, result);
        }
        if (view !== scope()) return reply(409, { error: 'stale profile' });
        if (path === '/api/accounts/select') {
          const accept = () => {
            if (req.body.add) sessionStorage.fixtureAdded = '1';
            sessionStorage.fixtureActive = req.body.add ? pending : req.body.id;
            return reply(200, { reload: true });
          };
          if (window.fixtureSwitch.holdSwitch) {
            window.fixtureSwitch.switches.push((status, body) => status === 200 ? accept() : reply(status, body));
            return;
          }
          return accept();
        }
        if (path === '/api/state') {
          if (key() === pending) return reply(200, { state: 'unconfigured', configured: false });
          // A completion from a previous profile must not win this request.
          reply(200, { state: 'unconfigured', configured: false }, '0'.repeat(32));
          return reply(200, {
            state: 'ready', configured: true, device_name: 'Fixture desktop',
            self: { id: key() === 'primary' ? 30 : 31, first_name: profile(), username: key() === 'primary' ? 'first_fixture' : 'second_fixture' },
          });
        }
        if (path === '/api/dialogs') return reply(200, { dialogs: chats() });
        if (path.startsWith('/api/messages')) {
          const peer = new URL(path, location.href).searchParams.get('peer');
          histories.push({ peer, scope: view });
          return reply(200, { messages: [{ peer_key: peer, msg_id: 1, ts: 10, text: 'message for ' + profile() }] });
        }
        if (path === '/api/read') readRequests.push(req.body);
        if (path.startsWith('/api/avatar')) {
          const peer = new URL(path, location.href).searchParams.get('peer');
          window.fixtureSwitch.avatarPeers.push(peer);
          if (peer === 'user:30') return reply(200, {mime:'image/png', data:pixel});
          return reply(404, {error:'no fixture photo'});
        }
        return reply(200, {});
      } };
    }, extra, pending);

    await page.goto(process.argv[2] || 'http://127.0.0.1:8901/', { waitUntil: 'networkidle2' });
    await page.waitForSelector('#chatlist [data-peer="user:7"]');
    const title = () => page.$eval('.row-name', (el) => el.textContent);
    assert.equal(await title(), 'Private in First');

    await page.click('#chatlist [data-peer="user:7"]');
    await page.waitForSelector('.msg');
    await page.type('#composer', 'Draft only for first account');
    await page.waitForSelector('#btn-me img');
    await page.focus('#btn-me');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#account-switcher[open]');
    assert.equal(await page.$eval('#account-switch-rows [aria-current="true"]', (el) => el.dataset.profile), 'primary');
    assert.equal(await page.$eval('#account-switch-rows [aria-current="true"]', el => el.tagName), 'DIV', 'current account is not a no-op button');
    assert.equal(await page.$eval('#account-switch-close', el => el === document.activeElement), true);
    assert.equal(await page.$eval('#btn-me', el => el.getAttribute('aria-expanded')), 'true');
    assert.match(await page.$eval('[aria-current="true"] .account-switch-detail', el => el.textContent), /@first_fixture/);
    assert.ok(await page.$('[data-profile="primary"] img'), 'active card shows the same portrait as the launcher');
    assert.equal(await page.$('[data-profile="' + extra + '"] img'), null, 'never fetches another profile portrait');
    assert.ok((await page.evaluate(() => window.fixtureSwitch.avatarPeers)).every(peer => ['user:30', 'user:7'].includes(peer)));
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.profile), extra);
    await page.keyboard.press('Escape');
    assert.equal(await page.$$('#account-switcher[open]').then((els) => els.length), 0);
    assert.equal(await page.$eval('#btn-me', el => el === document.activeElement && el.getAttribute('aria-expanded') === 'false'), true);
    assert.equal(await page.$eval('#account-switch-rows', el => el.textContent), '', 'closing removes account names/photos from the modal');

    const holdBootstrap = value => page.evaluate(value => {window.fixtureSwitch.holdBootstrap = value;}, value);
    const releaseBootstrap = patch => page.evaluate(patch => window.fixtureSwitch.bootstraps.shift()(patch), patch);
    await holdBootstrap(true);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.fixtureSwitch.bootstraps.length === 1);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.fixtureSwitch.bootstraps.length === 2);
    await page.keyboard.press('Tab');
    await releaseBootstrap({profiles:[{id:'primary'}, {id:extra,label:'OLD-HIDDEN-LABEL'}]});
    assert.doesNotMatch(await page.$eval('#account-switcher', el => el.textContent), /OLD-HIDDEN-LABEL/);
    await releaseBootstrap({profiles:[{id:'primary'}, {id:extra,label:'Second refreshed'}, {id:pending,label:'Third account'}]});
    await page.waitForFunction(() => document.querySelector('#account-switch-rows').textContent.includes('Second refreshed'));
    assert.equal(await page.evaluate(() => document.activeElement.dataset.profile), extra);
    await page.keyboard.press('End');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.profile), pending);
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.profile), extra);
    await page.evaluate(() => {window.fixtureSwitch.holdSwitch = true;});
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.fixtureSwitch.switches.length === 1);
    assert.match(await page.$eval('#account-switch-status', el => el.textContent), /Switching account/);
    assert.equal(await page.$eval('#account-switch-status', el => el === document.activeElement), true);
    assert.match(await page.$eval('#account-switch-status', el => el.textContent), /Closing this menu does not cancel/);
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'account-switch-close', 'Close remains reachable with keyboard during the native selection');
    await page.keyboard.press('Escape');
    assert.equal(await page.$('#account-switcher[open]'), null, 'Escape dismisses rather than traps the user');
    assert.equal(await page.$eval('#btn-me', el => el === document.activeElement && el.getAttribute('aria-busy') === 'true'), true);
    await page.keyboard.press('Enter');
    assert.match(await page.$eval('#account-switch-status', el => el.textContent), /Switching account/);
    assert.equal(await page.$eval('#account-switch-add', el => el.disabled), true);
    assert.equal(await page.evaluate(() => window.fixtureSwitch.bootstraps.length), 0, 'a pending reopen does not bootstrap a stale scope');
    assert.equal(await page.evaluate(() => window.fixtureSwitch.switches.length), 1);
    await page.evaluate(() => window.fixtureSwitch.switches.shift()(500, {error:'PRIVATE-SHELL-DETAIL'}));
    await page.waitForFunction(() => !document.querySelector('#account-switch-add').disabled);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'account-switch-close', 'the old response must not focus a control in the reopened menu');
    assert.match(await page.$eval('#account-switch-status', el => el.textContent), /Try again/);
    assert.doesNotMatch(await page.$eval('#account-switcher', el => el.textContent), /PRIVATE-SHELL-DETAIL/);

    await page.focus('#account-switch-add');
    await page.keyboard.press('Space');
    assert.match(await page.$eval('#account-switch-status', el => el.textContent), /Preparing a new account/);
    await page.evaluate(() => window.fixtureSwitch.switches.shift()(502, {error:'UNCERTAIN-PRIVATE-DETAIL'}));
    await page.waitForFunction(() => document.activeElement.id === 'account-switch-close');
    assert.equal(await page.$eval('#account-switch-add', el => el.disabled), true);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Enter');
    assert.equal(await page.$eval('#account-switch-add', el => el.disabled), true, 'do not duplicate an uncertain add before reading native state');
    await releaseBootstrap({active:pending,scope:'c'.repeat(32),profiles:[{id:pending,label:'CROSS-ACCOUNT-NAME'}]});
    assert.doesNotMatch(await page.$eval('#account-switcher', el => el.textContent), /CROSS-ACCOUNT-NAME/);
    assert.equal(await page.$eval('#account-switch-add', el => el.disabled), true);
    assert.match(await page.$eval('#account-switch-status', el => el.textContent), /Reopen Uno/);
    await page.keyboard.press('Escape');
    await page.evaluate(() => {window.fixtureSwitch.holdSwitch = false;});
    await holdBootstrap(false);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.querySelector('#account-switch-add').disabled);
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval('#btn-settings', (el) => el.textContent.trim()), 'Settings');
    await page.click('#btn-me');
    assert.equal(await page.$eval('#account-switch-settings span:last-child', (el) => el.textContent.trim()), 'Account settings');
    await page.focus('#account-switch-settings');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#settings[open]');
    assert.equal(await page.$$('#account-switcher[open]').then((els) => els.length), 0);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'settings-tab-account');
    const accountText = () => page.$eval('#account', (el) => el.textContent.replace(/\s+/g, ' ').trim());
    assert.match(await accountText(), /Username\s*@first_fixture/);
    assert.match(await accountText(), /Device name\s*Fixture desktop/);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-me');
    assert.equal(await page.$eval('#composer', (el) => el.value), 'Draft only for first account');
    const openSaved = async (peer, scope) => {
      assert.equal(await page.$(`#chatlist [data-peer="${peer}"]`), null, 'fixture must start without a Saved Messages row');
      await page.click('#btn-me');
      await page.click('#account-switch-saved');
      await page.waitForFunction(() => document.querySelector('#chat-title').textContent === 'Saved Messages');
      await page.waitForFunction((peer, scope) =>
        window.fixtureHistories.some(x => x.peer === peer && x.scope === scope), {}, peer, scope);
    };
    await openSaved('user:30', 'a'.repeat(32));

    // An ignored chat click during account selection must not acknowledge an alert.
    await page.evaluate(() => {
      const message = { peer_key: 'user:7', msg_id: 2, ts: 20, text: 'New in first account', out: false };
      window.__unoEvent('message', {peer_key: message.peer_key, message}, 'a'.repeat(32));
      window.fixtureSwitch.holdSwitch = true;
    });
    const hasAlert = () => page.$eval('#notif-count', el => !el.hidden && el.textContent === '1');
    assert.ok(await hasAlert(), 'incoming alert is visible before selecting another account');
    await page.click('#btn-me');
    await page.click('[data-profile="' + extra + '"]');
    await page.waitForFunction(() => window.fixtureSwitch.switches.length === 1);
    await page.click('#account-switch-close');
    await page.click('#chatlist [data-peer="user:7"]');
    assert.equal(await page.$eval('#chat-title', el => el.textContent), 'Saved Messages');
    assert.ok(await hasAlert(), 'denied navigation preserves the unread alert');
    await page.evaluate(() => window.fixtureSwitch.switches.shift()(500, {error:'Selection declined'}));
    await page.waitForFunction(() => document.querySelector('#btn-me').getAttribute('aria-busy') !== 'true');
    await page.click('#chatlist [data-peer="user:7"]');
    await page.waitForFunction(() => document.querySelector('#composer').value === 'Draft only for first account');
    assert.equal(await page.$eval('#notif-count', el => el.hidden), true, 'opening the chat retires its alert');
    await page.click('#btn-me');
    assert.equal(await page.$eval('[data-profile="' + extra + '"] .account-switch-label', (el) => el.textContent), 'Second <Account>');
    await page.evaluate(() => {window.fixtureSwitch.holdSwitch = true;});
    await page.click('[data-profile="' + extra + '"]');
    await page.waitForFunction(() => window.fixtureSwitch.switches.length === 1);
    await page.click('#account-switch-close');
    assert.equal(await page.$('#account-switcher[open]'), null);
    await page.type('#composer', ', edited while switching');
    await Promise.all([
      page.waitForNavigation({waitUntil:'networkidle2'}),
      page.evaluate(() => window.fixtureSwitch.switches.shift()(200)),
    ]);
    await page.waitForSelector('#chatlist [data-peer="user:7"]');
    assert.equal(await title(), 'Private in Second', 'confirmed native selection reloads even after dismissing its menu');
    await page.click('#btn-me');
    await page.click('#account-switch-settings');
    await page.waitForSelector('#settings[open]');
    assert.match(await accountText(), /Username\s*@second_fixture/);
    assert.doesNotMatch(await accountText(), /first_fixture/);
    await page.keyboard.press('Escape');
    assert.equal(await page.$$eval('.msg', (els) => els.length), 0, 'old chat history survived a switch');
    await page.evaluate(() => {
      window.__unoEvent('state', { state: 'need_phone' }, 'a'.repeat(32));
      window.__unoEvent('message', { peer_key: 'user:7', message: { text: 'stale event' } }, 'a'.repeat(32));
    });
    assert.equal(await page.$eval('#app', (el) => el.hidden), false, 'old account state hid the selected profile');
    assert.equal(await page.$eval('.row-preview', (el) => el.textContent).then((s) => s.includes('stale event')), false);
    await openSaved('user:31', 'b'.repeat(32));
    assert.equal(await page.evaluate(() => window.fixtureHistories.some(x => x.peer === 'user:30')), false);
    await page.click('#chatlist [data-peer="user:7"]');
    await page.waitForSelector('.msg');
    assert.equal(await page.$eval('#composer', (el) => el.value), '', 'draft from first profile leaked');
    await page.type('#composer', 'Draft only for second account');

    await page.click('#btn-me');
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'networkidle2' }),
      page.click('#account-switch-add'),
    ]);
    await page.waitForFunction(() => !document.querySelector('#login-accounts').hidden && !document.querySelector('#login').hidden);
    assert.equal(await page.$$('#chatlist [data-peer]').then((els) => els.length), 0);
    await page.click('#login-accounts');
    assert.equal(await page.$eval('#account-switch-rows [aria-current="true"]', (el) => el.dataset.profile), pending);
    assert.match(await page.$eval('[data-profile="' + pending + '"]', (el) => el.textContent), /Finish signing in/);
    assert.equal(await page.$eval('#account-switch-settings', (el) => el.hidden), true);
    assert.equal(await page.$eval('#account-switch-saved', (el) => el.hidden), true);
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'networkidle2' }),
      page.click('[data-profile="' + extra + '"]'),
    ]);
    await page.waitForSelector('#chatlist [data-peer="user:7"]');
    await page.click('#btn-me');
    assert.match(await page.$eval('[data-profile="' + pending + '"]', (el) => el.textContent), /No saved name/);
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'networkidle2' }),
      page.click('[data-profile="primary"]'),
    ]);
    await page.waitForSelector('#chatlist [data-peer="user:7"]');
    await page.click('#chatlist [data-peer="user:7"]');
    await page.waitForFunction(() => document.querySelector('#composer').value === 'Draft only for first account, edited while switching');
    assert.equal(await page.evaluate((id) => localStorage.getItem('uno-profile:' + id + ':uno-draft:user:7'), extra), 'Draft only for second account');
    await page.setViewport({width:350,height:435});
    await page.evaluate(() => {
      localStorage.setItem('uno-lang', 'ar');
      localStorage.setItem(profileKey('uno-theme'), 'telegram-light');
    });
    await page.reload({waitUntil:'networkidle2'});
    await page.click('#btn-me');
    const compact = await page.$eval('#account-switcher', el => {
      const box = el.getBoundingClientRect(), rail = document.querySelector('#btn-me').getBoundingClientRect();
      const click = document.querySelector('#account-switch-add').getBoundingClientRect();
      return {dir:getComputedStyle(el).direction, theme:document.documentElement.dataset.theme,
        fits:box.left>=0&&box.right<=rail.left&&box.top>=0&&box.bottom<=innerHeight&&el.scrollWidth<=el.clientWidth,
        tapTarget:click.height>=44, localized:/[\u0600-\u06ff]/.test(el.querySelector('#account-switch-title').textContent)};
    });
    assert.deepEqual(compact, {dir:'rtl',theme:'telegram-light',fits:true,tapTarget:true,localized:true});
    const launcher = await page.$eval('#btn-me', el => {
      const rect = el.getBoundingClientRect();
      const face = el.querySelector('.rail-avatar-face').getBoundingClientRect();
      const caret = el.querySelector('.rail-avatar-caret').getBoundingClientRect();
      return {
        bounds: [rect.width, rect.height], padding: getComputedStyle(el).padding,
        squareFace: face.width === face.height && face.width >= rect.width - 2,
        visibleCaret: caret.width > 0 && caret.left >= 0 && caret.right <= innerWidth &&
          caret.top >= 0 && caret.bottom <= innerHeight,
        title: el.title,
      };
    });
    assert.deepEqual(launcher, {bounds:[44,44],padding:'0px',squareFace:true,visibleCaret:true,
      title:'First Account · تبديل حساب تيليجرام'});
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-me');
    assert.deepEqual(errors, []);
    console.log('Desktop profiles: scoped switch/onboarding, portrait reuse, skip stale snapshots, pending/refusal, native focus, compact light RTL and draft isolation.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
