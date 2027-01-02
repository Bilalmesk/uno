const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Landing on the first unread message is a scroll position in the reader's own
// chat, not a window on somebody else's. The pane used to carry the same class
// for both, and that class hides the composer, the jump button and the message
// actions - so every group and channel with unread messages opened with no way
// to type, react or reply until the reader found "Back to latest".
//
// The landing also has to show the boundary it is named for: the divider, with
// the last read message above it on screen. It has to exist for a chat whose
// read floor is zero, and it cannot skip the reader's own messages.
//
// The jump button is placed from the top edge of whatever is actually below the
// list. It used a fixed offset, so a grown composer covered it and a hidden
// composer let it float down over the bar underneath.
const url = process.argv[2] || 'http://127.0.0.1:8945/#peer=user:2';
const GROUP = 'channel:900';
// A chat that has never been read: the floor is zero, and the first message is
// one of his own, which is the boundary the divider used to skip.
const FRESH = 'channel:901';

// Saved Messages is the account's own chat and has no unread side. Its key is
// only known once the page says who is signed in.
let savedKey = null;
const PEER = { key: GROUP, id: 900, kind: 'channel', group: true, broadcast: false, title: 'Unread megagroup' };
const FRESH_PEER = { key: FRESH, id: 901, kind: 'channel', group: true, broadcast: false, title: 'Never opened' };
// 581..600 are read, 601..621 are not, so the landing is 601.
const IDS = Array.from({ length: 41 }, (_, i) => 581 + i);
const FRESH_IDS = Array.from({ length: 12 }, (_, i) => 1 + i);
const row = (id, key = GROUP, floor = 600) => ({
  peer_key: key, msg_id: id, sender_key: id % 5 === 0 ? 'user:1' : 'user:2',
  ts: 1700000000 - Math.abs(floor + 40 - id) * 30, text: `line ${id}`, media_kind: '', media_json: '',
  out: key === FRESH ? id === 1 : id % 5 === 0, reply_to: 0, edit_ts: 0,
});

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: { width: 1100, height: 760 },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  try {
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const u = new URL(request.url());
      const asked = u.searchParams.get('peer');
      const saved = asked !== null && asked === savedKey;
      if (u.pathname !== '/api/messages' || (asked !== GROUP && asked !== FRESH && !saved)) return request.continue();
      const fresh = asked === FRESH || saved;
      const all = fresh ? FRESH_IDS : IDS;
      const floor = fresh ? 0 : 600;
      const around = Number(u.searchParams.get('around') || 0);
      const before = Number(u.searchParams.get('before') || 0);
      const after = Number(u.searchParams.get('after') || 0);
      let ids = all;
      if (around) ids = all.filter((id) => id >= around - 20 && id <= around + 20);
      else if (before) ids = all.filter((id) => id < before).slice(-50);
      else if (after) ids = all.filter((id) => id > after).slice(0, 50);
      return request.respond({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({
          messages: ids.map((id) => row(id, asked, floor)).reverse(),
          peers: fresh ? { [FRESH]: FRESH_PEER } : { [GROUP]: PEER },
          read_outbox: floor, read_inbox: floor, read_inbox_known: true, next_before: ids.length ? ids[0] : 0,
        }),
      });
    });

    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForSelector('#chatlist .row[data-peer="user:2"]', { visible: true });

    // A megagroup with unread history, the shape Telegram delivers for a group.
    await page.evaluate((key, peer) => {
      state.peers[key] = peer;
      state.dialogs.unshift({
        peer,
        dialog: { peer_key: key, read_inbox: 600, top_message: 640, unread: 6,
          order_ts: Math.floor(Date.now() / 1000), pinned: false, folder: 0 },
      });
      renderDialogs();
    }, GROUP, PEER);

    await page.click(`#chatlist .row[data-peer="${GROUP}"]`);
    await page.waitForSelector('#messages .msg[data-id="601"]');
    await new Promise((r) => setTimeout(r, 500));

    const landing = await page.evaluate(() => ({
      classed: document.querySelector('#chat-pane').classList.contains('search-context'),
      barShown: !document.querySelector('#jump').hidden,
      label: document.querySelector('#jump-label').textContent,
      composerShown: getComputedStyle(document.querySelector('.composer')).display !== 'none',
      usable: !document.querySelector('#composer').disabled &&
        document.querySelector('#composer').getBoundingClientRect().height > 0,
    }));
    assert.equal(landing.barShown, true, 'the landing offers the way back above the composer');
    assert.equal(landing.label, 'Back to latest', `the way back names itself: ${landing.label}`);
    assert.equal(landing.classed, false, 'the unread landing is not a read-only search window');
    assert.equal(landing.composerShown, true, 'a group landed on its first unread has a composer');
    assert.equal(landing.usable, true, 'that composer can be typed in');

    // The divider leads the viewport, with the read message above it in view:
    // the landing used to put the first unread bubble at the top edge and the
    // divider it belongs to off screen above.
    const boundary = await page.evaluate(() => {
      const box = document.querySelector('#messages');
      const divider = box.querySelector('.divider.unread');
      const boxTop = box.getBoundingClientRect().top;
      const above = divider && divider.previousElementSibling;
      return {
        drawn: !!divider,
        aboveIsMessage: !!above && above.classList.contains('msg'),
        aboveVisible: !!above && above.getBoundingClientRect().bottom > boxTop + 1,
        text: divider ? divider.textContent.trim() : '',
      };
    });
    assert.equal(boundary.drawn, true, 'the landing draws the unread boundary');
    assert.equal(boundary.text, 'Unread messages', `the boundary names itself: ${boundary.text}`);
    assert.equal(boundary.aboveIsMessage, true, 'the boundary has the last read message above it');
    assert.equal(boundary.aboveVisible, true, 'that message is on screen, so the landing starts with context');

    // The date and unread separators share a single layout rule. Keep the
    // old effective cascade (including the rounded hover backing), not the
    // obsolete pill geometry that the later rules had already overridden.
    const dividerStyle = await page.evaluate(() => {
      const rules = [...document.styleSheets].flatMap(sheet => {
        try { return [...sheet.cssRules]; } catch { return []; }
      });
      const count = selector => rules.filter(rule => rule.selectorText === selector).length;
      const measure = divider => {
        const row = getComputedStyle(divider);
        const label = getComputedStyle(divider.querySelector('span'));
        return {
          geometry: [row.display, row.alignItems, row.justifyContent, row.columnGap,
            row.marginTop, row.marginBottom, row.alignSelf],
          label: [label.paddingTop, label.paddingInlineStart, label.paddingInlineEnd,
            label.borderTopWidth, label.borderTopLeftRadius, label.fontSize, label.whiteSpace],
          lines: [getComputedStyle(divider, '::before').height, getComputedStyle(divider, '::after').height],
        };
      };
      const date = document.querySelector('#messages .divider:not(.unread)');
      return {
        ruleCounts: [count('.divider'), count('.divider span')],
        unread: measure(document.querySelector('#messages .divider.unread')),
        date: date ? measure(date) : null,
      };
    });
    assert.deepEqual(dividerStyle.ruleCounts, [1, 1], 'one authoritative rule per separator selector');
    const separatorGeometry = {
      geometry: ['flex', 'center', 'center', '10px', '16px', '12px', 'stretch'],
      label: ['0px', '8px', '8px', '0px', '99px', '11.5px', 'nowrap'],
      lines: ['1px', '1px'],
    };
    assert.deepEqual(dividerStyle.unread, separatorGeometry, 'unread divider keeps its effective spacing and hover backing');
    assert.deepEqual(dividerStyle.date, {
      geometry: ['flex', 'center', 'center', '10px', '8px', '8px', 'stretch'],
      label: ['0px', '12px', '12px', '1px', '99px', '12px', 'nowrap'],
      lines: ['1px', '1px'],
    }, 'date pill has compact spacing and a rounded backing');
    assert.deepEqual(await page.$eval('#messages .date-pill', el => [
      getComputedStyle(el).position, getComputedStyle(el,'::before').display, getComputedStyle(el,'::after').display,
    ]), ['sticky','none','none'], 'dates stick without full-width rules');

    // Enter sends from the landing, not only from the bottom of the chat.
    await page.click('#composer');
    await page.type('#composer', 'answering from the landing');
    await page.keyboard.press('Enter');
    await new Promise((r) => setTimeout(r, 1600));
    const sent = await page.evaluate(async () => (await fetch('/api/_stats')).json());
    const bodies = sent.sent_bodies || [];
    assert.ok(bodies.some((b) => b.text === 'answering from the landing' && b.peer === GROUP),
      `Enter sends from the unread landing: ${JSON.stringify(bodies)}`);

    // The jump button sits on the list's own bottom edge: above the composer as
    // it grows, and above whatever bar is there when there is no composer.
    const geometry = await page.evaluate(async () => {
      const box = document.querySelector('#messages');
      box.scrollTop = 0;
      box.dispatchEvent(new Event('scroll'));
      await new Promise((r) => setTimeout(r, 250));
      const jump = document.querySelector('#jump');
      const composer = document.querySelector('#composer');
      const composerTop = composer.getBoundingClientRect().top;
      const short = { hidden: jump.hidden, bottom: jump.getBoundingClientRect().bottom, composerTop };
      composer.value = Array.from({ length: 9 }, (_, i) => `draft line ${i}`).join('\n');
      composer.dispatchEvent(new Event('input'));
      await new Promise((r) => setTimeout(r, 300));
      const grown = { bottom: jump.getBoundingClientRect().bottom, composerTop: composer.getBoundingClientRect().top };
      startReply(state.messages[0].msg_id);
      const reply = document.querySelector('#reply-bar').getBoundingClientRect();
      const jumpRect = jump.getBoundingClientRect();
      const reachable = jumpRect.height > 0 && reply.height > 0 && jumpRect.bottom <= reply.top;
      document.querySelector('#reply-cancel').click();
      return { short, grown, reachable };
    });
    assert.ok(geometry.reachable, 'a reply preview leaves Back to latest visible above it');
    assert.equal(geometry.short.hidden, false, 'the jump button is offered when the list is scrolled up');
    assert.ok(geometry.short.bottom <= geometry.short.composerTop + 1,
      `the jump button clears the composer: ${JSON.stringify(geometry.short)}`);
    assert.ok(geometry.grown.bottom <= geometry.grown.composerTop + 1,
      `a grown composer does not cover the jump button: ${JSON.stringify(geometry.grown)}`);

    // A floor of zero is a real floor, and the first message past it can be his
    // own: both used to lose the divider.
    await page.evaluate((key, peer) => {
      state.peers[key] = peer;
      state.dialogs.unshift({
        peer,
        dialog: { peer_key: key, read_inbox: 0, top_message: 12, unread: 12,
          order_ts: Math.floor(Date.now() / 1000) - 1, pinned: false, folder: 0 },
      });
      renderDialogs();
    }, FRESH, FRESH_PEER);
    await page.click(`#chatlist .row[data-peer="${FRESH}"]`);
    await page.waitForSelector('#messages .msg[data-id="1"]');
    await new Promise((r) => setTimeout(r, 500));
    const fresh = await page.evaluate(() => {
      const box = document.querySelector('#messages');
      const divider = box.querySelector('.divider.unread');
      const first = box.querySelector('.msg[data-id="1"]');
      return {
        drawn: !!divider,
        aboveFirst: !!divider && !!first &&
          divider.compareDocumentPosition(first) === Node.DOCUMENT_POSITION_FOLLOWING,
        firstOut: !!first && first.classList.contains('out'),
        readInbox: state.readInbox,
        known: state.readInboxKnown,
      };
    });
    assert.equal(fresh.known, true, 'a floor of zero is a known floor, not a missing answer');
    assert.equal(fresh.readInbox, 0, 'the fixture really has nothing read');
    assert.equal(fresh.firstOut, true, 'the boundary message is one of his own');
    assert.equal(fresh.drawn, true, 'a chat with nothing read still gets its unread divider');
    assert.equal(fresh.aboveFirst, true, 'the divider sits above the first message, not below it');

    // This is an identical history response except for provenance. It must
    // change the real divider immediately, not wait for another message.
    const floorTransitions = await page.evaluate((key) => {
      const box = document.querySelector('#messages');
      const dialog = state.dialogs.find(d => d.peer.key === key).dialog;
      const reply = { messages: state.messages.slice(), peers: {}, read_inbox: 0,
        read_outbox: state.readOutbox, read_inbox_known: true };
      const shown = () => !!box.querySelector('.divider.unread');
      applyHistory(key, { ...reply, read_inbox_known: false }, []);
      const unknown = shown();
      applyHistory(key, reply, []);
      const known = shown();
      const count = dialog.unread;
      dialog.unread = 0;
      applyHistory(key, { ...reply, messages: reply.messages.map(m => ({ ...m, out: true })) }, []);
      const ownOnly = shown();
      dialog.unread = count;
      applyHistory(key, reply, []);
      return { unknown, known, ownOnly, restored: shown() };
    }, FRESH);
    assert.deepEqual(floorTransitions, { unknown: false, known: true, ownOnly: false, restored: true },
      'unknown zero, confirmed zero and an outgoing-only tail draw the correct real DOM');


    // The same fixture for Saved Messages: unread by the numbers, and still no
    // divider, because it is the account's own chat. Recognised by its key as
    // well as the self flag - a row for it can arrive without the flag.
    savedKey = await page.evaluate(() => savedMessagesKey());
    await page.evaluate((key) => {
      // No self flag: the row the account's own chat arrives under is the key
      // alone, which is the case the predicate has to catch.
      const peer = { key, kind: 'user', id: Number(key.split(':')[1]), title: 'Saved Messages' };
      state.peers[key] = peer;
      state.dialogs.unshift({
        peer,
        dialog: { peer_key: key, read_inbox: 0, top_message: 3, unread: 3,
          order_ts: Math.floor(Date.now() / 1000) - 2, pinned: false, folder: 0 },
      });
      renderDialogs();
    }, savedKey);
    await page.click(`#chatlist .row[data-peer="${savedKey}"]`);
    await page.waitForSelector('#messages .msg');
    await new Promise((r) => setTimeout(r, 500));
    const saved = await page.evaluate(() => ({
      drawn: !!document.querySelector('#messages .divider.unread'),
      rows: document.querySelectorAll('#messages .msg').length,
      readInbox: state.readInbox,
      known: state.readInboxKnown,
    }));
    assert.ok(saved.rows > 0, 'Saved Messages shows its messages');
    assert.equal(saved.known, true, 'its floor is known');
    assert.equal(saved.readInbox, 0, 'and it is zero, so the numbers alone would draw a divider');
    assert.equal(saved.drawn, false, 'Saved Messages draws no unread divider');

    assert.deepEqual(errors, [], 'no browser script errors');
    console.log('ok  the unread landing keeps the composer, sends on Enter, the jump button clears it, and the divider has context');
  } finally {
    await page.close();
    await browser.close();
  }
})();
