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
          return reply(200, {
            active: key(), scope: scope(),
            profiles: [
              { id: 'primary', label: 'First Account' }, { id: extra, label: 'Second <Account>' },
              ...(sessionStorage.fixtureAdded ? [{ id: pending }] : []),
            ],
          });
        }
        if (view !== scope()) return reply(409, { error: 'stale profile' });
        if (path === '/api/accounts/select') {
          if (req.body.add) sessionStorage.fixtureAdded = '1';
          sessionStorage.fixtureActive = req.body.add ? pending : req.body.id;
          return reply(200, { reload: true });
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
        if (path.startsWith('/api/avatar')) return reply(404, { error: 'no fixture photo' });
        return reply(200, {});
      } };
    }, extra, pending);

    await page.goto(process.argv[2] || 'http://127.0.0.1:8901/', { waitUntil: 'networkidle2' });
    await page.waitForSelector('#chatlist [data-peer="user:7"]');
    // The first row is Saved Messages, which is not the chat this harness is
    // about: it names the row it means (#418).
    const title = () => page.$eval('#chatlist [data-peer="user:7"] .row-name', (el) => el.textContent);
    assert.equal(await title(), 'Private in First');

    // The core can announce a new ready identity without reloading the page.
    // The account button must follow the announcement immediately, just as it
    // follows the initial login; re-announcing the same owner keeps the folder.
    const presentation = await page.evaluate(() => {
      const original = state.status;
      const scope = 'a'.repeat(32);
      const observe = () => [document.querySelector('#sidebar-name').textContent,
        document.querySelector('#btn-me .sidebar-avatar').dataset.avatar, state.folder];
      state.folder = 'unread';
      window.__unoEvent('state', original, scope);
      const same = observe();
      window.__unoEvent('state', { ...original, self: { id: 31, first_name: 'Second Account' } }, scope);
      const second = observe();
      window.__unoEvent('state', original, scope);
      return [same, second, observe()];
    });
    assert.deepEqual(presentation, [
      ['First Account', 'user:30', 'unread'], ['Second Account', 'user:31', 'all'],
      ['First Account', 'user:30', 'all'],
    ], 'ready account button, avatar and default folder follow the current identity');

    // A completed refresh belongs to the visit that requested it. Count only
    // redundant fetches: both profiles deliberately use exactly the same fixture
    // rows here. Returning to the original owner starts a new visit, not a retry.
    const fetchCounts = await page.evaluate(async () => {
      const original = state.status;
      const scope = 'a'.repeat(32);
      let release, snapshots = 0, hold = true;
      const send = window.ipc.postMessage;
      window.ipc.postMessage = raw => {
        const {path} = JSON.parse(raw);
        if (path === '/api/dialogs') snapshots++;
        if (path === '/api/sync' && hold) {
          hold = false;
          release = () => send(raw);
        } else send(raw);
      };
      try {
        const oldRefresh = loadChats();
        if (!release) throw new Error('Fixture failed to start sync');
        window.__unoEvent('state', { ...original, self: { id: 31, first_name: 'Second Account' } }, scope);
        window.__unoEvent('state', original, scope);
        const beforeRelease = snapshots;
        release();
        await oldRefresh;
        const afterRelease = snapshots;
        await loadChats();
        return [afterRelease - beforeRelease, snapshots - afterRelease];
      } finally {
        window.ipc.postMessage = send;
      }
    });
    assert.deepEqual(fetchCounts, [0, 1], 'retired refresh adds no fetch; an ordinary current refresh fetches once');

    await page.click('#chatlist [data-peer="user:7"]');
    await page.waitForSelector('.msg');
    await page.type('#composer', 'Draft only for first account');
    await page.click('#btn-me');
    await page.waitForSelector('#account-switcher[open]');
    assert.equal(await page.$eval('#account-switch-rows [aria-current="true"]', (el) => el.dataset.profile), 'primary');
    // The account rows are a menu, not just a list of buttons: the arrow keys
    // walk them and stop at both ends instead of wrapping into nothing.
    const focused = () => page.evaluate(() => document.activeElement?.dataset?.profile || '');
    await page.focus('[data-profile="primary"]');
    await page.keyboard.press('ArrowDown');
    assert.equal(await focused(), extra, 'Down walks to the next account');
    await page.keyboard.press('ArrowDown');
    assert.equal(await focused(), extra, 'Down stops at the last account');
    await page.keyboard.press('ArrowUp');
    assert.equal(await focused(), 'primary', 'Up walks back to the first account');
    await page.keyboard.press('ArrowUp');
    assert.equal(await focused(), 'primary', 'Up stops at the first account');
    await page.keyboard.press('End');
    assert.equal(await focused(), extra, 'End jumps to the last account');
    await page.keyboard.press('Home');
    assert.equal(await focused(), 'primary', 'Home jumps to the first account');
    await page.keyboard.press('Escape');
    assert.equal(await page.$$('#account-switcher[open]').then((els) => els.length), 0);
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
      // The list draws the row before the chat exists (#418), so what must be
      // absent here is the dialog, not the row.
      assert.notEqual(await page.$(`#chatlist [data-peer="${peer}"]`), null, 'the list draws the Saved Messages row');
      assert.equal(await page.evaluate((k) => state.dialogs.some((d) => d.peer.key === k), peer), false,
        'and the account has no dialog for it yet');
      await page.click('#btn-me');
      await page.click('#account-switch-saved');
      await page.waitForFunction(() => document.querySelector('#chat-title').textContent === 'Saved Messages');
      await page.waitForFunction((peer, scope) =>
        window.fixtureHistories.some(x => x.peer === peer && x.scope === scope), {}, peer, scope);
    };
    await openSaved('user:30', 'a'.repeat(32));
    await page.click('#chatlist [data-peer="user:7"]');
    await page.waitForFunction(() => document.querySelector('#composer').value === 'Draft only for first account');
    await page.click('#btn-me');
    assert.equal(await page.$eval('[data-profile="' + extra + '"] .account-switch-label', (el) => el.textContent), 'Second <Account>');
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'networkidle2' }),
      page.click('[data-profile="' + extra + '"]'),
    ]);
    await page.waitForSelector('#chatlist [data-peer="user:7"]');
    assert.equal(await title(), 'Private in Second');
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
    await page.waitForFunction(() => document.querySelector('#composer').value === 'Draft only for first account');
    assert.equal(await page.evaluate((id) => localStorage.getItem('uno-profile:' + id + ':uno-draft:user:7'), extra), 'Draft only for second account');
    assert.deepEqual(errors, []);
    console.log('Desktop profiles switch cleanly, block obsolete replies and events, isolate drafts, expose current account settings and distinguish onboarding.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
