const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const payload = { account_id: '5012345678', first_name: 'Example', last_name: 'Local',
  bio: 'Synthetic profile bio', name_limit: 64, bio_limit: 70 };

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new', args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    for (const [lang, width, height] of [['en', 980, 700], ['ar', 360, 520]]) {
      const page = await browser.newPage();
      page.setDefaultTimeout(8000);
      await page.setViewport({ width, height });
      await page.evaluateOnNewDocument(lang => localStorage.setItem('uno-lang', lang), lang);
      const writes = [];
      let reads = 0;
      let giftRead;
      let giftRequested;
      const giftPaths = [];
      let held;
      let loadMode = 'normal';
      let nextRead;
      let mode = 'normal';
      let remote = { ...payload };
      const errors = [];
      const respond = (req, status, data) => req.respond({ status, contentType: 'application/json', body: JSON.stringify(data) });
      page.on('pageerror', err => errors.push(err.message));
      await page.setRequestInterception(true);
      page.on('request', req => {
        const url = new URL(req.url());
        if (url.pathname === '/api/peer-profile/gifts') {
          assert.equal(req.method(), 'GET');
          giftPaths.push([...url.searchParams.entries()]);
          giftRead = req;
          giftRequested?.();
          return;
        }
        if (url.pathname !== '/api/profile/self') return req.continue();
        if (req.method() === 'GET') {
          reads++;
          if (loadMode === 'fail') return respond(req, 503, { error: 'Fixture temporarily unavailable' });
          if (loadMode === 'hold') { nextRead(req); return; }
          return respond(req, 200, remote);
        }
        assert.equal(req.method(), 'PUT');
        const patch = JSON.parse(req.postData());
        writes.push(patch);
        if (mode === 'uncertain') return respond(req, 502, { code: 'profile_unconfirmed', error: 'PRIVATE-ERROR' });
        if (mode === 'hold') { held = req; return; }
        remote = { ...remote, ...patch };
        return respond(req, 200, remote);
      });
      await page.goto(process.argv[2] || 'http://127.0.0.1:8901/', { waitUntil: 'networkidle2' });
      await page.click('#btn-settings');
      await page.click('#settings-tab-account');
      assert.equal(reads, 0, 'opening Account settings does not request a bio');
      const open = async () => {
        await page.focus('#my-profile-open');
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('#my-profile').open &&
          !document.querySelector('#my-profile-fields').disabled);
      };
      const set = (selector, value) => page.$eval(selector, (el, value) => {
        el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }, value);
      const focused = () => page.evaluate(() => document.activeElement.id);
      const holdRead = () => {
        loadMode = 'hold';
        return new Promise(resolve => { nextRead = resolve; });
      };
      loadMode = 'fail';
      await page.focus('#my-profile-open');
      await page.keyboard.press('Enter');
      await page.waitForSelector('#my-profile-retry', { visible: true });
      await page.keyboard.press('Tab');
      assert.equal(await focused(), 'my-profile-cancel');
      await page.keyboard.press('Tab');
      assert.equal(await focused(), 'my-profile-retry');
      const anotherFailure = holdRead();
      await page.keyboard.press('Enter');
      assert.equal(await focused(), 'my-profile-status', 'Retry must leave focus inside the dialog while the button is hidden');
      assert.equal(await page.$eval('#my-profile-fields', el => el.disabled), true);
      await respond(await anotherFailure, 503, { error: 'Fixture temporarily unavailable' });
      await page.waitForSelector('#my-profile-retry', { visible: true });
      assert.equal(await focused(), 'my-profile-retry', 'a repeated failure returns to Retry');

      const success = holdRead();
      await page.keyboard.press('Space');
      await respond(await success, 200, remote);
      await page.waitForFunction(() => !document.querySelector('#my-profile-fields').disabled);
      assert.equal(await focused(), 'my-profile-first', 'a successful retry moves to the first field');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#my-profile').open);
      assert.equal(await focused(), 'my-profile-open', 'Escape returns to Account settings');
      assert.equal(await page.$eval('#settings-panel-account', el => el.hidden), false);
      assert.deepEqual(writes, []);

      loadMode = 'fail';
      await page.keyboard.press('Enter');
      await page.waitForSelector('#my-profile-retry', { visible: true });
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      const keepCancel = holdRead();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Tab');
      assert.equal(await focused(), 'my-profile-cancel');
      await respond(await keepCancel, 200, remote);
      await page.waitForFunction(() => !document.querySelector('#my-profile-fields').disabled);
      assert.equal(await focused(), 'my-profile-cancel', 'the reply does not steal focus after the user moves it');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#my-profile').open);
      assert.equal(await focused(), 'my-profile-open');

      loadMode = 'normal';
      await open();
      assert.equal(reads, 6);
      assert.deepEqual(giftPaths, [], 'the self inventory is never requested by opening settings or a profile');
      assert.equal(await page.$eval('#my-profile-bio', el => el.value), payload.bio);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'my-profile-first');
      assert.equal(await page.$eval('#my-profile-save', el => el.disabled), true);
      assert.ok(await page.evaluate(() => {
        const save = document.querySelector('#my-profile-save').getBoundingClientRect();
        const cancel = document.querySelector('#my-profile-cancel').getBoundingClientRect();
        return Math.abs(save.top - cancel.top) <= 1 && save.height >= 42 &&
          save.left >= 0 && save.right <= innerWidth && save.bottom <= innerHeight;
      }), 'Save and Cancel stay together and visible at initial compact height');
      assert.equal(await page.$eval('#my-profile', (el, lang) => {
        const rect = el.getBoundingClientRect();
        return el.open && rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight &&
          getComputedStyle(el).direction === (lang === 'ar' ? 'rtl' : 'ltr') &&
          (lang !== 'ar' || /[\u0600-\u06ff]/.test(el.querySelector('h2').textContent));
      }, lang), true, 'native editor fits a compact RTL or wide English window');
      const visible = new Promise(resolve => { giftRequested = resolve; });
      await page.focus('#my-profile-gifts summary');
      await page.keyboard.press('Space');
      await visible;
      await respond(giftRead, 200, {peer:'user:'+payload.account_id,gifts:[
        {kind:'collectible',title:'My visible fixture gift',owner_address:'PRIVATE-ACCOUNT-WALLET'}]});
      await page.waitForSelector('#my-profile-gifts li');
      assert.match(await page.$eval('#my-profile-gifts', el => el.textContent), /My visible fixture gift/);
      assert.doesNotMatch(await page.$eval('#my-profile-gifts', el => el.textContent), /PRIVATE-ACCOUNT-WALLET/);
      assert.equal(await page.$eval('#my-profile-gifts', el => {
        const r=el.getBoundingClientRect();
        return r.left>=0&&r.right<=innerWidth;
      }),true,'the gift disclosure retains compact horizontal fit');
      await set('#my-profile-first', 'Discarded');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#my-profile').open);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'my-profile-open');
      assert.equal(await page.$eval('#my-profile-first', el => el.value), '');
      assert.deepEqual(writes, []);

      await open();
      assert.equal(await page.$eval('#my-profile-first', el => el.value), payload.first_name);
      await set('#my-profile-bio', 'ب'.repeat(71));
      await page.click('#my-profile-save');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'my-profile-bio');
      assert.match(await page.$eval('#my-profile-limit', el => el.textContent), /71/);
      assert.deepEqual(writes, [], 'invalid Unicode character count never leaves the dialog');
      await set('#my-profile-last', '');
      await set('#my-profile-bio', lang === 'ar' ? 'ب'.repeat(46) : 'Updated safely');
      await page.focus('#my-profile-first');
      await page.keyboard.press('Enter');
      assert.deepEqual(writes, [], 'Enter in a name does not implicitly save the form');
      await page.$eval('#my-profile-save', el => el.click());
      assert.deepEqual(writes, [], 'synthetic activation does not save');
      await page.focus('#my-profile-save');
      await page.keyboard.press('Space');
      await page.waitForFunction(() => !document.querySelector('#my-profile').open);
      assert.deepEqual(writes, [{ account_id: payload.account_id, last_name: '', bio: remote.bio }]);
      assert.equal(await page.$eval('#account h4', el => el.textContent), payload.first_name);
      assert.equal(await page.$eval('#my-profile-identity', el => el.textContent), '');
      assert.equal(await page.$eval('#my-profile-photo', el => el.textContent), '');
      assert.equal(await page.$eval('#btn-me .rail-avatar-face', el => el.textContent), 'EX', 'saved name immediately refreshes the launcher initials');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'my-profile-open');

      mode = 'uncertain';
      await open();
      await set('#my-profile-first', 'One attempt');
      await page.click('#my-profile-save');
      await page.waitForFunction(() => document.querySelector('#my-profile-cancel') === document.activeElement);
      assert.equal(await page.$eval('#my-profile-save', el => el.disabled), true);
      assert.doesNotMatch(await page.$eval('#my-profile-status', el => el.textContent), /PRIVATE-ERROR/);
      assert.equal(writes.length, 2);
      await page.click('#my-profile-cancel');

      mode = 'hold';
      await open();
      await page.waitForSelector('#my-profile-gifts summary', {visible:true,timeout:2000});
      await page.focus('#my-profile-gifts summary');
      const requested = new Promise(resolve => { giftRequested = resolve; });
      await page.keyboard.press('Enter');
      await requested;
      await page.waitForSelector('#my-profile-gifts[open]');
      assert.deepEqual(giftPaths, [[['peer','user:'+payload.account_id]],[['peer','user:'+payload.account_id]]]);
      assert.equal(writes.length, 2, 'opening self gifts never submits the profile form');

      await set('#my-profile-first', 'Stale');
      await page.click('#my-profile-save');
      await page.waitForFunction(() => document.querySelector('#my-profile-fields').getAttribute('aria-busy') === 'true');
      await page.evaluate(() => handleEvent('state', { ...state.status,
        self: { ...state.status.self, id: 555, first_name: 'Different account' } }));
      await page.waitForFunction(() => !document.querySelector('#my-profile').open);
      assert.ok(held, 'the old Save is in flight');
      await respond(held, 200, { ...remote, first_name: 'Stale' });
      assert.ok(giftRead, 'the old self gifts preview was in flight');
      await respond(giftRead, 200, {peer:'user:'+payload.account_id,gifts:[{kind:'gift',title:'RETIRED-ACCOUNT-GIFT'}]});
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.evaluate(() => state.status.self.first_name), 'Different account');
      assert.equal(await page.$eval('#my-profile-first', el => el.value), '');
      assert.doesNotMatch(await page.$eval('#my-profile-gifts', el => el.textContent), /RETIRED-ACCOUNT-GIFT/);
      assert.equal(writes.length, 3, 'an ambiguous or stale Save is never retried');
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log('Self profile: explicit names/bio save, validation, displayed gifts, discarded drafts, stale-account guard and compact Arabic passed.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
