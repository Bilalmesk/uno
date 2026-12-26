// Every marker on the message list and its rows must match what is on screen.
//
// #756 replaced rules the stylesheet computed from the DOM with classes the page
// sets, which moved a guarantee the browser enforced into a list of places a
// person has to remember. Four follow-ons came out of that in one evening (#758,
// #760, #761, #763) and each was found by reading a diff.
//
// The rule this checks is the one that explains all four: a marker written
// inside messageMarkup cannot drift, because every path that draws a row goes
// through it; a marker derived from state outside the markup at the moment of
// drawing - the list-level ones, and `selectable` after a mode change - has to
// be re-derived at every write, and that is where they went missing.
//
// So this walks the rendered DOM, asks each row, each bubble and the list what
// they actually hold, and fails when a marker disagrees. It does not know how a
// row was drawn, which is the point: a fifth write path fails here without
// anyone having to think of it first.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// marker -> the content it stands for -> the element that carries the marker.
// The third column is the part that matters: a marker asserted on the wrong
// element is the same fault as the drift it is meant to catch.
const BUBBLE_MARKERS = [
  ['kept-deletion', '.deleted-mark', '.msg'],
  ['has-quote', '.quote', '.bubble'],
  ['has-card', '.service-card, .missing-media', '.bubble'],
  ['has-dice', '.dice-surface', '.bubble'],
  ['has-poll', '.poll-card', '.bubble'],
  ['has-preview', '.page-preview:not(.page-pending):not(.page-sole)', '.bubble'],
  ['has-document', '.file[data-document]', '.bubble'],
  ['has-photo', '.shot', '.bubble'],
  // has-wide is on the row whenever the row is wide for any reason - a quote,
  // an audio surface, a poll card - so it is asserted on the row against all
  // three. Narrowing it to the quote was red on clean main: a row holding an
  // audio surface carries the marker with no quote in sight.
  ['has-wide', '.quote, .audio-surface, .poll-card', '.msg'],
];

(async () => {
  const url = process.argv[2] || 'http://127.0.0.1:8901/';
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    defaultViewport: { width: 1120, height: 820 },
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.goto(url + '#peer=user:1', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#messages .msg', { timeout: 20000 });

    const survey = () => page.evaluate((markers) => {
      const problems = [];
      const list = document.querySelector('#messages');
      if (!list) return ['#messages is missing'];
      // The list-level markers, each against the thing it describes.
      const intro = Boolean(list.querySelector('#bot-intro'));
      if (Boolean(list.dataset.botIntro) !== intro) {
        problems.push(`data-bot-intro=${list.dataset.botIntro} but #bot-intro ${intro ? 'is' : 'is not'} in the list`);
      }
      const empty = Boolean(list.querySelector(':scope > .hit-empty'));
      const rows = list.querySelectorAll('.msg').length;
      const wantEmpty = empty && rows === 0;
      if (list.classList.contains('hit-empty-state') !== wantEmpty) {
        problems.push(`hit-empty-state=${list.classList.contains('hit-empty-state')} but empty=${empty} rows=${rows}`);
      }
      // Every row and bubble marker against the content it stands for.
      for (const [marker, selector, scope] of markers) {
        for (const el of list.querySelectorAll(scope)) {
          const marked = el.classList.contains(marker);
          const holds = Boolean(el.querySelector(selector));
          // has-quote, has-card and the rest live on the bubble; kept-deletion
          // lives on the row, which is why the scope is part of the table.
          if (marked !== holds) {
            const id = el.closest('.msg')?.dataset.id ?? '?';
            problems.push(`${scope} ${id}: ${marker}=${marked} but it ${holds ? 'does' : 'does not'} hold ${selector}`);
          }
        }
      }
      // A row that shows a selection checkbox is the only row that may carry
      // selectable, and in selection mode every such row must.
      const mode = Boolean(document.querySelector('.chat-pane.selection-mode'));
      for (const row of list.querySelectorAll('.msg')) {
        const check = row.querySelector('.select-check');
        const visible = Boolean(check) && !check.hidden;
        const marked = row.classList.contains('selectable');
        if (marked !== (mode && visible)) {
          problems.push(`row ${row.dataset.id}: selectable=${marked} but mode=${mode} visibleCheck=${visible}`);
        }
      }
      return problems;
    }, BUBBLE_MARKERS);

    const before = await survey();
    assert.deepEqual(before, [], `markers disagree with the list before any interaction:\n${before.join('\n')}`);

    // A mode change re-derives the marker without a redraw: the case #760 was.
    await page.evaluate(() => {
      const row = document.querySelector('#messages .msg:not(.out)');
      row?.querySelector('[data-act="menu"]')?.click();
    });
    await new Promise((done) => setTimeout(done, 200));
    const afterMenu = await survey();
    assert.deepEqual(afterMenu, [], `markers disagree after a menu opened:\n${afterMenu.join('\n')}`);

    // The sequence, which the survey above cannot see: a message arriving while
    // the list shows the bot intro or the empty state. Both are markers derived
    // from state outside the markup, and the arrival path appends to the list
    // without redrawing it - so a message that lands there leaves the old
    // markers set and the composer hidden. The chat is found by asking the
    // stub, not by assuming which one is empty.
    // The shared stub gives every chat messages, so the empty state is served
    // here: the answer is a real one from a server that has nothing in that
    // chat, which is the state the bug needed, not a DOM arranged by hand.
    const heldKey = 'user:2';
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const tail = new URL(request.url());
      if (tail.pathname === '/api/messages') {
        return request.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            peers: { [tail.searchParams.get('peer')]: { key: heldKey, kind: 'user', id: 2, title: 'Empty chat', bot: false, self: false } },
            messages: [],
          }),
        });
      }
      return request.continue();
    });
    // Opened the way a person opens it: a hash change on a loaded page is not a
    // navigation, so the chat is clicked rather than linked to.
    await page.click('#chatlist [data-peer="' + heldKey + '"]');
    await page.waitForSelector('#messages .hit-empty', { timeout: 20000 });
    assert.ok(await page.evaluate(() => document.querySelector('#messages').classList.contains('hit-empty-state')),
      'the empty chat did not put hit-empty-state on the list, so the case cannot run');

    const heldBefore = await survey();
    assert.deepEqual(heldBefore, [], `markers disagree before a message arrives:\n${heldBefore.join('\n')}`);

    const arrival = await page.evaluate(() => {
      if (typeof appendMessage !== 'function') return { error: 'appendMessage is not reachable from the page' };
      const key = state.active;
      appendMessage({
        msg_id: 990001, peer_key: key, sender_key: key, ts: Math.floor(Date.now() / 1000),
        text: 'a message that arrives while the list has no rows in it',
        media_kind: '', media_json: '', out: false, reply_to: 0, edit_ts: 0,
      });
      const list = document.querySelector('#messages');
      return {
        rows: list.querySelectorAll('.msg').length,
        intro: Boolean(list.querySelector('#bot-intro')),
        botIntro: list.dataset.botIntro || '',
        emptyState: list.classList.contains('hit-empty-state'),
      };
    });
    assert.ok(!arrival.error, arrival.error);
    assert.equal(arrival.rows, 1, 'the arriving message did not reach the list');
    assert.equal(arrival.intro, false, 'the intro is still in the list after a message arrived');
    assert.equal(arrival.botIntro, '', `data-bot-intro=${arrival.botIntro} after the intro was removed`);
    assert.equal(arrival.emptyState, false, 'hit-empty-state stayed set after the list got its first row');

    const heldAfter = await survey();
    assert.deepEqual(heldAfter, [], `markers disagree after a message arrived into the held state:\n${heldAfter.join('\n')}`);

    console.log('Message markers agree with the list and its rows, before and after an interaction, and after a message arrives into a held state.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
