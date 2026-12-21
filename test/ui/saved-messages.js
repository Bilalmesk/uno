const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Saved Messages as a chat in the list (#418). The fixture is a signed-in
// account that has never saved anything, so there is no self dialog and the
// list has to draw the row from the account's own verified self peer. Then the
// real dialog arrives, the way the core reports it after the first save, and
// there must still be one row - the same chat, not a second one.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const TARGET = process.argv[2] || 'http://127.0.0.1:8949/#peer=user:1';
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 820 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const SELF_KEY = 'user:5012345678';
  const rowOf = (key) => page.evaluate((k) => {
    const row = document.querySelector(`#chatlist .row[data-peer="${k}"]`);
    if (!row) return null;
    return {
      name: row.querySelector('.row-name')?.textContent,
      preview: row.querySelector('.row-preview')?.textContent,
      bookmark: !!row.querySelector('[data-saved-avatar]'),
      initials: !!row.querySelector('[data-avatar]'),
      archive: !!row.querySelector('[data-row-archive]'),
      menu: row.hasAttribute('aria-haspopup'),
      active: row.classList.contains('active'),
      current: row.getAttribute('aria-current'),
    };
  }, key);
  const count = () => page.evaluate((k) => document.querySelectorAll(`#chatlist .row[data-peer="${k}"]`).length, SELF_KEY);
  try {
    await page.goto(TARGET, { waitUntil: 'networkidle2' });
    await page.waitForFunction(() => state.status?.state === 'ready');
    await page.waitForSelector('#chatlist .row[data-peer]', { visible: true });

    // 1. The row exists before the chat does, named and drawn as a bookmark.
    const fresh = await rowOf(SELF_KEY);
    assert.ok(fresh, 'the Saved Messages row is in the list before the self dialog exists');
    assert.equal(fresh.name, 'Saved Messages', `the row is named for the chat: ${fresh.name}`);
    assert.equal(fresh.bookmark, true, 'the avatar slot holds the bookmark');
    assert.equal(fresh.initials, false, 'no photo is fetched and no initials are invented for it');
    assert.equal(fresh.preview, 'No messages yet', `the preview says there is nothing yet: ${fresh.preview}`);
    assert.equal(fresh.archive, false, 'a row with no dialog behind it offers no archive button');
    assert.equal(fresh.menu, false, 'and no context menu: pin, mute and delete need the dialog');
    const above = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#chatlist .row[data-peer]')];
      const at = rows.findIndex((r) => r.dataset.peer === 'user:5012345678');
      return { at, above: rows.slice(0, at).map((r) => r.dataset.peer),
        pinnedAbove: rows.slice(0, at).filter((r) => r.querySelector('.pin')).length };
    });
    assert.equal(above.at, above.pinnedAbove,
      `it is the first row of the recency list, below the pins: ${JSON.stringify(above)}`);
    assert.ok(above.at <= 1, `it is at the top of the list: ${JSON.stringify(above)}`);

    // 1a. The list is not empty, so it does not say it is: with nothing but
    // this row, the empty label must not be there beside it.
    const lonely = await page.evaluate(() => {
      const dialogs = state.dialogs;
      state.dialogs = [];
      try {
        renderDialogs();
        return { empty: document.querySelector('#chatlist .hit-empty')?.textContent || '',
          rows: document.querySelectorAll('#chatlist .row[data-peer]').length };
      } finally { state.dialogs = dialogs; renderDialogs(); }
    });
    assert.equal(lonely.empty, '', `no empty label beside the one row: ${lonely.empty}`);
    assert.equal(lonely.rows, 1, `and it is the only row: ${lonely.rows}`);

    // 1b. The row is drawn from a verified signed-in account and nothing else:
    // signed out there is no self peer, so there is no row.
    const signedOut = await page.evaluate((k) => {
      const status = state.status;
      state.status = { ...status, state: 'need_phone' };
      try { renderDialogs(); return !!document.querySelector(`#chatlist .row[data-peer="${k}"]`); }
      finally { state.status = status; renderDialogs(); }
    }, SELF_KEY);
    assert.equal(signedOut, false, 'signed out, there is no row');
    assert.equal(await page.evaluate((k) => !!document.querySelector(`#chatlist .row[data-peer="${k}"]`), SELF_KEY), true,
      'and it comes back when the account is usable again');

    // 2. It is the real chat: opening it and sending uses the account's self
    // peer, not a made-up one.
    await page.click(`#chatlist .row[data-peer="${SELF_KEY}"]`);
    await page.waitForFunction(() => state.active === 'user:5012345678');
    const header = await page.evaluate(() => document.querySelector('#chat-title')?.textContent);
    assert.equal(header, 'Saved Messages', `the header names the chat: ${header}`);
    await page.click('#composer');
    await page.keyboard.type('note to self');
    const sent = await page.evaluate(async () => {
      const before = (await (await fetch('/api/_stats')).json()).sent_bodies?.length || 0;
      sendMessage();
      for (let i = 0; i < 60; i += 1) {
        const bodies = (await (await fetch('/api/_stats')).json()).sent_bodies || [];
        if (bodies.length > before) return bodies[bodies.length - 1];
        await new Promise((r) => setTimeout(r, 100));
      }
      return null;
    });
    assert.ok(sent, 'the message was sent');
    assert.equal(sent.peer, SELF_KEY, `the send went to the account's own peer: ${sent.peer}`);
    assert.equal(sent.text, 'note to self', `the text went out: ${sent.text}`);

    // 3. The real dialog arrives. One row, the same chat, still selected, and
    // now it carries the actions the dialog brings.
    await page.evaluate(() => fetch('/test/saved-dialog', { method: 'POST' }));
    await page.evaluate(() => refreshDialogs());
    await page.waitForFunction(() => state.dialogs.some((d) => d.peer.key === 'user:5012345678'));
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(await count(), 1, 'there is exactly one Saved Messages row after the dialog syncs');
    const synced = await rowOf(SELF_KEY);
    assert.equal(synced.name, 'Saved Messages', 'the row keeps its name');
    assert.equal(synced.archive, true, 'the archive action arrives with the dialog');
    assert.equal(synced.menu, true, 'and so does the context menu');
    assert.equal(synced.active, true, `the selection survived the swap: ${synced.active}`);
    assert.equal(synced.current, 'true', 'and it is still the current row');
    assert.equal(await page.evaluate(() => state.active), SELF_KEY, 'the open chat is still the same chat');

    // 4. A folder that does not match it hides the row - and the account menu
    // is the reachable path there, so it still opens the chat.
    await page.evaluate(() => { state.folder = 'groups'; renderDialogs(); });
    assert.equal(await page.evaluate((k) => !!document.querySelector(`#chatlist .row[data-peer="${k}"]`), SELF_KEY), false,
      'a groups folder does not show the Saved Messages row');
    const shortcut = await page.evaluate(async () => {
      // The account menu needs an account list; this fixture serves none, so the
      // harness installs the shape the page accepts rather than skipping the
      // path the row is unreachable from a folder without.
      accountView.snapshot = { scope: '0123456789abcdef0123456789abcdef', active: 'primary',
        profiles: [{ id: 'primary', label: 'Bilal' }] };
      document.querySelector('#btn-me').click();
      await new Promise((r) => setTimeout(r, 100));
      const button = document.querySelector('#account-switch-saved');
      return { open: document.querySelector('#account-switcher').open,
        visible: !!button && !button.hidden, label: button?.textContent?.trim() };
    });
    assert.equal(shortcut.open, true, 'the account menu opened');
    assert.equal(shortcut.visible, true, 'the account menu still reaches Saved Messages');
    await page.evaluate(() => document.querySelector('#account-switch-saved').click());
    await page.waitForFunction(() => state.active === 'user:5012345678' && !document.querySelector('#account-switcher').open);
    await page.evaluate(() => { state.folder = 'all'; renderDialogs(); });


    // 6. Compact and right-to-left draw the same row.
    await page.evaluate(() => {
      document.documentElement.dir = 'rtl';
      document.documentElement.lang = 'ar';
      document.documentElement.classList.add('compact');
      renderDialogs();
    });
    const rtl = await page.evaluate((k) => {
      const row = document.querySelector(`#chatlist .row[data-peer="${k}"]`);
      const box = row.getBoundingClientRect();
      return { name: row.querySelector('.row-name')?.textContent, width: box.width, height: box.height,
        bookmark: !!row.querySelector('[data-saved-avatar]') };
    }, SELF_KEY);
    assert.equal(rtl.bookmark, true, 'the bookmark is still drawn in compact Arabic');
    assert.ok(rtl.width > 0 && rtl.height > 0, `the row has a box: ${JSON.stringify(rtl)}`);

    assert.deepEqual(errors, [], `no page errors: ${errors.join(' | ')}`);
    console.log('saved-messages: ok');
  } finally {
    await page.close();
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
