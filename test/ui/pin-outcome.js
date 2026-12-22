const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Pinning a chat used to fail with one sentence for every possible outcome:
// "Could not confirm the update." A refusal and a request that may have gone
// through are different news, and this checks that each one now says what is
// known - and that an uncertain pin is never sent twice.
//
// The fixture answers the action route with the shape the core sends:
// { error, outcome, reason } where outcome is refused, unverified or stale.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox'],
  });
  try {
    for (const [width, height, lang] of [[1040, 700, 'en'], [350, 560, 'ar']]) {
      const context = await browser.createBrowserContext();
      try {
        await runLanguage(context, width, height, lang);
      } finally {
        await context.close();
      }
    }
    console.log('Pin outcome: confirmed, refused with each reason, unverified, stale, unknown refusal, one request per attempt and Arabic copy passed.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });

async function runLanguage(context, width, height, lang) {
  const ar = lang === 'ar';
  const L = {
    pin: ar ? 'تثبيت المحادثة' : 'Pin chat',
    unpin: ar ? 'إلغاء تثبيت المحادثة' : 'Unpin chat',
    pinLimit: ar
      ? 'رفض تيليجرام: وصل هذا الحساب إلى الحد الأقصى للمحادثات المثبّتة.'
      : 'Telegram refused: this account has reached its limit of pinned chats.',
    emptyChat: ar
      ? 'رفض تيليجرام: تحتاج المحادثة مع شخص إلى رسالة واحدة على الأقل قبل تثبيتها.'
      : 'Telegram refused: a chat with a person needs a message before it can be pinned.',
    privateChat: ar
      ? 'رفض تيليجرام: لم تعد عضوًا في تلك المحادثة.'
      : 'Telegram refused: you are no longer in that chat.',
    invalidPeer: ar
      ? 'رفض تيليجرام: تلك المحادثة لم تعد موجودة.'
      : 'Telegram refused: that chat no longer exists.',
    admin: ar
      ? 'رفض تيليجرام: يجب أن تكون مشرفًا في تلك المحادثة لفعل ذلك.'
      : 'Telegram refused: you need to be an admin in that chat to do this.',
    forbidden: ar
      ? 'رفض تيليجرام: لا يمكنك تغيير تلك المحادثة.'
      : 'Telegram refused: you cannot change that chat.',
    genericPin: ar ? 'رفض تيليجرام تثبيت هذه المحادثة.' : 'Telegram refused to pin this chat.',
    genericUnpin: ar ? 'رفض تيليجرام إلغاء تثبيت هذه المحادثة.' : 'Telegram refused to unpin this chat.',
    wait: ar ? 'طلب تيليجرام الانتظار 30 ثانية قبل المحاولة مجددًا.' : 'Telegram asked to wait 30 seconds before trying this again.',
    unverifiedChange: ar
      ? 'تعذّر على أونو تأكيد هذا التغيير. تحقّق من قائمة المحادثات قبل المحاولة مجددًا.'
      : 'Uno could not confirm that change. Check the chat list before trying again.',
    refusedChange: ar ? 'رفض تيليجرام هذا التغيير.' : 'Telegram refused that change.',
    unverifiedPin: ar
      ? 'تعذّر على أونو تأكيد ما إذا كانت المحادثة قد ثُبّتت. تحقّق من قائمة المحادثات قبل المحاولة مجددًا.'
      : 'Uno could not confirm whether the chat was pinned. Check the chat list before trying again.',
    stale: ar
      ? 'تعذّرت قراءة المحادثة، لذلك لم يتغيّر شيء. حاول مرة أخرى.'
      : 'The chat could not be read, so nothing was changed. Try again.',
  };

  const page = await context.newPage();
  await page.setViewport({ width, height });
  const errors = [];
  const actions = [];
  let snapshots = 0;
  // What the action route answers next: { status, body }, or 'ok' to accept.
  let answer = 'ok';
  // Held until released, so a request can be observed while it is in flight.
  let held = null;
  let dialogs = [
    dialog('user:1', 'user', 'Bilal Meskine', {}, 500),
    dialog('user:2', 'user', 'Karim El Yaagoubi', { pinned: true }, 400),
    dialog('user:3', 'user', 'Hamza Amrani', {}, 300),
  ];
  function dialog(key, kind, title, dialogFields, orderTS) {
    return {
      peer: { key, kind, title },
      dialog: { peer_key: key, unread: 0, folder: 0, pinned: false, mute_until: undefined, ...dialogFields, order_ts: orderTS },
    };
  }
  await page.evaluateOnNewDocument(language => localStorage.setItem('uno-lang', language), lang);
  await page.setRequestInterception(true);
  page.on('request', async req => {
    const url = new URL(req.url());
    if (url.pathname === '/api/dialogs' && req.method() === 'GET') {
      snapshots++;
      return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ dialogs }) });
    }
    if (url.pathname !== '/api/dialog/action' || req.method() !== 'POST') return req.continue();
    const data = JSON.parse(req.postData() || '{}');
    actions.push(data);
    if (held) await held;
    if (answer === 'ok') {
      const entry = dialogs.find(d => d.peer.key === data.peer);
      if (entry && data.action === 'pin') entry.dialog.pinned = true;
      if (entry && data.action === 'unpin') entry.dialog.pinned = false;
      return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    }
    return req.respond({
      status: 502,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'fixture failure', ...answer }),
    });
  });
  page.on('pageerror', error => errors.push(error.message));

  const base = (process.argv[2] || 'http://127.0.0.1:8907/').split('#')[0];
  // The narrow Arabic window opens on the list: a chat opened at that width
  // hides the rows the menu belongs to.
  await page.goto(base + (lang === 'en' ? '#peer=user:1' : ''), { waitUntil: 'networkidle2' });
  await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { visible: true });

  const menu = '#chat-row-menu';
  const item = action => `${menu} [data-chat-action="${action}"]`;
  const row = peer => `#chatlist .row[data-peer="${peer}"]`;
  const rowPinned = peer => page.$eval(row(peer), el => !!el.querySelector('.pin'));
  const hidden = () => page.waitForSelector(menu, { hidden: true });
  const backToList = async () => {
    if (await page.$eval('#app', el => el.classList.contains('reading'))) {
      await page.click('.chip[data-folder="all"]');
      await page.waitForFunction(() => !document.querySelector('#app').classList.contains('reading'));
    }
  };
  const open = async peer => {
    await backToList();
    await page.$eval(row(peer), el => el.scrollIntoView({ block: 'center' }));
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.focus(row(peer));
    await page.keyboard.down('Shift');
    await page.keyboard.press('F10');
    await page.keyboard.up('Shift');
    await page.waitForSelector(menu + ':not([hidden])', { visible: true });
  };
  const label = action => page.$eval(item(action), el => el.textContent.trim());
  const activate = async action => { await page.focus(item(action)); await page.keyboard.press('Enter'); };
  const toast = expected => page.waitForFunction(value =>
    [...document.querySelectorAll('#toasts .toast')].some(el => el.textContent.trim() === value), {}, expected);
  const noToast = async (unexpected, why) => {
    const seen = await page.$$eval('#toasts .toast', els => els.map(el => el.textContent.trim()));
    assert.ok(!seen.includes(unexpected), `${why}: ${JSON.stringify(seen)}`);
  };
  const clearToasts = () => page.evaluate(() => { document.querySelectorAll('#toasts .toast').forEach(el => el.remove()); });
  // One attempt: the pin item is offered, the answer arrives, and the count of
  // action requests moves by exactly one. A second request here would be a
  // mutation nobody asked for.
  const attempt = async (peer, action) => {
    const before = actions.length;
    await open(peer);
    await activate(action);
    await hidden();
    await page.waitForFunction(() => true);
    await new Promise(r => setTimeout(r, 250));
    assert.equal(actions.length, before + 1, `expected one ${action} request, saw ${actions.length - before}`);
    return actions[actions.length - 1];
  };

  // The labels still say what the row is: an unpinned chat offers Pin.
  await open('user:1');
  assert.equal(await label('pin'), L.pin);
  await page.keyboard.press('Escape');
  await hidden();
  await open('user:2');
  assert.equal(await label('unpin'), L.unpin);
  await page.keyboard.press('Escape');
  await hidden();

  // A confirmed pin: one request, the row carries the pin, no failure sentence.
  answer = 'ok';
  const pinned = await attempt('user:3', 'pin');
  assert.deepEqual({ peer: pinned.peer, action: pinned.action }, { peer: 'user:3', action: 'pin' });
  await page.waitForFunction(sel => !!document.querySelector(sel), {}, row('user:3') + ' .pin');
  await noToast(L.genericPin, 'a confirmed pin must not report a refusal');

  // Every documented refusal has its own sentence, and none of them moves the row.
  for (const [reason, copy] of [
    ['pin_limit', L.pinLimit],
    ['empty_chat', L.emptyChat],
    ['chat_private', L.privateChat],
    ['peer_invalid', L.invalidPeer],
    ['admin_required', L.admin],
    ['write_forbidden', L.forbidden],
  ]) {
    answer = { outcome: 'refused', reason };
    await attempt('user:2', 'unpin');
    await toast(copy);
    assert.equal(await page.$eval('#toasts .toast', el => el.classList.contains('bad')), true,
      `a refused unpin (${reason}) must read as a failure`);
    assert.equal(await rowPinned('user:2'), true, `a refused unpin (${reason}) must leave the row pinned`);
    await clearToasts();
  }

  // A refusal Telegram named with something this build does not know still says
  // Telegram refused, rather than falling back to the old generic sentence.
  answer = { outcome: 'refused', reason: '' };
  await attempt('user:2', 'unpin');
  await toast(L.genericUnpin);
  await clearToasts();

  // A rate limit keeps its countdown: the refusal is not worth a sentence that
  // throws away the number Telegram gave.
  answer = { outcome: 'refused', reason: '', retry_after: 30 };
  await attempt('user:2', 'unpin');
  await toast(L.wait);
  await clearToasts();

  // Accepted but unconfirmed: the row is not claimed either way, the sentence
  // says so, and the list is refreshed once to settle it. Still one request.
  answer = { outcome: 'unverified' };
  const snapshotsBefore = snapshots;
  await attempt('user:1', 'pin');
  await toast(L.unverifiedPin);
  // Uncertain is not failure: only a refusal or an unread chat is red, so the
  // person is not told a pin failed when it may well have happened.
  assert.equal(await page.$eval('#toasts .toast', el => el.classList.contains('bad')), false,
    'an uncertain pin was reported as a failure');
  await page.waitForFunction(() => true);
  await new Promise(r => setTimeout(r, 250));
  assert.ok(snapshots > snapshotsBefore, 'an uncertain pin must refresh the list to settle it');
  assert.equal(actions.filter(a => a.peer === 'user:1' && a.action === 'pin').length, 1,
    'an uncertain pin was sent twice');
  await clearToasts();

  // Nothing was attempted: the sentence says that, not that the pin failed.
  answer = { outcome: 'stale' };
  await attempt('user:2', 'unpin');
  await toast(L.stale);
  await clearToasts();

  // The same caller runs mark as read and unread: those must not borrow the pin
  // sentences, whatever reason the core sent.
  answer = { outcome: 'unverified' };
  await attempt('user:3', 'mark_unread');
  await toast(L.unverifiedChange);
  await clearToasts();
  answer = { outcome: 'refused', reason: 'pin_limit' };
  await attempt('user:3', 'mark_unread');
  await toast(L.refusedChange);
  await clearToasts();

  // While a pin is in flight the menu does not offer it again: a second press
  // cannot produce a second state.
  let release;
  held = new Promise(resolve => { release = resolve; });
  answer = 'ok';
  await open('user:1');
  await activate('pin');
  await hidden();
  await page.waitForFunction(() => true);
  await open('user:1');
  assert.equal(await page.$(item('pin')), null, 'a pin in flight must not be offered again');
  await page.keyboard.press('Escape');
  await hidden();
  release();
  held = null;
  await page.waitForFunction(() => true);
  await new Promise(r => setTimeout(r, 250));
  assert.equal(actions.filter(a => a.peer === 'user:1' && a.action === 'pin').length, 2,
    'the in-flight pin was sent more than once');

  assert.deepEqual(errors, [], 'the page reported errors');
}
