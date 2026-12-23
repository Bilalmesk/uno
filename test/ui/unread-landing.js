const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Landing on the first unread message is a scroll position in the reader's own
// chat, not a window on somebody else's. The pane used to carry the same class
// for both, and that class hides the composer, the jump button and the message
// actions - so every group and channel with unread messages opened with no way
// to type, react or reply until the reader found "Back to latest".
//
// The jump button is also placed from the top edge of whatever is actually
// below the list. It used a fixed offset, so a grown composer covered it and a
// hidden composer let it float down over the bar underneath.
const url = process.argv[2] || 'http://127.0.0.1:8945/#peer=user:2';
const GROUP = 'channel:900';

const PEER = { key: GROUP, id: 900, kind: 'channel', group: true, broadcast: false, title: 'Unread megagroup' };
// 581..600 are read, 601..621 are not, so the landing is 601.
const IDS = Array.from({ length: 41 }, (_, i) => 581 + i);
const row = (id) => ({
  peer_key: GROUP, msg_id: id, sender_key: id % 5 === 0 ? 'user:1' : 'user:2',
  ts: 1700000000 - (640 - id) * 30, text: `line ${id}`, media_kind: '', media_json: '',
  out: id % 5 === 0, reply_to: 0, edit_ts: 0,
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
      if (u.pathname !== '/api/messages' || u.searchParams.get('peer') !== GROUP) return request.continue();
      const around = Number(u.searchParams.get('around') || 0);
      const before = Number(u.searchParams.get('before') || 0);
      const after = Number(u.searchParams.get('after') || 0);
      let ids = IDS;
      if (around) ids = IDS.filter((id) => id >= around - 20 && id <= around + 20);
      else if (before) ids = IDS.filter((id) => id < before).slice(-50);
      else if (after) ids = IDS.filter((id) => id > after).slice(0, 50);
      return request.respond({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({
          messages: ids.map(row).reverse(), peers: { [GROUP]: PEER },
          read_outbox: 600, read_inbox: 600, next_before: ids.length ? ids[0] : 0,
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
      barShown: !document.querySelector('#search-context').hidden,
      label: document.querySelector('#search-context-label').textContent,
      composerShown: getComputedStyle(document.querySelector('.composer')).display !== 'none',
      usable: !document.querySelector('#composer').disabled &&
        document.querySelector('#composer').getBoundingClientRect().height > 0,
    }));
    assert.equal(landing.barShown, true, 'the landing says where the reader is');
    assert.equal(landing.label, 'First unread message', `the landing names itself: ${landing.label}`);
    assert.equal(landing.classed, false, 'the unread landing is not a read-only search window');
    assert.equal(landing.composerShown, true, 'a group landed on its first unread has a composer');
    assert.equal(landing.usable, true, 'that composer can be typed in');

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
      return { short, grown };
    });
    assert.equal(geometry.short.hidden, false, 'the jump button is offered when the list is scrolled up');
    assert.ok(geometry.short.bottom <= geometry.short.composerTop + 1,
      `the jump button clears the composer: ${JSON.stringify(geometry.short)}`);
    assert.ok(geometry.grown.bottom <= geometry.grown.composerTop + 1,
      `a grown composer does not cover the jump button: ${JSON.stringify(geometry.grown)}`);

    assert.deepEqual(errors, [], 'no browser script errors');
    console.log('ok  the unread landing keeps the composer, sends on Enter, and the jump button clears it');
  } finally {
    await page.close();
    await browser.close();
  }
})();
