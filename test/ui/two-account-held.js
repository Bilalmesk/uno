const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const fixture = require('./fixture-accounts');
const { A, B } = require('./fixture-accounts-ids');

// Two accounts that share a peer key and message ids, switched the way a person
// switches: the app's own account dialog. The switch replaces the document, so
// this case holds a real reply across the switch rather than assuming one
// document survives another.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new', defaultViewport: { width: 1100, height: 780 },
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await fixture.install(page);
    const url = process.argv[2] || 'http://127.0.0.1:8901/';
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForSelector('#chatlist [data-peer="user:7"]');

    // Hold the first account's messages reply before the chat is opened, so the
    // request that is in flight during the switch is a real one.
    await page.evaluate((scope) => window.fixtureHold('/api/messages', scope), A.scope);
    await page.click('#chatlist [data-peer="user:7"]');
    await page.waitForFunction(() => (window.fixtureHolds[0]?.pending || 0) > 0);
    assert.equal(
      await page.$$eval('.msg .body', (rows) => rows.length), 0,
      'the held reply has not been published, so nothing is drawn yet');
    await page.evaluate(() => window.fixtureRelease(0));
    await page.waitForSelector('.msg .body');
    assert.equal(await page.$eval('.msg .body', (el) => el.textContent),
      'First Account user:7 #1', 'the first account shows its own first message');

    // A second reply for the first account, in flight when the switch starts:
    // opening another chat asks for its messages and the answer is held.
    await page.evaluate((scope) => window.fixtureHold('/api/messages', scope), A.scope);
    await page.click('#chatlist [data-peer="channel:9"]');
    await page.waitForFunction(() => (window.fixtureHolds[1]?.pending || 0) > 0);

    // Hold the switch itself. The account only changes when this answer is
    // delivered, so the app is still the first account while it is held.
    await page.evaluate(() => window.fixtureHold('/api/accounts/select'));
    await page.click('#btn-me');
    await page.waitForSelector('#account-switcher[open]');
    const target = `#account-switch-rows [data-profile="${B.profile}"]`;
    await page.waitForSelector(target);
    await page.click(target);
    await page.waitForFunction(() => accountView.changing === true);
    // Read before the reload: the call log belongs to the document that is
    // being replaced, and the new one starts with an empty log.
    const selectCalls = await page.evaluate(() =>
      window.fixtureCalls.filter((call) => call.path === '/api/accounts/select'));
    assert.equal(selectCalls.length, 1, 'the switch was requested once');
    assert.equal(await page.evaluate(() => window.fixtureHolds[2]?.pending || 0), 1,
      'the switch answer was held, not delivered, while the first account\'s reply settled');
    assert.equal(selectCalls[0].scope, A.scope, 'the switch used the outgoing session');
    assert.deepEqual(selectCalls[0].body, { id: B.profile }, 'the switch named the second account');

    // Releasing the first account's reply while the switch is pending must not
    // publish into the document that is on its way out.
    const releasedWhileChanging = await page.evaluate(() => window.fixtureRelease(1));
    assert.equal(releasedWhileChanging, true, 'the held chat reply was released during the switch');
    // The reply has to have settled in the page before the switch is released,
    // or the case proves nothing about ordering.
    // Opening a chat can ask for its messages more than once, so what matters
    // is that every held reply settled - not that there was exactly one.
    await page.waitForFunction(() => {
      const held = window.fixtureHolds[1];
      return held && held.delivered > 0 && held.delivered === held.pending;
    }, { timeout: 5000 });
    const settled = await page.evaluate(() => ({ delivered: window.fixtureHolds[1].delivered, pending: window.fixtureHolds[1].pending }));
    assert.ok(settled.delivered > 0 && settled.delivered === settled.pending,
      'every held reply for the first account settled before the switch was released: ' + JSON.stringify(settled));
    assert.equal(await page.evaluate(() => accountView.changing), true,
      'the switch was still pending when that reply settled');
    // The stale rows are the first account's own bodies for this peer, which is
    // the text a row would carry if the reply were published here.
    const drawn = await page.$$eval('.msg .body', (rows) => rows.map((row) => row.textContent));
    assert.equal(drawn.filter((text) => text.startsWith('First Account channel:9')).length, 0,
      'no stale row from the first account is drawn during the switch: ' + JSON.stringify(drawn));

    await Promise.all([
      page.waitForNavigation({ waitUntil: 'networkidle2' }),
      page.evaluate(() => window.fixtureRelease(2)),
    ]);

    // A fresh document, so this is evidence of the reload and not of a retired
    // reply: the array it reads was created after the navigation.
    const freshDocument = await page.evaluate(() => (window.fixtureHolds || []).length);
    assert.equal(freshDocument, 0, 'the switch replaced the document');

    await page.waitForSelector('#chatlist [data-peer="user:7"]');
    await page.waitForFunction((id) => state.status?.self?.id === id, {}, B.self);
    await page.click('#chatlist [data-peer="user:7"]');
    await page.waitForSelector('.msg .body');
    assert.equal(await page.$eval('.msg .body', (el) => el.textContent),
      'Second Account user:7 #1',
      'the second account shows its own message for the same peer and message id');
    // Using a profile ID in place of the live scope must be detectable.
    assert.notEqual(B.profile, B.scope, 'the fixture needs independent profile and session IDs');
    const messageScopes = await page.evaluate(() => window.fixtureCalls
      .filter(call => call.path.startsWith('/api/messages?'))
      .map(call => call.scope));
    assert.ok(messageScopes.length > 0, 'the new document requested messages');
    assert.deepEqual([...new Set(messageScopes)], [B.scope],
      'each message request used the scope returned by the second bootstrap');

    for (const scope of ['', A.scope]) {
      const status = await page.evaluate(({ id, scope }) =>
        bridge.request('/api/accounts/select', 'POST', { id }, null, 3000, scope)
          .then(() => 200, err => err.status), { id: A.profile, scope });
      assert.equal(status, 409, 'an absent or retired session cannot switch profiles');
      assert.equal(await page.evaluate(() => sessionStorage.fixtureActive), B.profile);
    }

    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    console.log('Two accounts: a reply held across the switch is not published, the document is replaced, and each account keeps its own rows for the same ids.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
