const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.goto(process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');
    const actual = await page.evaluate(async () => {
      const pending = [];
      const marked = [];
      const fetchOriginal = window.fetch;
      window.fetch = (url, init) => {
        const target = new URL(url, location.href);
        if (target.pathname === '/api/messages') {
          if (target.searchParams.has('cached')) return Promise.resolve(Response.json({ messages: [] }));
          return new Promise((resolve) => pending.push({ target, resolve }));
        }
        if (target.pathname === '/api/read') {
          marked.push(JSON.parse(init.body));
          return Promise.resolve(Response.json({}));
        }
        return fetchOriginal(url, init);
      };
      const msg = (peer_key, msg_id) => ({ peer_key, msg_id, out: true, text: 'Synthetic message', ts: 1700000000 });
      const answer = (i, ids, boundary) => {
        const { target, resolve } = pending[i];
        resolve(Response.json({
          messages: ids.map((id) => msg(target.searchParams.get('peer'), id)),
          read_outbox: boundary,
        }));
      };

      // A → B → A means comparing just peer keys cannot identify stale loads.
      const oldA = openPeer('user:1');
      const oldB = openPeer('user:2');
      const currentA = openPeer('user:1');
      handleEvent('read', { peer_key: 'user:1', max_id: 410 });
      answer(2, [406, 411], 404);
      await currentA;
      const ticks = [...document.querySelectorAll('#messages .tick')].map((el) => el.classList.contains('read'));
      answer(1, [222], 222);
      await oldB;
      answer(0, [404], 404);
      await oldA;
      const ids = state.messages.map((m) => m.msg_id);
      const b = openPeer('user:2');
      answer(3, [406], 200);
      await b;
      const otherTick = document.querySelector('#messages .tick').classList.contains('read');

      state.hasMore = true;
      const oldPage = loadOlder();
      const newA = openPeer('user:1');
      answer(5, [406, 411], 404);
      await newA;
      answer(4, [111], 111);
      await oldPage;
      const afterOlder = state.messages.map((m) => m.msg_id);

      const beforeReset = openPeer('user:1');
      handleEvent('reset', {});
      answer(6, [411], 411);
      await beforeReset;
      return { ticks, ids, otherTick, afterOlder, marked, afterReset: state.messages.length };
    });
    assert.deepEqual(actual, {
      ticks: [true, false],
      ids: [406, 411],
      otherTick: false,
      afterOlder: [406, 411],
      marked: [
        { peer: 'user:1', max_id: 411 },
        { peer: 'user:2', max_id: 406 },
        { peer: 'user:1', max_id: 411 },
      ],
      afterReset: 0,
    });
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');
    const preview = await page.evaluate(async () => {
      const held = new Map();
      const marked = [];
      const original = window.fetch;
      const message = (peer_key, msg_id, text) => ({ peer_key, msg_id, sender_key: peer_key, text, ts: 1700000000 });
      const data = (...messages) => ({ messages });
      const respond = (peer, cached, body, status = 200) => {
        held.get(peer + ':' + cached).shift()(Response.json(body, { status }));
      };
      window.fetch = (url, init) => {
        const target = new URL(url, location.href);
        if (target.pathname === '/api/messages') {
          const key = target.searchParams.get('peer') + ':' + target.searchParams.has('cached');
          return new Promise((resolve) => {
            if (!held.has(key)) held.set(key, []);
            held.get(key).push(resolve);
          });
        }
        if (target.pathname === '/api/read') {
          marked.push(JSON.parse(init.body));
          return Promise.resolve(Response.json({}));
        }
        return original(url, init);
      };
      const waitForBubble = async (id) => {
        const until = Date.now() + 1000;
        while (!document.querySelector(`#messages .msg[data-id="${id}"]`) && Date.now() < until) {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      };
      const previewA = openPeer('user:1');
      const a = message('user:1', 301, 'A from cache');
      respond('user:1', true, data(a));
      await waitForBubble(a.msg_id);
      const beforeNetwork = document.querySelector('#messages .msg')?.textContent.includes('A from cache');
      const readBeforeNetwork = marked.length;
      const bubbleA = document.querySelector('#messages .msg');
      respond('user:1', false, data(a));
      await previewA;
      const unchangedBubble = bubbleA === document.querySelector('#messages .msg');

      const slowB = openPeer('user:2');
      const expiredA = openPeer('user:1');
      const b = message('user:2', 302, 'B from cache');
      respond('user:2', true, data(b));
      respond('user:1', true, data(a));
      await waitForBubble(a.msg_id);
      const wrongChat = document.querySelector('#messages').textContent.includes('B from cache');
      respond('user:2', false, data(b));
      await slowB;
      respond('user:1', false, { error: 'Synthetic offline' }, 502);
      await expiredA;
      return {
        beforeNetwork, readBeforeNetwork, unchangedBubble, wrongChat,
        afterFailure: document.querySelector('#messages .msg')?.textContent.includes('A from cache'),
        retryHint: [...document.querySelectorAll('.toast')].some((node) => node.textContent.includes('Reload history')),
        marked,
      };
    });
    assert.deepEqual(preview, {
      beforeNetwork: true,
      readBeforeNetwork: 0,
      unchangedBubble: true,
      wrongChat: false,
      afterFailure: true,
      retryHint: true,
      marked: [{ peer: 'user:1', max_id: 301 }],
    });
    const viewport = await page.evaluate(() => {
      const box = document.querySelector('#messages');
      state.searchTarget = 0;
      state.hasMore = false;
      state.messages = Array.from({ length: 50 }, (_, i) => ({
        msg_id: 1000 + i, peer_key: state.active, out: true,
        text: 'Synthetic history row ' + i, ts: 1700000000 + i,
      }));
      state.pinBottom = true;
      renderMessages();
      const anchor = () => box.querySelector('.msg[data-id="1024"]');
      const top = () => anchor().getBoundingClientRect().top;
      box.scrollTop += top() - box.getBoundingClientRect().top - 15;
      const before = top();
      appendMessage({ ...state.messages[18], text: 'Expanded older edit\n'.repeat(20) });
      const driftAfterEdit = top() - before;
      scrollToLatest();
      renderMessages();
      const latestGap = box.scrollHeight - box.scrollTop - box.clientHeight;
      // Using Jump must not force the next redraw to the bottom after the
      // reader has deliberately gone back into history.
      scrollToLatest();
      box.scrollTop += top() - box.getBoundingClientRect().top - 15;
      const beforeSecondEdit = top();
      appendMessage({ ...state.messages[18], text: 'Short again' });
      const driftAfterJump = top() - beforeSecondEdit;
      return { driftAfterEdit, latestGap, driftAfterJump };
    });
    assert.ok(Math.abs(viewport.driftAfterEdit) <= 2, 'History moved after an edit above the viewport: ' + viewport.driftAfterEdit);
    assert.ok(viewport.latestGap <= 2, 'A redraw must still follow the newest messages when at the bottom');
    assert.ok(Math.abs(viewport.driftAfterJump) <= 2, 'Jump must not pin a later history redraw');
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');
    const receipt = await page.evaluate(async () => {
      const row = state.dialogs.find((d) => d.peer.key === 'user:1').dialog;
      Object.assign(row, { top_message: 501, unread: 2, read_inbox: 499 });
      const temporary = {peer_key:'user:1', msg_id:1000000000004, text:'Sending', out:true, ts:1700000000};
      touchDialog('user:1', temporary);
      const pending = [row.top_message, state.dialogs.find(d => d.peer.key === 'user:1').last.msg_id];
      const initialChat = state.active;
      state.active = 'user:2';
      const arriving = {peer_key:'user:1', msg_id:502, text:'Arrived', out:false, ts:1700000001};
      const receive = () => handleEvent('message', {peer_key:arriving.peer_key, message:arriving});
      receive();
      receive();
      handleEvent('dialog_meta', {peer_key:'user:1', read_through:501, read_inbox:501, unread:0});
      const afterPending = [row.top_message, row.unread, state.dialogs.find(d => d.peer.key === 'user:1').last.msg_id];
      state.active = initialChat;
      // An unread chat no longer marks itself read on open — the unread-jump
      // flow owns that and the reader's walk to the bottom. The receipt
      // guards below are about the read call itself, so this chat's floor
      // sits at its top: fully seen, but with an unread receipt to renew.
      Object.assign(row, {top_message:501, unread:2, read_inbox:501});
      touchDialog('user:1', temporary);
      const original = window.fetch;
      const calls = [];
      let finish;
      window.fetch = (url, init) => {
        const target = new URL(url, location.href);
        if (target.pathname === '/api/messages') {
          const messages = [501, 1000000000004].map((msg_id) => ({
            msg_id, peer_key: 'user:1', text: 'Synthetic receipt', ts: 1700000000,
          }));
          return Promise.resolve(Response.json({ messages }));
        }
        if (target.pathname === '/api/read') {
          calls.push(JSON.parse(init.body));
          return new Promise((resolve) => { finish = resolve; });
        }
        return original(url, init);
      };
      const settle = async (status) => {
        finish(Response.json({ ok: status === 200 }, { status }));
        await new Promise((resolve) => setTimeout(resolve, 20));
      };
      await openPeer('user:1');
      const before = row.unread;
      await settle(502);
      const refused = row.unread;
      await openPeer('user:1');
      Object.assign(row, { top_message: 502, unread: 3 });
      await settle(200);
      handleEvent('dialog_meta', {peer_key: 'user:1', read_through: 501, unread: 0, read_inbox: 501});
      const newer = row.unread;
      Object.assign(row, { top_message: 501, unread: 2, read_inbox: 501 });
      await openPeer('user:1');
      const originalAccount = accountView.snapshot;
      accountView.snapshot = { scope: 'a different account' };
      await settle(200);
      const switched = row.unread;
      accountView.snapshot = originalAccount;
      await openPeer('user:1');
      await settle(200);
      const ackOnly = row.unread;
      // The guard before the request, not after it: with a switch already in
      // flight when the chat opens there is no read request at all. Deleting
      // sameSession() from the read path turns this from 0 into 1.
      accountView.changing = true;
      const beforeChanging = calls.length;
      await openPeer('user:1');
      await new Promise((resolve) => setTimeout(resolve, 50));
      const duringSwitch = calls.length - beforeChanging;
      accountView.changing = false;
      const event = {peer_key:'user:1', read_through:501, read_inbox:501, unread:0};
      window.__unoEvent('dialog_meta', event, 'retired');
      const retired = row.unread;
      window.__unoEvent('dialog_meta', event);
      const accepted = row.unread;
      Object.assign(row, {top_message:1000000000004, read_inbox:1000000000004, unread:2});
      window.__unoEvent('dialog_meta', event);
      const repaired = [row.top_message, row.read_inbox, row.unread];
      // A relogin can change identity without replacing the desktop profile.
      accountView.snapshot = {scope:'unchanged-profile'};
      const oldID = state.status.self.id;
      const open = openPeer('user:1');
      state.status.self.id = oldID + 1;
      await open;
      state.status.self.id = oldID;
      accountView.snapshot = originalAccount;
      return { calls, before, refused, newer, switched, pending, afterPending, ackOnly, duringSwitch, retired, accepted, repaired };
    });
    assert.deepEqual(receipt, {
      calls: Array(4).fill({peer: 'user:1', max_id: 501}),
      before: 2, refused: 2, newer: 3, switched: 2, pending: [501,1000000000004], afterPending:[502,3,502],
      ackOnly: 2, duringSwitch: 0, retired: 2, accepted: 0, repaired: [501,501,0],
    });
    const empty = await page.evaluate(async () => {
      const calls = [];
      window.fetch = async (url) => {
        calls.push(new URL(url, location.href).pathname);
        return Response.json({ dialogs: [] });
      };
      handleEvent('dialogs', null);
      await new Promise(resolve => setTimeout(resolve, 0));
      return calls;
    });
    assert.deepEqual(empty, ['/api/dialogs'], 'an empty sync event does not start another sync');
    console.log('Chat history previews local messages, skips identical redraws, and ignores stale loads without marking previews read.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
