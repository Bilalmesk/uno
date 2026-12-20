// Draft sync vs. sending (issue #372): a clear of the Telegram draft may only
// run after a send has actually gone, and it must never race past an earlier
// save or wipe text the user typed while the send was pending.
//
//   node test/ui/draft-send-order.js http://127.0.0.1:8901/#peer=user:1
//
// Synthetic endpoints only: the app's fetch is wrapped in the page so a send can
// be refused or held open, and a draft save can be held on the wire. Nothing
// reaches a real Telegram account.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TARGET = process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1';

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-prefers-reduced-motion'],
    defaultViewport: { width: 1200, height: 800 },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  const net = () => page.evaluate(() => ({
    events: window.__net.events.slice(),
    drafts: window.__net.draftPosts.map((d) => ({ peer: d.peer, text: d.text, seq: d.seq, done: !!d.done })),
    sends: window.__net.sends.slice(),
  }));
  const serverDrafts = () => page.evaluate(async () =>
    (await (await fetch('/api/_stats', { cache: 'no-store' })).json()).drafts || []);
  const waitSendDone = (text) => page.waitForFunction(
    (t) => window.__net.events.includes('send-done:' + JSON.stringify(t)), { timeout: 8000 }, text);
  // A state wait that fails with what it was waiting for and what the page
  // actually had. A bare waitForFunction times out with "Waiting failed:
  // 6000ms exceeded", which says nothing about what broke - and when the
  // failure is a write the app never sent, that is the whole diagnosis.
  const waitForDraft = async (name, text) => {
    try {
      await page.waitForFunction((t) => window.__net.draftPosts.some((d) => d.text === t), { timeout: 6000 }, text);
    } catch (e) {
      const seen = await page.evaluate(() => ({
        drafts: window.__net.draftPosts.map((d) => ({ peer: d.peer, text: d.text })),
        events: window.__net.events.slice(-8),
        sends: window.__net.sends.map((s) => s.text),
      })).catch(() => null);
      throw new Error(name + ' - no draft write for ' + JSON.stringify(text) + ' within 6s; the page had ' +
        JSON.stringify(seen));
    }
  };

  try {
    await page.goto(TARGET, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#messages .msg');
    await sleep(500);

    await page.evaluate(() => {
      const net = {
        events: [], draftPosts: [], sends: [], tick: 0,
        sendMode: 'ok', holdingSave: false, holdStarted: false,
        releaseSave: null, releaseSend: null,
      };
      window.__net = net;
      const realFetch = window.fetch.bind(window);
      window.__releaseHeldSave = () => { const r = net.releaseSave; net.releaseSave = null; if (r) r(); };
      window.__releasePendingSend = () => { const r = net.releaseSend; net.releaseSend = null; if (r) r(); };
      window.fetch = async (url, init) => {
        const u = String(url);
        if (u.includes('/api/draft')) {
          let body = {};
          try { body = JSON.parse((init && init.body) || '{}'); } catch (e) { body = {}; }
          const rec = { peer: body.peer, text: body.text, seq: ++net.tick };
          net.draftPosts.push(rec);
          net.events.push('draft#' + rec.seq + ':' + JSON.stringify(rec.text));
          if (body.text !== '' && net.holdingSave) {
            net.holdingSave = false;
            net.holdStarted = true;
            await new Promise((resolve) => { net.releaseSave = resolve; });
            net.events.push('save-released#' + rec.seq);
          }
          const res = await realFetch(url, init);
          rec.done = true;
          return res;
        }
        if (u.includes('/api/send')) {
          let body = {};
          try { body = JSON.parse((init && init.body) || '{}'); } catch (e) { body = {}; }
          net.sends.push(body);
          net.events.push('send:' + JSON.stringify(body.text));
          if (net.sendMode === 'reject') {
            return Response.json({ error: 'Telegram refused the message' }, { status: 500 });
          }
          if (net.sendMode === 'defer') {
            await new Promise((resolve) => { net.releaseSend = resolve; });
            net.events.push('send-released:' + JSON.stringify(body.text));
          }
          const res = await realFetch(url, init);
          // The app's own handler runs after this promise settles, so a row
          // waits for its own send to be done rather than for a clock.
          net.events.push('send-done:' + JSON.stringify(body.text));
          return res;
        }
        return realFetch(url, init);
      };
    });

    // 0. Typing and pressing Enter before the local 250ms autosave fired: a
    //    refused send must not let that stale autosave schedule an empty
    //    server draft (a clear) against the emptied composer.
    await page.evaluate(() => { window.__net.sendMode = 'reject'; });
    await page.click('#composer');
    await page.type('#composer', 'quick refused message');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.msg.failed .retry', { timeout: 6000 });
    // Longer than the local 250ms save plus the server 1200ms debounce.
    await sleep(1800);
    let state = await net();
    assert.equal(state.sends.length, 1, 'the quick send was attempted once');
    assert.equal(state.sends[0].text, 'quick refused message');
    assert.equal(state.drafts.length, 0,
      'a refused send before the autosave schedules no server draft: ' + JSON.stringify(state.drafts));
    // Resolve that failed bubble with a successful retry so later rows start
    // from an empty failed-bubble list; this retry clears the (empty) draft.
    await page.evaluate(() => { window.__net.sendMode = 'ok'; });
    await page.click('.msg.failed .retry');
    await page.waitForFunction(() => window.__net.sends.length === 2, { timeout: 6000 });
    await page.waitForFunction(() => !document.querySelector('.msg.failed .retry'), { timeout: 6000 });
    // The retry's own clear has to land before the next row types: a clear still
    // on its way would cancel that row's pending draft save and make the row
    // wait on a write that is never sent.
    await waitForDraft('the retry\'s clear never reached the engine', '');
    await sleep(100);

    // 1. A refused send must not clear the synced draft: the user's text is
    //    still unsent, so another device should still show it as a draft.
    await page.click('#composer');
    await page.type('#composer', 'draft kept when the send is refused');
    await waitForDraft('the typed draft never reached the engine', 'draft kept when the send is refused');
    await sleep(100);
    const beforeRefused = (await net()).drafts.length;
    await page.evaluate(() => { window.__net.sendMode = 'reject'; });
    await page.keyboard.press('Enter');
    await page.waitForSelector('.msg.failed .retry', { timeout: 6000 });
    await sleep(400);
    state = await net();
    assert.equal(state.sends.length, 3, 'the refused send was attempted once');
    assert.equal(state.sends.at(-1).text, 'draft kept when the send is refused');
    assert.ok(state.drafts.length === beforeRefused,
      'a refused send posts no draft write at all: ' + JSON.stringify(state.drafts.slice(beforeRefused)));
    assert.equal(state.drafts.at(-1).text, 'draft kept when the send is refused',
      'the synced draft is still the unsent text');

    // 1b. A refused retry leaves it alone too.
    await page.click('.msg.failed .retry');
    await page.waitForFunction(() => window.__net.sends.length === 4, { timeout: 6000 });
    await page.waitForFunction(() => document.querySelector('.msg.failed .retry') !== null, { timeout: 6000 });
    await sleep(300);
    state = await net();
    assert.equal(state.sends.at(-1).text, 'draft kept when the send is refused');
    assert.equal(state.drafts.length, beforeRefused,
      'a refused retry posts no clear either: ' + JSON.stringify(state.drafts.slice(beforeRefused)));

    // 2. A successful retry clears the draft, and only after the send succeeded.
    const beforeRetryClear = state.drafts.length;
    await page.evaluate(() => { window.__net.sendMode = 'ok'; });
    await page.click('.msg.failed .retry');
    await page.waitForFunction((n) => window.__net.draftPosts.slice(n).some((d) => d.text === ''), { timeout: 6000 }, beforeRetryClear);
    await sleep(200);
    state = await net();
    const clearRetry = state.drafts.filter((d) => d.text === '').at(-1);
    const retrySendIndex = state.events.lastIndexOf('send:' + JSON.stringify('draft kept when the send is refused'));
    const clearRetryIndex = state.events.lastIndexOf('draft#' + clearRetry.seq + ':""');
    assert.ok(retrySendIndex >= 0 && clearRetryIndex > retrySendIndex,
      'the clear runs only after the retry send returned: ' + JSON.stringify(state.events));
    assert.equal(state.drafts.at(-1).text, '', 'the last draft write after a successful retry is the clear');
    assert.equal((await serverDrafts()).at(-1).text, '', 'the Telegram-side draft is empty after the retry');

    // 3. An older save already on the wire must not finish after the clear and
    //    restore the sent text.
    await page.evaluate(() => { window.__net.holdStarted = false; window.__net.holdingSave = true; });
    await page.click('#composer');
    await page.type('#composer', 'older draft still in flight');
    await page.waitForFunction(() => window.__net.holdStarted === true, { timeout: 6000 });
    const beforeLate = (await net()).drafts.length;
    await page.keyboard.press('Enter');
    await page.waitForFunction(() =>
      window.__net.sends.at(-1) && window.__net.sends.at(-1).text === 'older draft still in flight', { timeout: 6000 });
    // The send has resolved against the stub; give the success handler time.
    await sleep(500);
    state = await net();
    assert.equal(state.drafts.length, beforeLate,
      'no draft write starts while the older save is still on the wire: ' + JSON.stringify(state.drafts.slice(beforeLate)));
    assert.ok(!state.drafts.slice(beforeLate).some((d) => d.text === ''), 'the clear waits for the in-flight save');
    await page.evaluate(() => window.__releaseHeldSave());
    await page.waitForFunction((n) => window.__net.draftPosts.slice(n).some((d) => d.text === ''), { timeout: 6000 }, beforeLate);
    await sleep(200);
    state = await net();
    const clearLate = state.drafts.slice(beforeLate).filter((d) => d.text === '').at(-1);
    const releaseIndex = state.events.findIndex((e) => e.startsWith('save-released#'));
    const clearLateIndex = state.events.findIndex((e) => e === 'draft#' + clearLate.seq + ':""');
    assert.ok(releaseIndex >= 0 && clearLateIndex > releaseIndex,
      'the clear starts only after the older save completed: ' + JSON.stringify(state.events));
    assert.equal(state.drafts.at(-1).text, '', 'the final draft request is the clear, not the late save');
    assert.equal((await serverDrafts()).at(-1).text, '', 'the Telegram-side draft cannot be the late save');

    // 4. Typing a new draft while the send is pending: the send's cleanup must
    //    not wipe that newer text.
    const beforeDeferred = (await net()).drafts.length;
    await page.evaluate(() => { window.__net.sendMode = 'defer'; });
    await page.click('#composer');
    await page.type('#composer', 'first message with a held send');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => typeof window.__net.releaseSend === 'function', { timeout: 6000 });
    await page.type('#composer', 'new draft typed during the pending send');
    await page.waitForFunction(() =>
      window.__net.draftPosts.some((d) => d.text === 'new draft typed during the pending send'), { timeout: 6000 });
    state = await net();
    assert.ok(!state.drafts.slice(beforeDeferred).some((d) => d.text === ''),
      'no clear is posted while the send is still pending: ' + JSON.stringify(state.drafts.slice(beforeDeferred)));
    await page.evaluate(() => window.__releasePendingSend());
    await waitSendDone('first message with a held send');
    await sleep(600);
    state = await net();
    assert.ok(!state.drafts.slice(beforeDeferred).some((d) => d.text === ''),
      'the send cleanup does not clear newer text typed during the pending send: ' +
      JSON.stringify(state.drafts.slice(beforeDeferred)));
    assert.equal(state.drafts.at(-1).text, 'new draft typed during the pending send',
      'the newest draft remains the last server draft');
    assert.equal(await page.$eval('#composer', (el) => el.value), 'new draft typed during the pending send',
      'the composer keeps the text typed during the send');
    assert.equal((await serverDrafts()).at(-1).text, 'new draft typed during the pending send',
      'the Telegram-side draft keeps the newest text');

    // 5. Dot's edge on #372: submit in A, type a replacement in A, move to B,
    //    then let A's send resolve. A's replacement is a new draft even when it
    //    repeats the sent text word for word, and even though the composer on
    //    screen now belongs to B.
    const sameText = 'the same words, typed again in A';
    await page.evaluate(() => { document.querySelector('#composer').value = ''; });
    await page.evaluate(() => { window.__net.sendMode = 'defer'; });
    const beforeRepeat = (await net()).drafts.length;
    await page.click('#composer');
    await page.type('#composer', sameText);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => typeof window.__net.releaseSend === 'function', { timeout: 6000 });
    await page.type('#composer', sameText);
    await page.waitForFunction((text) =>
      window.__net.draftPosts.some((d) => d.peer === 'user:1' && d.text === text), { timeout: 6000 }, sameText);
    await page.click('#chatlist .row[data-peer="user:2"]');
    await page.waitForFunction(() =>
      document.querySelector('#chatlist .row[data-peer="user:2"][aria-current="true"]') !== null, { timeout: 6000 });
    await page.evaluate(() => window.__releasePendingSend());
    await waitSendDone(sameText);
    await sleep(600);
    state = await net();
    assert.ok(!state.drafts.slice(beforeRepeat).some((d) => d.peer === 'user:1' && d.text === ''),
      'a replacement typed in A after the send started suppresses the clear, even when it repeats the sent text: ' +
      JSON.stringify(state.drafts.slice(beforeRepeat)));
    assert.equal(state.drafts.filter((d) => d.peer === 'user:1').at(-1).text, sameText,
      'the synced draft for A stays the replacement, not the sent text');

    // 6. The same suppression for a replacement no text comparison can see: a
    //    space typed in A after the send started trims to nothing locally, and
    //    the composer is on B by the time the send resolves. Only the chat's
    //    draft generation can tell that A was touched.
    await page.click('#chatlist .row[data-peer="user:1"]');
    await page.waitForFunction(() =>
      document.querySelector('#chatlist .row[data-peer="user:1"][aria-current="true"]') !== null, { timeout: 6000 });
    await page.evaluate(() => { document.querySelector('#composer').value = ''; });
    const beforeSpace = (await net()).drafts.length;
    await page.click('#composer');
    await page.type('#composer', 'a send whose replacement is only a space');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => typeof window.__net.releaseSend === 'function', { timeout: 6000 });
    await page.keyboard.type(' ');
    await sleep(400);
    await page.click('#chatlist .row[data-peer="user:2"]');
    await page.waitForFunction(() =>
      document.querySelector('#chatlist .row[data-peer="user:2"][aria-current="true"]') !== null, { timeout: 6000 });
    await page.evaluate(() => window.__releasePendingSend());
    await waitSendDone('a send whose replacement is only a space');
    await sleep(600);
    state = await net();
    assert.ok(!state.drafts.slice(beforeSpace).some((d) => d.peer === 'user:1' && d.text === ''),
      'typing in A after the send started suppresses the clear even when the text trims away: ' +
      JSON.stringify(state.drafts.slice(beforeSpace)));

    // 7. The same-document sign-out and sign-in boundary: the account signed in
    //    while the send was on the wire is not the account the send belongs to,
    //    so that send must not clear a draft under it. The clear carries the
    //    account and scope captured when the send started.
    await page.click('#chatlist .row[data-peer="user:1"]');
    await page.waitForFunction(() =>
      document.querySelector('#chatlist .row[data-peer="user:1"][aria-current="true"]') !== null, { timeout: 6000 });
    await page.evaluate(() => { document.querySelector('#composer').value = ''; });
    await page.click('#composer');
    await page.type('#composer', 'a send that outlives its own account');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => typeof window.__net.releaseSend === 'function', { timeout: 6000 });
    await page.evaluate(async () => {
      await fetch('/test/state', { method: 'POST', body: JSON.stringify({ state: 'need_phone' }) });
    });
    await page.waitForFunction(() => document.querySelector('#login') && !document.querySelector('#login').hidden,
      { timeout: 6000 });
    await page.evaluate(async () => {
      await fetch('/test/state', { method: 'POST', body: JSON.stringify({ state: 'ready', self_id: 5012345679 }) });
    });
    await page.waitForFunction(() => document.querySelector('#app') && !document.querySelector('#app').hidden,
      { timeout: 6000 });
    const beforeSignIn = (await net()).drafts.length;
    await page.evaluate(() => window.__releasePendingSend());
    await waitSendDone('a send that outlives its own account');
    await sleep(600);
    state = await net();
    assert.ok(!state.drafts.slice(beforeSignIn).some((d) => d.peer === 'user:1' && d.text === ''),
      'a send that resolves after a sign-out and sign-in posts no clear under the new account: ' +
      JSON.stringify(state.drafts.slice(beforeSignIn)));

    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    console.log('Draft send order: refused send/retry clear nothing; success clears after the send; a late save cannot restore the sent text; text typed during a pending send is kept; a replacement in A survives a switch to B and a repeated text; typing in A suppresses the clear even when it trims away; a send that outlives its account clears nothing under the next one.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
