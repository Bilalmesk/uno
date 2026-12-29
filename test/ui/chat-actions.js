const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// The extra chat-row menu actions: mute/unmute, copy username, view profile,
// clear history, delete chat and leave a channel/group. The server is a tiny
// in-memory fixture so only confirmed replies change the list, and every
// destructive action must pass through the browser confirmation first.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox'],
  });
  try {
    for (const [width, height, lang] of [[1040, 700, 'en'], [350, 560, 'ar']]) {
      const context = await browser.createBrowserContext();
      await context.overridePermissions(new URL(process.argv[2] || 'http://127.0.0.1:8907/').origin,
        ['clipboard-read', 'clipboard-sanitized-write']);
      try {
        await runLanguage(context, width, height, lang);
      } finally {
        await context.close();
      }
    }
    console.log('Chat row actions: mute/unmute, copy username, view profile, clear history, delete, leave, confirmations, stale scope and Arabic labels passed.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });

async function runLanguage(context, width, height, lang) {
  const ar = lang === 'ar';
  const L = {
    mute: ar ? 'كتم الإشعارات' : 'Mute notifications',
    unmute: ar ? 'إلغاء كتم الإشعارات' : 'Unmute notifications',
    copy: ar ? 'نسخ اسم المستخدم' : 'Copy username',
    profile: ar ? 'عرض ملف المحادثة' : 'View chat profile',
    clear: ar ? 'مسح السجل' : 'Clear history',
    del: ar ? 'حذف المحادثة' : 'Delete chat',
    leaveChannel: ar ? 'مغادرة القناة' : 'Leave channel',
    leaveGroup: ar ? 'مغادرة المجموعة' : 'Leave group',
    cleared: ar ? 'تم مسح السجل.' : 'History cleared.',
    deleted: ar ? 'تم حذف المحادثة.' : 'Chat deleted.',
    left: ar ? 'تمت مغادرة المحادثة.' : 'Left the chat.',
    muted: ar ? 'مكتومة' : 'Muted',
  };
  const page = await context.newPage();
  await page.setViewport({ width, height });
  const errors = [];
  const actions = [];
  let failNext = false;
  let dialogs = [
    dialog('user:1', 'user', 'Bilal Meskine', { pinned: true, username: 'bilalmesk' }, 500),
    dialog('chat:3', 'chat', 'Weekend group', { unread: 4 }, 400),
    dialog('channel:9', 'channel', 'News channel', { username: 'news' }, 300),
    dialog('channel:8', 'channel', 'Project group', { group: true, username: 'project' }, 200),
    dialog('user:2', 'user', 'Karim El Yaagoubi', {}, 150),
    dialog('user:6', 'user', 'Hamza Amrani', {}, 100),
    dialog('user:5012345678', 'user', 'Saved Messages', { self: true }, 50),
  ];
  function dialog(key, kind, title, dialogFields, orderTS) {
    return {
      peer: { key, kind, title, ...dialogFields, ...(dialogFields.username ? {} : {}) },
      dialog: { peer_key: key, unread: 0, folder: 0, pinned: false, mute_until: undefined, ...dialogFields, order_ts: orderTS },
    };
  }
  await page.evaluateOnNewDocument(language => localStorage.setItem('uno-lang', language), lang);
  await page.setRequestInterception(true);
  let messageLoads = 0;
  page.on('request', async req => {
    const url = new URL(req.url());
    if (url.pathname === '/api/messages' && req.method() === 'GET') messageLoads++;
    if (url.pathname !== '/api/dialogs' && url.pathname !== '/api/dialog/action') return req.continue();
    if (url.pathname === '/api/dialogs') {
      return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ dialogs }) });
    }
    const data = JSON.parse(req.postData() || '{}');
    actions.push(data);
    if (failNext) {
      failNext = false;
      return req.respond({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'fixture failure' }) });
    }
    const entry = dialogs.find(d => d.peer.key === data.peer);
    if (entry) {
      if (data.action === 'mute') entry.dialog.mute_until = Math.floor(Date.now() / 1000) + 3600;
      if (data.action === 'unmute') entry.dialog.mute_until = 0;
      if (data.action === 'clear_history') {
        entry.dialog.unread = 0;
        entry.dialog.unread_mark = false;
        entry.dialog.top_message = 0;
      }
      if (data.action === 'delete' || data.action === 'leave') {
        dialogs = dialogs.filter(d => d.peer.key !== data.peer);
      }
    }
    return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });
  page.on('pageerror', error => errors.push(error.message));
  const base = (process.argv[2] || 'http://127.0.0.1:8907/').split('#')[0];
  await page.goto(base + (lang === 'en' ? '#peer=user:1' : ''), { waitUntil: 'networkidle2' });
  await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { visible: true });
  const menu = '#chat-row-menu';
  const item = action => `${menu} [data-chat-action="${action}"]`;
  const row = peer => `#chatlist .row[data-peer="${peer}"]`;
  const visible = () => page.waitForSelector(menu + ':not([hidden])', { visible: true });
  const hidden = () => page.waitForSelector(menu, { hidden: true });
  const backToList = async () => {
    if (await page.$eval('#app', el => el.classList.contains('reading'))) {
      // The rail's Chats button is gone: choosing the folder you are already in
      // leaves the conversation. Dispatched on the element because a menu or
      // dialog opened by the previous step can still cover the sidebar.
      await page.$eval('#folders .chip.active', el => el.click());
      await page.waitForFunction(() => !document.querySelector('#app').classList.contains('reading'));
    }
  };
  const open = async peer => {
    await backToList();
    await page.$eval(row(peer), el => el.scrollIntoView({ block: 'center' }));
    // Let the scroll event's menu dismissal finish before opening the next one.
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    // Open with the keyboard so a row scrolled under the sticky header is
    // not mistaken for a covered element by Puppeteer's pointer check.
    await page.focus(row(peer));
    await page.keyboard.down('Shift');
    await page.keyboard.press('F10');
    await page.keyboard.up('Shift');
    await visible();
  };
  const label = action => page.$eval(item(action), el => el.textContent.trim());
  const activate = async action => { await page.focus(item(action)); await page.keyboard.press('Enter'); };
  // A confirmation that never arrives would otherwise wait out the runner's
  // whole timeout. Capped, it names the missing gate and says whether the
  // request went out behind it.
  const within = (promise, ms, what) => Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('confirmation gate missing: no confirmation appeared for ' + what)), ms)),
  ]);
  const gateMissing = (before, what) => new Error('confirmation gate missing: ' +
    (actions.length > before ? 'request sent without a confirmation' : 'no confirmation appeared') + ' for ' + what);
  // Dismissing a confirmation must send nothing. The count around the click
  // proves it: a request that went out behind the prompt would land here.
  const answer = async accept => {
    await page.waitForSelector('#action-confirm[open]', { timeout: 2500 });
    const text = await page.$eval('#action-confirm-description', el => el.textContent);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'action-confirm-cancel');
    if (accept) await page.click('#action-confirm-approve');
    else await page.keyboard.press('Escape');
    await page.waitForFunction(() => !confirmingAction);
    return text;
  };
  const dismissedConfirm = async (needle, click) => {
    const before = actions.length;
    const seen = answer(false);
    await click();
    let text;
    try {
      text = await within(seen, 3000, needle);
    } catch (err) {
      throw gateMissing(before, needle);
    }
    assert.match(text, needle);
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(actions.length, before, 'dismissing the confirmation sent a request: ' + JSON.stringify(actions.slice(before)));
    return text;
  };
  const acceptedConfirm = async (needle, click) => {
    const before = actions.length;
    const seen = answer(true);
    await click();
    let text;
    try {
      text = await within(seen, 3000, needle);
    } catch (err) {
      throw gateMissing(before, needle);
    }
    assert.match(text, needle);
    return text;
  };
  const toast = expected => page.waitForFunction(value =>
    [...document.querySelectorAll('#toasts .toast')].some(el => el.textContent.trim() === value), {}, expected);

  // Saved Messages has no delete, leave, clear or username actions.
  await open('user:5012345678');
  assert.ok(await page.$(item('mute')));
  for (const absent of ['copy_username', 'view_profile', 'clear_history', 'delete', 'leave']) {
    assert.equal(await page.$(item(absent)), null, `Saved Messages must not offer ${absent}`);
  }
  await page.keyboard.press('Escape');
  await hidden();

  // A private chat row carries the new actions in a stable order.
  await open('user:1');
  assert.equal(await label('mute'), L.mute);
  assert.equal(await label('copy_username'), L.copy);
  assert.equal(await label('view_profile'), L.profile);
  assert.equal(await label('clear_history'), L.clear);
  assert.equal(await label('delete'), L.del);
  assert.equal(await page.$(item('leave')), null);
  assert.equal(await page.$eval(menu, el => {
    const r = el.getBoundingClientRect();
    return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
  }), true, 'menu fits the viewport');

  // A scripted click is not a person. element.click() on a destructive menu
  // item must send nothing and must not even reach the confirmation, which is
  // what the trusted-click guard is for; removing that guard turns this red.
  let scriptedDialog = null;
  const scriptedHandler = async d => { scriptedDialog = d.message(); await d.dismiss(); };
  page.on('dialog', scriptedHandler);
  const beforeScripted = actions.length;
  await page.evaluate(sel => document.querySelector(sel).click(), item('delete'));
  await page.evaluate(() => new Promise(r => setTimeout(r, 250)));
  page.off('dialog', scriptedHandler);
  assert.equal(await page.$('#action-confirm[open]'), null);
  assert.equal(scriptedDialog, null, 'a scripted click must not reach the delete confirmation');
  assert.equal(actions.length, beforeScripted, 'a scripted click must send no request');
  assert.ok(await page.$(item('delete')), 'the menu stays open after a scripted click');
  await page.keyboard.press('Escape');
  await hidden();

  // Copy username writes @username and never changes the chat.
  await open('user:1');
  await page.evaluate(() => navigator.clipboard.writeText('before'));
  await activate('copy_username');
  await hidden();
  await page.waitForFunction(() => navigator.clipboard.readText().then(v => v === '@bilalmesk'));
  await toast(ar ? 'تم النسخ' : 'Copied');
  assert.deepEqual(actions, []);

  // View chat profile opens the profile dialog for the active chat.
  await open('user:1');
  await activate('view_profile');
  await page.waitForSelector('#peer-profile[open]');
  await hidden();
  await page.click('#peer-profile-close');
  await page.waitForFunction(() => !document.querySelector('#peer-profile').open);

  // Mute sends one action, shows the muted marker and changes the label to Unmute.
  await open('user:1');
  await activate('mute');
  await hidden();
  await page.waitForFunction(sel => !!document.querySelector(sel + ' .muted-icon'), {}, row('user:1'));
  assert.equal(await page.$eval(row('user:1') + ' .muted-icon', el => el.getAttribute('aria-label')), L.muted);
  assert.deepEqual(actions.at(-1), { peer: 'user:1', action: 'mute' });
  await open('user:1');
  assert.equal(await label('unmute'), L.unmute);
  await activate('unmute');
  await hidden();
  await page.waitForFunction(sel => !document.querySelector(sel + ' .muted-icon'), {}, row('user:1'));
  assert.deepEqual(actions.at(-1), { peer: 'user:1', action: 'unmute' });
  await open('user:1');
  assert.equal(await label('mute'), L.mute);
  await page.keyboard.press('Escape');
  await hidden();

  // Clear history asks first; dismissing sends nothing.
  const beforeRefresh = actions.length;
  await open('user:1');
  await activate('clear_history');
  await page.waitForSelector('#action-confirm[open]');
  await page.evaluate(() => {
    window.previousDialogs = state.dialogs;
    state.dialogs = state.dialogs.filter(entry => entry.peer.key !== 'user:1');
    renderDialogs();
  });
  await page.click('#action-confirm-approve');
  await page.waitForFunction(() => !confirmingAction);
  assert.equal(await page.evaluate(() => document.activeElement === document.body), false);
  await page.evaluate(() => { state.dialogs = window.previousDialogs; renderDialogs(); });
  assert.equal(actions.length, beforeRefresh, 'removed target cannot be cleared');
  const beforeMissed = actions.length;
  await open('user:1');
  const prompt = answer(false);
  await activate('clear_history');
  let clearQuestion;
  try {
    clearQuestion = await within(prompt, 3000, 'clear history');
  } catch (err) {
    throw gateMissing(beforeMissed, 'clear history');
  }
  await hidden();
  assert.match(clearQuestion, /Bilal Meskine/);
  await page.waitForFunction(() => ![...document.querySelectorAll('#toasts .toast')].some(el => /cleared|مسح السجل/.test(el.textContent)));
  assert.equal(actions.length, beforeMissed, 'dismissing the clear confirmation sends nothing');

  // Accepting clear history sends the action and reloads the active chat.
  const loadsBefore = messageLoads;
  await open('user:1');
  await acceptedConfirm(/Bilal Meskine/, () => activate('clear_history'));
  await hidden();
  await toast(L.cleared);
  assert.deepEqual(actions.at(-1), { peer: 'user:1', action: 'clear_history' });
  await page.waitForFunction(count => state.chatLoad >= count, {}, loadsBefore);
  assert.equal(await page.evaluate(() => state.dialogs.find(d => d.peer.key === 'user:1')?.dialog.unread), 0);

  // Failing action leaves the row alone and shows the error toast.
  failNext = true;
  await open('user:1');
  await activate('mute');
  await hidden();
  await page.waitForSelector('#toasts .toast.bad', { visible: true });
  assert.equal(await page.$(row('user:1') + ' .muted-icon'), null);
  assert.ok(await page.$(row('user:1')), 'the chat stays in the list after a refused mute');

  // A basic group is left rather than deleted, because the call behind it
  // removes this account and the group carries on without you. Leaving a
  // non-active one: row disappears, active chat stays open.
  await open('chat:3');
  assert.equal(await label('leave'), L.leaveGroup);
  assert.equal(await page.$(item('delete')), null, 'a basic group is not deleted');
  // Leaving a basic group clears its history and its downloaded media, so the
  // confirmation has to say both. Pinned exactly, because a warning that can be
  // quietly edited away is not a warning.
  const leaveText = await acceptedConfirm(/Weekend group/, () => activate('leave'));
  if (ar) {
    assert.doesNotMatch(leaveText, /This also clears/, 'the Arabic confirmation must not be English');
    assert.match(leaveText, /مسح سجل المحادثة/, 'the Arabic confirmation says the history is cleared');
  } else {
    assert.equal(leaveText,
      "Leave Weekend group? This also clears the chat's history and downloaded media from your account.",
      'the group leave confirmation must say what it does');
  }
  await hidden();
  await toast(L.left);
  assert.deepEqual(actions.at(-1), { peer: 'chat:3', action: 'leave' });
  await page.waitForSelector(row('chat:3'), { hidden: true });
  assert.equal(await page.$eval('#chat-pane', el => el.hidden), false, 'deleting another chat keeps the open conversation');
  assert.equal(await page.evaluate(() => state.active), 'user:1');

  // A broadcast channel offers Leave channel; a supergroup offers Leave group.
  await open('channel:9');
  assert.equal(await label('leave'), L.leaveChannel);
  assert.equal(await page.$eval(item('leave'), el => el.classList.contains('danger')), true);
  // Leaving a channel clears its history for this account too, so the
  // confirmation says so, in the channel's own noun rather than the group's.
  const channelLeaveText = await acceptedConfirm(/News channel/, () => activate('leave'));
  if (ar) {
    assert.doesNotMatch(channelLeaveText, /will try to clear/, 'the Arabic channel confirmation must not be English');
    assert.match(channelLeaveText, /سيحاول أونو مسح سجل القناة/, 'the Arabic channel confirmation says Uno will try to clear the history');
  } else {
    assert.equal(channelLeaveText,
      "Leave News channel? Uno will try to clear the channel's history and downloaded media from your account.",
      'the channel leave confirmation must say what it does, and not promise a clear it cannot guarantee');
  }
  await hidden();
  await toast(L.left);
  assert.deepEqual(actions.at(-1), { peer: 'channel:9', action: 'leave' });
  await page.waitForSelector(row('channel:9'), { hidden: true });

  await open('channel:8');
  assert.equal(await label('leave'), L.leaveGroup);
  // A supergroup goes through the same channel calls, so it warns too - with
  // the group's noun, because that is what the person is in.
  const superGroupText = await dismissedConfirm(/Project group/, () => activate('leave'));
  if (ar) {
    assert.doesNotMatch(superGroupText, /will try to clear/, 'the Arabic supergroup confirmation must not be English');
    assert.match(superGroupText, /سيحاول أونو مسح سجل المجموعة/, 'the Arabic supergroup confirmation says Uno will try to clear the history');
  } else {
    assert.equal(superGroupText,
      "Leave Project group? Uno will try to clear the group's history and downloaded media from your account.",
      'the supergroup leave confirmation must say what it does, and not promise a clear it cannot guarantee');
  }
  await page.keyboard.press('Escape');
  await hidden();

  // Deleting the chat currently on screen returns to the empty pane.
  await open('user:2');
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => state.active === 'user:2' && !document.querySelector('#chat-pane').hidden);
  await open('user:2');
  await acceptedConfirm(/Karim/, () => activate('delete'));
  await hidden();
  await page.waitForSelector(row('user:2'), { hidden: true });
  assert.equal(await page.$eval('#chat-pane', el => el.hidden), true, 'deleted open chat closes its pane');
  assert.equal(await page.$eval('#empty-chat', el => el.hidden), false);
  assert.equal(await page.$eval('#app', el => el.classList.contains('reading')), false);
  assert.equal(await page.evaluate(() => state.active), null);

  // Stale account scope refuses the new actions too.
  await open('user:6');
  await page.evaluate(() => { accountView.snapshot = { scope: 'other-account' }; });
  const count = actions.length;
  await activate('mute');
  await hidden();
  await page.evaluate(() => { accountView.snapshot = null; });
  assert.equal(actions.length, count, 'stale scope cannot mute');

  // The modal lives outside #app. Session changes must erase the question
  // synchronously, including when the old account id comes back immediately.
  await open('user:6');
  await activate('delete');
  // The trusted click closes the dialog, but its close event has not run.
  // Lose and regain the same owner in that window. The click must expire.
  await page.$eval('#action-confirm-approve', button => {
    button.addEventListener('click', () => {
      const previous = state.status;
      handleEvent('state', { ...previous, self: { ...previous.self, id: 888881 } });
      handleEvent('state', previous);
    }, { once: true });
  });
  await page.click('#action-confirm-approve');
  await page.waitForFunction(() => !confirmingAction);
  assert.equal(actions.length, count, 'owner change invalidates a queued approval');
  for (const transition of ['owner', 'scope', 'switch', 'session', 'failure']) {
    await page.waitForSelector(row('user:6'), { visible: true });
    await open('user:6');
    await activate('delete');
    await page.waitForSelector('#action-confirm[open]');
    assert.match(await page.$eval('#action-confirm-description', el => el.textContent), /Hamza/);
    const retired = await page.evaluate(change => {
      const previous = state.status;
      if (change === 'owner') {
        handleEvent('state', { ...previous, self: { ...previous.self, id: 888881 } });
        handleEvent('state', previous);
      } else if (change === 'scope') {
        const saved = accountView.snapshot;
        applyAccountSnapshot({ ...saved, scope: 'a'.repeat(32) });
        accountView.snapshot = saved;
      } else if (change === 'switch') {
        setAccountSwitchBusy(true);
        setAccountSwitchBusy(false);
      } else if (change === 'session') {
        handleEvent('state', { state: 'phone' });
        handleEvent('state', previous);
      } else {
        bootFailed(new Error('fixture core stopped'));
      }
      document.querySelector('#action-confirm-approve').click();
      return [document.querySelector('#action-confirm').open,
        document.querySelector('#action-confirm-description').textContent];
    }, transition);
    assert.deepEqual(retired, [false, ''], transition + ' retires the question immediately');
    await page.waitForFunction(() => !confirmingAction);
    assert.equal(actions.length, count, transition + ' cannot send the old action');
  }
  await page.goto(base, { waitUntil: 'networkidle2' });
  await page.waitForSelector(row('user:6'), { visible: true });
  await open('user:6');
  await acceptedConfirm(/Hamza/, () => activate('delete'));
  await page.waitForSelector(row('user:6'), { hidden: true });
  assert.deepEqual(actions.slice(count), [{ peer: 'user:6', action: 'delete' }]);
  assert.deepEqual(errors, [], `no page errors in ${lang}`);
}

module.exports = { runLanguage };


