const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    defaultViewport: { width: 1440, height: 900 },
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.goto(process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');
    // Use real Tab traversal: focusing a history control directly cannot
    // prove it is reachable or that the closed palette is skipped.
    assert.equal(await page.$eval('#overlay', el => el.hidden && getComputedStyle(el).display === 'none'), true);
    let reachedHistory = false;
    for (let step = 0; step < 60; step++) {
      await page.keyboard.press('Tab');
      const target = await page.evaluate(() => ({
        inHistory: Boolean(document.activeElement?.closest('#messages')),
        inPalette: Boolean(document.activeElement?.closest('#overlay')),
      }));
      assert.equal(target.inPalette, false, 'Tab entered the closed search palette');
      reachedHistory ||= target.inHistory;
    }
    assert.ok(reachedHistory, 'Tab did not reach message history');
    // Focus can queue a scroll that arrives just after Enter. Deliver it
    // deterministically, without waiting for scrolling to settle first.
    const more = '#messages .msg-more';
    await page.focus(more);
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => {
      const history = document.querySelector('#messages');
      history.dispatchEvent(new Event('scroll'));
      return !document.querySelector('#message-menu').hidden;
    }), true, 'a queued focus scroll dismissed the keyboard menu');
    await page.waitForFunction(() => document.activeElement.dataset.messageMenuAction === 'reply');
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval(more, el => el === document.activeElement), true);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement.dataset.messageMenuAction === 'reply');
    assert.equal(await page.$eval(more, el => {
      const history = document.querySelector('#messages');
      const bottom = history.getBoundingClientRect().top - 1;
      // Model the trigger leaving the viewport without starting another page load.
      el.getBoundingClientRect = () => new DOMRect(0, bottom - 22, 22, 22);
      try {
        history.dispatchEvent(new Event('scroll'));
        return document.querySelector('#message-menu').hidden;
      } finally {
        delete el.getBoundingClientRect;
      }
    }), true, 'an offscreen trigger kept its menu');
    const rows = await page.$$eval('#chatlist [data-peer]', (els) => els.map((el) => el.dataset.peer));
    assert.ok(rows.length > 2);
    assert.equal((await page.$$('#chatlist [data-peer][tabindex="0"]')).length, 1);
    await page.focus('#chatlist [data-peer][tabindex="0"]');
    const readRequests = [];
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/read') readRequests.push(JSON.parse(req.postData()));
    });
    const active = () => page.evaluate(() => state.active);
    const focused = () => page.evaluate(() => document.activeElement.dataset.peer);
    const original = await active();
    await page.keyboard.press('Home');
    assert.equal(await focused(), rows[0]);
    await page.keyboard.press('ArrowDown');
    assert.equal(await focused(), rows[1]);
    await page.keyboard.press('End');
    assert.equal(await focused(), rows.at(-1));
    assert.equal(await active(), original, 'focus alone opened a chat');
    assert.equal(readRequests.length, 0, 'focus alone marked a chat read');
    await page.keyboard.press('Enter');
    await page.waitForFunction((peer) => state.active === peer, {}, rows.at(-1));
    assert.equal(await focused(), rows.at(-1), 'focus was lost during rerender');
    assert.equal(await page.$eval('#chatlist [aria-current="true"]', (el) => el.dataset.peer), rows.at(-1));
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Space');
    await page.waitForFunction((peer) => state.active === peer, {}, rows.at(-2));
    assert.equal(await focused(), rows.at(-2));
    await page.focus('#composer');
    await page.keyboard.press('Space');
    assert.equal(await page.$eval('#composer', (el) => el.value), ' ');
    assert.equal(await active(), rows.at(-2));
    await page.waitForFunction(() => state.pendingHistory === null);
    await page.setViewport({ width: 680, height: 650 });
    assert.equal(await page.$eval('.list', (el) => getComputedStyle(el).display), 'none');
    assert.equal(await page.$('[data-nav="search"]'), null);
    const beforeBack = readRequests.length;
    // Below the breakpoint the sidebar is hidden with the list, so the way back
    // is the chat header's back control, not the folder list.
    assert.equal(await page.$eval('#chat-back', el => getComputedStyle(el).display !== 'none'), true);
    await page.click('#chat-back');
    assert.notEqual(await page.$eval('.list', (el) => getComputedStyle(el).display), 'none');
    assert.equal(await focused(), rows.at(-2));
    assert.equal(await active(), rows.at(-2));
    assert.equal(await page.$eval('#composer', (el) => el.value), ' ');
    assert.equal(readRequests.length, beforeBack, 'returning to the list cannot mark another chat read');
    await page.click('#search');
    await page.waitForFunction(() => document.activeElement.id === 'palette-input');
    await page.keyboard.press('Escape');
    await page.keyboard.down('Control');
    await page.keyboard.press('k');
    await page.keyboard.up('Control');
    await page.waitForFunction(() => !document.querySelector('#overlay').hidden);
    await page.keyboard.press('Escape');
    const delayedReads = await page.evaluate(async () => {
      const originalFetch = window.fetch;
      let releaseHistory;
      let reads = 0;
      window.fetch = (url, options) => {
        const path = new URL(url, location.href);
        if (path.pathname === '/api/read') {
          reads++;
          return Promise.resolve(Response.json({}));
        }
        if (path.pathname !== '/api/messages') return originalFetch(url, options);
        if (path.searchParams.has('cached')) return Promise.resolve(Response.json({ messages: [] }));
        return new Promise((resolve) => { releaseHistory = () => resolve(Response.json({
          messages: [{ peer_key: 'user:1', msg_id: 777, text: 'Synthetic late history', ts: 1700000000 }],
        })); });
      };
      try {
        const pending = openPeer('user:1');
        document.querySelector('#folders .chip.active').click();
        releaseHistory();
        await pending;
        return reads;
      } finally { window.fetch = originalFetch; }
    });
    assert.equal(delayedReads, 0, 'chat history arriving after Back cannot send a read receipt');
    // A plain selection should keep the list intact, including its avatars
    // and focused row. Test node identity rather than timing on a busy runner.
    await page.setViewport({ width: 1440, height: 900 });
    const refresh = await page.evaluate(async () => {
      const list = document.querySelector('#chatlist');
      const originalFetch = window.fetch;
      const reads = [];
      const avatars = new Set();
      window.fetch = (url, options) => {
        const path = new URL(url, location.href);
        if (path.pathname === '/api/avatar-b64') {
          avatars.add(path.searchParams.get('peer'));
          return Promise.resolve(Response.json({}));
        }
        if (path.pathname === '/api/read') {
          reads.push(JSON.parse(options.body).peer);
          return Promise.resolve(Response.json({}));
        }
        if (path.pathname !== '/api/messages') return originalFetch(url, options);
        const peer = path.searchParams.get('peer');
        return Promise.resolve(Response.json({ messages: [
          { peer_key: peer, msg_id: 1, ts: 1700000000, text: 'Synthetic ' + peer },
        ] }));
      };
      const dialogs = Array.from({ length: 80 }, (_, i) => {
        const id = 1000 + i, key = 'user:' + id;
        return { peer: { key, id, kind: 'user', title: 'Chat ' + id },
          dialog: { peer_key: key, unread: 0, top_message: 1, folder: 0 },
          last: { peer_key: key, msg_id: 1, ts: 1700000000, text: 'Hello' } };
      });
      // An account that has used Saved Messages reports that dialog, so the list
      // draws the real row rather than the one it invents before the chat exists
      // (#418). It is the last row here, which is why the indices below still
      // name the same chats.
      const selfKey = 'user:' + state.status.self.id;
      dialogs.push({ peer: { key: selfKey, id: state.status.self.id, kind: 'user',
          title: 'Saved Messages', self: true },
        dialog: { peer_key: selfKey, unread: 0, top_message: 0, folder: 0 },
        last: null });
      applyDialogs({ dialogs });
      const target = list.children[55];
      const avatar = list.children[54].querySelector('.avatar');
      target.focus();
      const scroll = list.scrollTop;
      // A real activation only changes which row is selected. Detect scans
      // of unrelated previews without a machine-dependent timing threshold.
      const unrelated = dialogs[40].last;
      const text = unrelated.text;
      let scans = 0;
      Object.defineProperty(unrelated, 'text', { configurable: true, get() { scans++; return text; } });
      target.click();
      const immediate = state.active === target.dataset.peer && target.getAttribute('aria-current') === 'true';
      await new Promise(resolve => setTimeout(resolve, 0));
      // The local confirmation and Telegram's echo can carry the same badge.
      // Advance the cursor, but leave other conversations' previews alone.
      const beforeReceipt = scans;
      const receipt = { peer_key: 'user:1001', read_inbox: 1, unread: 0 };
      handleEvent('dialog_meta', receipt);
      handleEvent('dialog_meta', receipt);
      const quietReceipt = scans === beforeReceipt && dialogs[1].dialog.read_inbox === 1 &&
        dialogs[1].dialog.read_provisional === 1;
      Object.defineProperty(unrelated, 'text', { configurable: true, value: text, writable: true });
      const retained = document.activeElement === target && avatar.isConnected;
      const stable = scroll > 0 && list.scrollTop === scroll;
      const selected = [...list.querySelectorAll('.active[aria-current="true"]')].map(row => row.dataset.peer);
      const tabs = [...list.querySelectorAll('[tabindex="0"]')].map(row => row.dataset.peer);
      // A receipt or arrival must not detach the focused row or redraw the
      // rest of the list. Scrolling to a row should still fetch its picture.
      handleEvent('dialog_meta', { peer_key: 'user:1001', unread: 3 });
      const updated = list.children[1].querySelector('.badge')?.textContent;
      handleEvent('message', { peer_key: 'user:1001', message: {
        peer_key: 'user:1001', msg_id: 2, ts: 1750000000, text: 'New message' } });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const patch = target.isConnected && avatar.isConnected && document.activeElement === target &&
        list.firstElementChild.dataset.peer === 'user:1001' && updated === '3';
      const lazy = avatars.has('user:1055') && avatars.size < dialogs.length;
      // A changed preview must not be skipped even if peer keys are equal.
      dialogs[54].last.text = 'New preview';
      await openPeer('user:1056');
      const preview = list.children[54].querySelector('.row-preview').textContent;
      const row = list.children[54];
      accountView.snapshot = { ...accountView.snapshot, scope: 'second-profile' };
      renderDialogs();
      const isolated = !row.isConnected;
      // The selection path must refuse a snapshot from the profile we just
      // left. Click a row that belongs to the old scope: it has to be detached
      // by the full render, not marked selected where it stands.
      const staleRow = list.children[55];
      const staleConnected = staleRow.isConnected;
      const readsBeforeStale = [...reads];
      accountView.snapshot = { ...accountView.snapshot, scope: 'first-profile' };
      staleRow.click();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const staleDetached = staleConnected && !staleRow.isConnected;
      return { immediate, scans, quietReceipt, retained, stable, selected, tabs, preview, isolated, staleDetached,
        reads: readsBeforeStale, patch, lazy };
    });
    assert.deepEqual(refresh, {
      immediate: true, scans: 0, quietReceipt: true, retained: true, stable: true, selected: ['user:1055'], tabs: ['user:1055'],
      preview: 'New preview', isolated: true, staleDetached: true, patch: true, lazy: true,
      reads: ['user:1055', 'user:1056'],
    });
    const native = await page.evaluate(async () => {
      const routes = [];
      window.ipc = { postMessage(raw) {
        const req = JSON.parse(raw);
        const url = new URL(req.path, location.href);
        const params = url.searchParams;
        const peer = params.get('peer');
        if (url.pathname === '/api/messages') routes.push([
          req.account_scope, params.get('open'), params.has('cached'), params.get('around'),
        ]);
        const messages = [{ peer_key: peer, msg_id: Number(params.get('around')) || 1, text: 'Cached', ts: 1700000000 }];
        queueMicrotask(() => window.__unoReply(req.id, 200, { messages }, req.account_scope));
      } };
      await openPeer('user:1055');
      await openPeer('user:1055', 32);
      const row = state.dialogs.find(d => d.peer.key === 'user:1055');
      Object.assign(row.dialog, { unread: 2, read_inbox: 20, top_message: 22 });
      await openPeer('user:1055');
      return routes;
    });
    assert.deepEqual(native, [
      ['first-profile', '1', true, null], ['first-profile', '1', false, null],
      ['first-profile', null, false, '32'], ['first-profile', '1', false, '21'],
    ]);
    console.log('Chat navigation keeps focus, opens only on activation, and leaves the composer alone.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
