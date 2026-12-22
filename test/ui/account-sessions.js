const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Active sessions in Settings: the list comes from Telegram (account.getAuthorizations
// through /api/account/sessions), the current device is marked and has no end
// button, and ending another session posts its exact hash to
// /api/account/sessions/end and then re-reads the list. A failure keeps the
// session in the list and says what happened; a stale account never posts.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  let sessions = [
    { hash: '111', current: true, device_model: 'Uno Desktop', platform: 'Windows', app_name: 'Uno', app_version: '0.1.68', ip: '10.0.0.1', country: 'MA', date_active: 1893456000, date_created: 1892000000 },
    { hash: '222', current: false, device_model: 'Pixel 9', platform: 'Android', app_name: 'Telegram', app_version: '11.2', ip: '10.0.0.2', country: 'FR', date_active: 1893450000, date_created: 1891000000 },
  ];
  const reads = [];
  const ends = [];
  let failEnd = false;
  let uncertainEnd = false;
  let generation = "connection:1";
  let releaseEnd = null;
  let delayEnd = false;
  let failList = false;
  try {
    await page.setRequestInterception(true);
    page.on('request', async (request) => {
      const url = new URL(request.url());
      if (url.pathname.endsWith('/api/account/sessions')) {
        reads.push(request.method());
        if (failList) return request.respond({ status: 502, contentType: 'application/json', body: '{"error":"Telegram did not answer."}' });
        return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ account_id: '5012345678', generation, ttl_days: 180, sessions }) });
      }
      if (url.pathname.endsWith('/api/account/sessions/end')) {
        const body = JSON.parse(request.postData() || '{}');
        ends.push(body);
        if (delayEnd) await new Promise(resolve => { releaseEnd = resolve; });
        if (failEnd) return request.respond({ status: 502, contentType: 'application/json', body: '{"error":"Telegram said no."}' });
        if (uncertainEnd) return request.respond({ status: 200, contentType: 'application/json', body: '{"ok":false}' });
        sessions = sessions.filter((s) => s.hash !== body.hash);
        return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
      }
      return request.continue();
    });
    await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
    await page.waitForSelector('#btn-settings', { visible: true });
          // Reading view below 900 hides the sidebar and the gear on it: back first.
      if (await page.evaluate(() => {
        const gear = document.querySelector('#btn-settings');
        return !!gear && gear.getBoundingClientRect().width === 0;
      })) {
        await page.click('#chat-back');
        await page.waitForFunction(() => !document.querySelector('#app').classList.contains('reading'));
      }
      await page.click('#btn-settings');
    assert.equal(reads.length, 0, 'opening other Settings tabs does not fetch device details');
    await page.click('#settings-tab-account');
    await page.waitForFunction(() => document.querySelectorAll('#sessions-list .session-row').length === 2);

    const view = await page.evaluate(() => [...document.querySelectorAll('#sessions-list .session-row')].map((row) => ({
      name: row.querySelector('.session-name')?.textContent.trim(),
      current: row.classList.contains('current'),
      end: !!row.querySelector('.session-end'),
      meta: row.querySelector('.session-meta')?.textContent.trim() || '',
      when: row.querySelector('.session-when')?.textContent.trim() || '',
    })));
    assert.equal(view[0].current, true, 'the current session is marked');
    assert.match(view[0].name, /Uno Desktop/, 'the current row names the device');
    assert.match(view[0].name, /This device/, 'the current row says it is this device');
    assert.equal(view[0].end, false, 'the current session cannot be ended from this list');
    assert.equal(view[1].current, false, 'the other session is not marked current');
    assert.match(view[1].name, /Pixel 9/, 'the other row names the device');
    assert.equal(view[1].end, true, 'the other session offers an end button');
    assert.match(view[1].meta, /10\.0\.0\.2/, 'the row carries the address Telegram reported');
    assert.match(view[1].when, /Last active/, 'the row carries when it was last active');
    assert.equal(ends.length, 0, 'opening Settings must not end anything');

    // Two devices can share a model name. Pick the older, second row.
    sessions.push({ ...sessions[1], hash: '333', ip: '10.0.0.3', date_active: 1893400000 });
    await page.click('#sessions-refresh');
    const secondEnd = '#sessions-list .session-row:nth-child(3) .session-end';
    await page.waitForSelector(secondEnd, { visible: true });
    await page.click(secondEnd);
    const confirmation = await page.$eval('.session-end-confirm', el => ({
      label: el.getAttribute('aria-label'),
      visible: el.parentElement.textContent,
    }));
    await page.click('.session-end-cancel');
    assert.equal(ends.length, 0, 'cancelling the duplicate did not send an end');
    assert.equal(await page.evaluate(selector => document.activeElement === document.querySelector(selector), secondEnd), true,
      'Cancel returns focus to the selected duplicate, not the first model-name match');
    assert.match(confirmation.label, /Pixel 9.*10\.0\.0\.3/, 'accessible confirmation distinguishes the duplicate');
    assert.match(confirmation.visible, /Pixel 9.*10\.0\.0\.3/, 'visible confirmation distinguishes the duplicate');
    await page.click(secondEnd);
    await page.click('.session-end-confirm');
    await page.waitForFunction(() => document.querySelectorAll('#sessions-list .session-row').length === 2);
    assert.deepEqual(ends.splice(0), [{ account_id: '5012345678', hash: '333', generation: 'connection:1' }],
      'only deliberate confirmation sends one request for the exact selected duplicate');

    const askEnd = async () => {
      await page.click('#sessions-list .session-end');
      await page.waitForSelector('.session-end-confirm', {visible: true});
      assert.match(await page.$eval('.session-end-confirm', el => el.getAttribute('aria-label')), /Pixel 9/);
    };
    const confirmEnd = async () => {
      await askEnd();
      await page.click('.session-end-confirm');
    };
    await askEnd();
    assert.equal(ends.length, 0, 'first click only asks for confirmation');
    await page.click('.session-end-cancel');
    assert.equal(ends.length, 0, 'cancel did not contact Telegram');

    await askEnd();
    generation = 'connection:2';
    const readsBeforeReconnect = reads.length;
    await page.evaluate(() => handleEvent('sessions_connection', null));
    await page.waitForFunction(() => !document.querySelector('.session-end-confirm') &&
      document.querySelectorAll('#sessions-list .session-row').length === 2);
    assert.ok(reads.length > readsBeforeReconnect, 'reconnect re-reads device list');
    assert.equal(ends.length, 0, 'old confirmation cannot send after reconnect');

    await askEnd();
    await page.click('#settings-tab-appearance');
    await page.click('#settings-tab-account');
    await page.waitForFunction(() => document.querySelectorAll('#sessions-list .session-row').length === 2);
    assert.equal(await page.$('.session-end-confirm'), null, 'leaving and reopening the pane discards confirmation');

    // A failure keeps the row and says so; nothing is retried.
    failEnd = true;
    await confirmEnd();
    await page.waitForFunction(() => document.querySelector('#sessions-status').textContent.includes('Telegram said no'));
    assert.equal(ends.length, 1, 'the end was sent exactly once');
    assert.deepEqual(ends[0], { account_id: '5012345678', hash: '222', generation: 'connection:2' }, 'the end names the account and the exact hash');
    assert.equal(await page.$$eval('#sessions-list .session-row', (rows) => rows.length), 2, 'a failed end keeps the row');
    assert.equal(await page.$eval('#sessions-list .session-end', (el) => el.disabled), false, 'the button returns after a failure');

    // A false acknowledgement is not proof of sign-out. Re-list exactly
    // once and keep the still-present device rather than repeating the reset.
    failEnd = false;
    uncertainEnd = true;
    const readsBeforeUncertain = reads.length;
    await confirmEnd();
    await page.waitForFunction(() => document.querySelector('#sessions-status').textContent.includes('Could not confirm'));
    assert.equal(reads.length, readsBeforeUncertain + 1);
    assert.equal(ends.length, 2, 'the reset was never retried');
    assert.equal(await page.$$eval('#sessions-list .session-row', rows => rows.length), 2);

    // A successful end posts again, drops the row, and re-reads the list.
    uncertainEnd = false;
    const readsBefore = reads.length;
    await confirmEnd();
    await page.waitForFunction(() => document.querySelectorAll('#sessions-list .session-row').length === 1);
    assert.equal(ends.length, 3, 'the deliberate retry sends one end');
    await page.waitForFunction(() => true);
    assert.ok(reads.length > readsBefore, 'the list is re-read from Telegram after an end');
    assert.match(await page.$eval('#sessions-list .session-name', (el) => el.textContent), /Uno Desktop/);
    assert.equal(await page.$('#sessions-list .session-end'), null, 'no end button remains once only this device is left');

    // A failed list read is reported, not left blank.
    failList = true;
    await page.click('#sessions-refresh');
    await page.waitForFunction(() => document.querySelector('#sessions-status').textContent.includes('did not answer'));
    assert.equal(await page.$$eval('#sessions-list .session-row', (rows) => rows.length), 0, 'a failed read does not keep a stale list');

    // Refresh after recovery shows the list again, localized through t().
    failList = false;
    await page.click('#sessions-refresh');
    await page.waitForFunction(() => document.querySelectorAll('#sessions-list .session-row').length === 1);
    // A response from before reconnect must not change the new pane.
    sessions.push({hash:'222', current:false, device_model:'Pixel 9'});
    await page.click('#sessions-refresh');
    await page.waitForSelector('.session-end', {visible:true});
    delayEnd = true;
    uncertainEnd = true;
    await confirmEnd();
    for (let i = 0; i < 40 && !releaseEnd; i++) await new Promise(r => setTimeout(r,50));
    assert.ok(releaseEnd, 'the response is held before reconnect');
    generation = 'connection:3';
    await page.evaluate(() => handleEvent('sessions_connection', null));
    await page.waitForFunction(() => sessionsView.generation === 'connection:3');
    releaseEnd();
    await page.waitForNetworkIdle({idleTime:100});
    assert.equal(await page.$$eval('#sessions-list .session-row', rows => rows.length), 2);
    assert.doesNotMatch(await page.$eval('#sessions-status', el => el.textContent), /confirm whether/i);
    assert.equal(ends.length, 4, 'reconnect did not repeat sign-out');
    console.log('Active sessions: named confirmation, cancel, pane change, reconnect, uncertain result and refresh passed.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
