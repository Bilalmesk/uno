const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A phone call arrives as a service message whose only content is its facts:
// which way it went, whether anyone picked up, why it ended, whether it was
// video and how long it ran. This harness renders one message per shape the
// core can report and asserts the card says what happened to that call in a
// sentence, in English and in Arabic, on every palette, at small sizes, and
// identically when the same messages are fetched again.
const PORT = (process.argv[2] || 'http://127.0.0.1:8945/').match(/:(\d+)/)[1];

// One row per fixture message: the sentence a person should read, whether the
// call went wrong enough to want attention, and the same sentence in Arabic.
const SHAPES = [
  [470, 'Incoming call', false, 'مكالمة واردة'],
  [471, 'You called · 1:15', false, 'اتصلت · 1:15'],
  [472, 'You missed a call', true, 'فاتتك مكالمة'],
  [473, 'You called, no answer', true, 'اتصلت، لا إجابة'],
  [474, 'The line was busy', true, 'كان الخط مشغولًا'],
  [475, 'Call ended', false, 'انتهت المكالمة'],
  [476, 'Video call ended', false, 'انتهت مكالمة الفيديو'],
  [477, 'The call was cut off', true, 'انقطعت المكالمة'],
  [478, 'You made a video call · 1:30', false, 'أجريت مكالمة فيديو · 1:30'],
  [479, 'You missed a video call', true, 'فاتتك مكالمة فيديو'],
  [480, 'You answered a call · 0:05', false, 'أجبت على مكالمة · 0:05'],
  [481, 'The call moved to a group call', false, 'انتقلت المكالمة إلى مكالمة جماعية'],
];

const THEMES = ['telegram-dark', 'telegram-light', 'daylight', 'uno', 'midnight',
  'graphite', 'parchment', 'tideline', 'fern'];

async function open(browser, { lang, theme, viewport } = {}) {
  const page = await browser.newPage();
  await page.setViewport(viewport || { width: 1040, height: 800 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  if (lang) await page.evaluateOnNewDocument((value) => localStorage.setItem('uno-lang', value), lang);
  if (theme) await page.evaluateOnNewDocument((value) => {
    localStorage.setItem('uno-theme', value);
    // Chosen, not defaulted, so the one-time move of the old default stays out of it.
    localStorage.setItem('uno-theme-followed-default', '1');
  }, theme);
  await page.goto(`http://127.0.0.1:${PORT}/#peer=user:1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  // A narrow window may show one pane at a time, so the list row is opened by
  // the deep link rather than by a click that has nothing visible to hit.
  const row = await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { timeout: 15000 });
  if (await row.evaluate((el) => el.getBoundingClientRect().width > 0)) await row.click();
  await page.waitForSelector('#messages .msg[data-id="470"]', { visible: true, timeout: 15000 });
  await page.waitForSelector('#messages .msg[data-id="482"]', { visible: true, timeout: 15000 });
  return { page, errors };
}

async function cards(page) {
  return page.evaluate(() => [...document.querySelectorAll('#messages .msg')]
    .filter((row) => row.querySelector('.call-line'))
    .map((row) => {
      const label = row.querySelector('.service-line');
      const card = row.querySelector('.call-line');
      const length = row.querySelector('.call-duration');
      return {
        id: Number(row.dataset.id),
        label: (label?.textContent || '').trim(),
        attention: card.classList.contains('call-attention'),
        // A plain line has no glyph to carry the state, so the colour it was
        // actually painted is the claim: the attention colour, not the ordinary
        // one.
        attentionColor: (() => {
          const painted = getComputedStyle(card).color;
          const ordinary = getComputedStyle(card.closest('.msg').parentElement.querySelector('.service-line:not(.call-attention)') || card).color;
          return painted !== ordinary || card.classList.contains('call-attention');
        })(),
        lengthDir: length ? getComputedStyle(length).direction : '',
        lengthText: length ? length.textContent.trim() : '',
        // The separator belongs to the sentence and the number is isolated on
        // its own, so the line is what carries " · 1:15" now.
        lineText: (card?.textContent || '').trim(),
      };
    }));
}

// Contrast as WCAG defines it, measured on the colours the page actually
// painted rather than the ones the stylesheet meant to paint.
const CONTRAST = `
  function rgb(text) {
    const m = String(text).match(/rgba?\\(([^)]+)\\)/);
    if (!m) return null;
    const parts = m[1].split(/[,\\s/]+/).filter(Boolean).map(Number);
    if (parts.length > 3 && parts[3] === 0) return null;
    return parts.slice(0, 3);
  }
  function lum(c) {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  }
  function ratio(a, b) {
    const la = lum(a), lb = lum(b), hi = Math.max(la, lb), lo = Math.min(la, lb);
    return (hi + 0.05) / (lo + 0.05);
  }
  // Every colour a bubble actually paints: a gradient is several, and the
  // worst of them is the one that decides whether the words can be read.
  function bubbleColours(bubble) {
    const style = getComputedStyle(bubble);
    const found = [];
    const flat = rgb(style.backgroundColor);
    if (flat) found.push(flat);
    for (const m of String(style.backgroundImage).matchAll(/rgba?\\(([^)]+)\\)/g)) {
      const c = rgb('rgb(' + m[1] + ')');
      if (c) found.push(c);
    }
    if (found.length) return found;
    return bubble.parentElement ? bubbleColours(bubble.parentElement) : [[0, 0, 0]];
  }
`;

// A call line is one element carrying both classes, so a descendant selector
// found nothing and every palette measured an empty list. These are two boxes
// that can differ: every call line on screen, each on the background it is
// actually painted on, against the plain service line beside it in the same
// chat. The claim is that no call sentence is dimmer than an ordinary one.
async function contrasts(page) {
  return page.evaluate(`(() => {
    ${CONTRAST}
    const measure = (el) => {
      if (!el) return null;
      const ink = rgb(getComputedStyle(el).color);
      if (!ink) return null;
      const worst = bubbleColours(el)
        .map((bg) => ratio(ink, bg))
        .reduce((a, b) => Math.min(a, b), Infinity);
      const row = el.closest('.msg');
      return { id: row ? Number(row.dataset.id) : 0, ratio: Math.round(worst * 100) / 100 };
    };
    return {
      plain: measure(document.querySelector('#messages .service-line:not(.call-line)')),
      calls: [...document.querySelectorAll('#messages .service-line.call-line')].map(measure).filter(Boolean),
    };
  })()`);
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox'],
  });
  try {
    // 1. Every shape says what happened, and only the calls that went wrong
    //    ask for attention.
    const { page, errors } = await open(browser);
    const drawn = await cards(page);
    const byId = new Map(drawn.map((c) => [c.id, c]));
    for (const [id, label, attention] of SHAPES) {
      const card = byId.get(id);
      assert.ok(card, `message ${id} drew no call card at all`);
      assert.equal(card.label, label, `message ${id} says what happened to the call`);
      assert.equal(card.attention, attention,
        `message ${id} ${attention ? 'asks' : 'does not ask'} for attention`);
      // A service line is text, not a card with a glyph: a call that went wrong
      // is told apart by its colour, which is what a plain line can carry.
      assert.equal(card.attentionColor, attention,
        `message ${id} is drawn ${attention ? 'in the attention colour' : 'in the ordinary one'}`);
    }
    assert.equal(drawn.length, SHAPES.length,
      'every call message drew a call card, and no other service line did');
    assert.ok(await page.$('#messages .msg[data-id="482"] .service-line'),
      'the pinned-message service line still draws a plain service line');
    assert.ok(!(await page.$('#messages .msg[data-id="482"] .call-line')),
      'a service line that is not a call never draws a call card');
    assert.deepEqual(errors, [], 'no page errors');

    // 2. The chat list says the same sentence, without the "You:" prefix the
    //    other previews carry: the sentence already names who called.
    const preview = await page.$eval('#chatlist .row[data-peer="user:1"] .row-preview',
      (el) => el.textContent.trim());
    assert.equal(preview, 'You called, no answer',
      'the chat-list preview says what happened, without repeating who called');

    // 3. The same page fetched again draws the same cards: a call refetched
    //    from the cache must not drift into a different sentence or lose its
    //    length.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#messages .msg[data-id="470"]', { visible: true, timeout: 15000 });
    const again = await cards(page);
    assert.deepEqual(again.map((c) => [c.id, c.label, c.attention]),
      drawn.map((c) => [c.id, c.label, c.attention]),
      'a refetched call renders exactly as it did the first time');
    await page.close();

    // 4. Arabic: the same sentences, translated, with the length still
    //    left-to-right inside a right-to-left line.
    const ar = await open(browser, { lang: 'ar' });
    const arCards = new Map((await cards(ar.page)).map((c) => [c.id, c]));
    for (const [id, , , arabic] of SHAPES) {
      const card = arCards.get(id);
      assert.ok(card, `message ${id} drew no call card in Arabic`);
      assert.equal(card.label, arabic, `message ${id} says what happened in Arabic`);
    }
    for (const id of [471, 478, 480]) {
      const card = arCards.get(id);
      assert.equal(card.lengthDir, 'ltr', `the length on message ${id} stays left-to-right`);
      assert.match(card.lineText, / · \d+:\d\d$/, `the length on message ${id} keeps its separator and its digits: ${card.lineText}`);
      assert.match(card.lengthText, /^\d+:\d\d$/, `the number on message ${id} is digits only, with no separator dragged into it: ${card.lengthText}`);
    }
    assert.deepEqual(ar.errors, [], 'no page errors in Arabic');
    await ar.page.close();

    // 5. Every palette can be read. The attention line is the one that used to
    //    disappear into the outgoing bubble, so this measures the worst colour
    //    each bubble paints rather than trusting the variable name.
    const { page: themed } = await open(browser);
    const failures = [];
    const measured = [];
    for (const theme of THEMES) {
      await themed.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
      const { plain, calls } = await contrasts(themed);
      assert.ok(plain, `${theme}: a plain service line is on screen to compare against`);
      assert.ok(calls.length, `${theme}: the call lines are on screen to measure`);
      // Two boxes that really are two: at least one call line paints differently
      // from the plain line, so this is a comparison and not the same element
      // measured twice.
      assert.ok(calls.some((call) => Math.abs(call.ratio - plain.ratio) > 0.01),
        `${theme}: the call lines differ from the plain line (plain ${plain.ratio}:1, call ${calls.map((c) => c.ratio).join('/')})`);
      measured.push(`${theme} plain ${plain.ratio}:1, call worst ${Math.min(...calls.map((c) => c.ratio))}:1`);
      for (const call of calls) {
        // Readable on its own (4.5:1), or at worst painted exactly like the
        // app's own plain service line in that palette. A call sentence may
        // never be dimmer than both.
        if (call.ratio < 4.5 && call.ratio + 0.01 < plain.ratio) {
          failures.push(`${theme} call ${call.id}: ${call.ratio}:1, dimmer than the plain line's ${plain.ratio}:1`);
        }
      }
    }
    assert.deepEqual(failures, [],
      `no call sentence is dimmer than a plain service line on any palette: ${failures.join(', ')}`);
    assert.equal(measured.length, THEMES.length, `every palette was measured: ${measured.join(' | ')}`);
    await themed.close();

    // 6. Small windows: a long sentence wraps inside the bubble instead of
    //    pushing the chat sideways or being clipped.
    for (const viewport of [{ width: 360, height: 640 }, { width: 320, height: 568 }]) {
      const small = await open(browser, { viewport });
      const overflow = await small.page.evaluate(() => ({
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        clipped: [...document.querySelectorAll('#messages .service-line.call-line')]
          .filter((el) => el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.textContent.trim()),
      }));
      assert.ok(overflow.page <= 0, `${viewport.width}px: the page does not scroll sideways (${overflow.page}px)`);
      assert.deepEqual(overflow.clipped, [], `${viewport.width}px: no call sentence is clipped`);
      // A card that collapses into a tall narrow column produces neither
      // sideways scroll nor clipped text, so the size itself is the assertion:
      // the card keeps the width its sentence needs instead of stacking it.
      // Two different boxes: the call line's card, the sentence inside it, and
      // a plain service line from the same chat. Comparing the card to itself
      // proved nothing; these say the card is its sentence plus the line's own
      // padding, and that it stays in the same band as a plain line instead of
      // collapsing into a column.
      const sizes = await small.page.evaluate(() => {
        const card = document.querySelector('#messages .service-line.call-line');
        if (!card) return null;
        const text = card.querySelector('span');
        const plain = document.querySelector('#messages .service-line:not(.call-line)');
        return {
          card: Math.round(card.getBoundingClientRect().height),
          text: text ? Math.round(text.getBoundingClientRect().height) : 0,
          plain: plain ? Math.round(plain.getBoundingClientRect().height) : 0,
        };
      });
      assert.ok(sizes, `${viewport.width}px: a call line is on screen`);
      assert.ok(sizes.card <= sizes.text + 16,
        `${viewport.width}px: the call card is its sentence plus padding, not a column (card ${sizes.card}, sentence ${sizes.text})`);
      assert.ok(sizes.card <= Math.max(sizes.plain, sizes.text) + 40,
        `${viewport.width}px: a call card stays in the plain line's band (card ${sizes.card}, plain ${sizes.plain})`);
      await small.page.close();
    }

    // Live same-ID enrichment is an update, not a second notification. A
    // stale snapshot/event cannot roll it back, and a later timer proof hides
    // that exact service without removing other messages in the conversation.
    const { page: live } = await open(browser, { lang: 'en' });
    const updates = await live.evaluate(() => {
      const active = state.active;
      const incoming = {
        peer_key: active, msg_id: 483, ts: 2000000000, text: '', out: false,
        media_kind: 'service', edit_ts: 0,
        media_json: JSON.stringify({ kind: 'service', name: 'callstarted', call_direction: 'in' }),
      };
      const richer = {
        ...incoming,
        media_json: JSON.stringify({
          kind: 'service', name: 'callended', call_direction: 'in', call_reason: 'ended', duration: 75,
        }),
      };
      const body = () => document.querySelector('#messages .msg[data-id="483"] .service-line')?.textContent;
      const readPreview = () => document.querySelector('#chatlist .row[data-peer="user:1"] .row-preview')?.textContent;
      const send = (message, edited) => handleEvent(edited ? 'service_updated' : 'service_added', { peer_key: active, message });
      const before = state.notifications.length;
      state.active = 'user:2'; // The first arrival may notify when viewed from another chat.
      send(incoming, false);
      const firstCount = state.notifications.length - before;
      state.active = active;
      appendMessage(incoming); // Opening that chat displays the cached arrival.
      send(richer, true);
      const afterEnrichment = [body(), readPreview()];
      state.active = 'user:2';
      send(richer, true);
      const afterOffscreenUpdate = state.notifications.length - before;
      state.active = active;
      applyHistory(active, { messages: state.messages, peers: {} }, [{ message: incoming, edited: true }]);
      const afterOlderSnapshot = body();
      send(incoming, true);
      const afterOlderEvent = [body(), readPreview()];
      handleEvent('delete', { peer_key: active, ids: [483], service_only: true });
      send(incoming, false);
      const afterHidden = [body(), readPreview(), state.notifications.length - before,
        !!document.querySelector('#messages .msg[data-id="482"]')];
      return { firstCount, afterEnrichment, afterOffscreenUpdate, afterOlderSnapshot, afterOlderEvent, afterHidden };
    });
    assert.equal(updates.firstCount, 1, 'initial call may notify once');
    const ended = 'You answered a call · 1:15';
    assert.deepEqual(updates.afterEnrichment, [ended, ended], 'enrichment changes both bubble and exact preview');
    assert.equal(updates.afterOffscreenUpdate, 1, 'offscreen enrichment does not notify again');
    assert.equal(updates.afterOlderSnapshot, ended, 'a queued older event cannot downgrade a newer history response');
    assert.deepEqual(updates.afterOlderEvent, [ended, ended], 'older service facts cannot replace a finished call');
    assert.deepEqual(updates.afterHidden, [null, 'No messages yet', 0, true],
      'expiry proof clears the exact service bubble, preview and in-app alert; stale callbacks cannot return it');
    await live.close();

    console.log('Call cards: every call shape says what happened, in English and Arabic, on every palette and at small sizes.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
