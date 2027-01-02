// The inline-preview gate: a picture starts when the list has settled, and not
// while the reader is holding the list or reading a menu on its row.
//
// Every case is written to discriminate. The same behaviour is measured on a
// tree without the deferral (web/static/app.js from main) and the cases must
// fail there - a case that passes both ways tests nothing. The press is a real
// pointer, not a dispatched event, because the finding this harness was written
// for came from a trusted pointerdown.
//
//   node test/ui/media-scroll-gate.js [url]
//
// The page is served by test/ui/stub.py in app-media mode. Media requests are
// counted at the network, so a card that merely claims to be waiting is not
// mistaken for one that has not asked. Each case appends its own photo rows, so
// the picture it measures has never been asked for by anything else.
const puppeteer = require('puppeteer-core');

const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const url = process.argv[2] || 'http://127.0.0.1:8920/';
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1040, height: 900 });

  const asked = [];
  page.on('request', (req) => {
    const u = req.url();
    if (!u.includes('/api/media')) return;
    const m = /[?&]id=(\d+)/.exec(u);
    asked.push({ at: Date.now(), id: m ? m[1] : '' });
  });
  // The ids arrive as numbers and the network reports strings: compare as
  // strings, or every case reports zero asks and passes for the wrong reason.
  const askedFor = (mark, ids) => {
    const wanted = ids.map(String);
    return asked.slice(mark).filter((r) => wanted.includes(r.id)).length;
  };
  const mark = () => asked.length;

  let nextId = 9100;
  // A photo row that has never been on screen. `appendMessage(msg, false)` is
  // the arrival path: the second argument means "this is an edit", and an edit
  // to a message the list does not hold is dropped.
  const appendPhoto = async () => {
    const id = nextId++;
    const ok = await page.evaluate(({ id }) => {
      if (typeof appendMessage !== 'function' || !state.active) return false;
      const base = state.messages[state.messages.length - 1];
      appendMessage({ ...base, msg_id: id, ts: Math.floor(Date.now() / 1000), text: '',
        media_kind: 'photo', media_json: JSON.stringify({ kind: 'photo', photo_id: id, w: 640, h: 480, size: 1024 }),
        entities: '', edit_ts: 0, out: false, noforwards: 'allowed', reply_to: 0, reactions: '' }, false);
      return !!document.querySelector('.msg[data-id="' + id + '"]');
    }, { id });
    return ok ? id : null;
  };
  const toBottom = async () => {
    await page.evaluate(() => { const l = document.getElementById('messages'); l.scrollTop = l.scrollHeight; });
    await sleep(700);
  };
  const open = async () => {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { visible: true });
    await page.click('#chatlist .row[data-peer="user:1"]');
    await page.waitForSelector('#messages .msg', { visible: true });
    await sleep(1000);
    await toBottom();
  };
  const centre = async () => page.$eval('#messages', (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });

  try {
    // ---- 1. a held pointer starts nothing ----------------------------------
    await open();
    const point = await centre();
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    const heldMark = mark();
    const heldIds = [await appendPhoto(), await appendPhoto()].filter(Boolean);
    await sleep(700);
    const duringHold = askedFor(heldMark, heldIds);
    await page.mouse.up();
    await sleep(1400);
    const afterRelease = askedFor(heldMark, heldIds);
    check('a held pointer starts no picture', heldIds.length === 2 && duringHold === 0,
      heldIds.join(',') + ' - asked ' + duringHold + ' while the pointer was down');
    check('releasing the pointer starts the picture it held', afterRelease > 0,
      'asked ' + afterRelease + ' after release');

    // ---- 2. a scroll starts nothing until it settles -----------------------
    await open();
    // The rows are appended while the list is at the top, so they are below the
    // viewport: the scroll is what brings them on screen, which is the sequence
    // a reader produces. Appending them in view and then scrolling would let the
    // observer fire before the first scroll event and measure the wrong thing.
    await page.evaluate(() => { document.getElementById('messages').scrollTop = 0; });
    await sleep(700);
    const scrollIds = [await appendPhoto(), await appendPhoto(), await appendPhoto()].filter(Boolean);
    const scrollMark = mark();
    // Wheel until the last appended row is actually on screen, so "it never
    // started" cannot mean "it was never scrolled into view".
    // A real scroll of the list, in steps, the way a wheel delivers it: each
    // assignment produces a browser-generated scroll event, not a dispatched
    // one, and the steps keep the list moving for longer than the quiet window.
    let inView = false;
    for (let i = 0; i < 14 && !inView; i++) {
      await page.evaluate(() => { const l = document.getElementById('messages'); l.scrollTop += 260; });
      await sleep(30);
      inView = await page.evaluate((id) => {
        const row = document.querySelector('.msg[data-id="' + id + '"]');
        const list = document.getElementById('messages');
        if (!row) return false;
        const r = row.getBoundingClientRect(), l = list.getBoundingClientRect();
        return r.bottom > l.top && r.top < l.bottom;
      }, scrollIds[scrollIds.length - 1]);
    }
    const duringScroll = askedFor(scrollMark, scrollIds);
    await sleep(1600);
    const afterScroll = askedFor(scrollMark, scrollIds);
    check('a scroll starts no picture while it is moving', scrollIds.length === 3 && duringScroll === 0,
      scrollIds.join(',') + ' - on screen: ' + inView + ', asked ' + duringScroll + ' during the scroll');
    check('the picture starts once the list settles', afterScroll > 0,
      'asked ' + afterScroll + ' after the list settled');

    // ---- 3. a menu on the row holds its picture ----------------------------
    await open();
    let staged = false;
    const attempts = [];
    for (let attempt = 0; attempt < 3 && !staged; attempt++) {
      // A real press queues a fresh row before the observer can start it. End
      // the press before the measured hold: only the menu may keep it queued.
      const pt = await centre();
      await page.mouse.move(pt.x, pt.y);
      await page.mouse.down();
      const born = mark();
      let id;
      try { id = await appendPhoto(); } finally { await page.mouse.up(); }
      if (!id) { attempts.push('row not appended'); continue; }
      await page.evaluate(id => {
        const row = document.querySelector('.msg[data-id="' + id + '"]');
        row.tabIndex = -1;
        row.focus({ preventScroll: true });
        row.querySelector('button.msg-more[aria-controls="message-menu"]').focus({ preventScroll: true });
      }, id);
      await page.keyboard.down('Shift');
      await page.keyboard.press('F10');
      await page.keyboard.up('Shift');
      // Observe the public menu/trigger contract, not just any visible menu.
      const opened = await page.evaluate(id => {
        const menu = document.getElementById('message-menu');
        const owns = () => !menu.hidden && menu.getClientRects().length > 0 &&
          !!document.querySelector('.msg[data-id="' + id + '"] button[aria-controls="message-menu"][aria-expanded="true"]');
        if (!owns()) return false;
        // Losing the menu mid-hold is a failed assertion, never a retry.
        const watch = { changes: 0, closedAt: null, escapeAt: null, owns };
        const onKey = event => {
          // Capture runs before the menu's Escape handler. A disappearing or
          // replaced menu must not masquerade as an intentional close.
          if (event.isTrusted && event.key === 'Escape' && !watch.changes &&
              owns() && menu.contains(event.target)) watch.escapeAt = performance.now();
        };
        const observer = new MutationObserver(records => {
          watch.changes += records.length;
          if (menu.hidden && watch.closedAt === null) watch.closedAt = performance.now();
        });
        observer.observe(menu, { attributes: true, attributeFilter: ['hidden'] });
        document.addEventListener('keydown', onKey, true);
        const dispose = () => {
          observer.disconnect();
          document.removeEventListener('keydown', onKey, true);
        };
        window.__heldMenuProbe = { watch, dispose };
        return true;
      }, id);
      if (!opened || askedFor(born, [id]) !== 0) {
        attempts.push(id + ': missed staging');
        await page.evaluate(() => window.__heldMenuProbe?.dispose());
        await page.keyboard.press('Escape');
        continue;
      }
      staged = true;
      await sleep(800);
      const stillOpen = await page.evaluate(() => {
        const { watch } = window.__heldMenuProbe;
        return !watch.changes && watch.owns();
      });
      const during = askedFor(born, [id]);
      const closing = mark();
      await page.keyboard.press('Escape');
      await sleep(1400);
      const after = askedFor(closing, [id]);
      const total = askedFor(born, [id]);
      // Node sees request events asynchronously. Match every observed media
      // request to completed ResourceTiming entries on the browser's clock,
      // including ones that may have started between the final held sample
      // and Escape. One later request must not conceal an earlier start.
      const timing = await page.evaluate(id => {
        const { watch, dispose } = window.__heldMenuProbe;
        dispose();
        const ownedClose = document.getElementById('message-menu').hidden &&
          watch.escapeAt !== null && watch.closedAt !== null &&
          watch.closedAt >= watch.escapeAt && watch.changes === 1;
        const entries = performance.getEntriesByType('resource').filter(entry => {
          const url = new URL(entry.name);
          return url.pathname.startsWith('/api/media') && url.searchParams.get('id') === String(id);
        });
        return { ownedClose, counted: entries.length,
          early: entries.filter(entry => watch.closedAt === null || entry.startTime <= watch.closedAt).length };
      }, id);
      const held = stillOpen && during === 0 && timing.ownedClose &&
        timing.counted === total && timing.early === 0 && total === after;
      check('a menu on the row holds the picture under it', held,
        'row ' + id + ', held to last sample: ' + stillOpen + ', asked ' + during +
        ', early starts: ' + timing.early + ', owned close: ' + timing.ownedClose +
        ', timed requests: ' + timing.counted + '/' + total);
      check('closing the menu starts the picture it held', held && after > 0,
        'row ' + id + ', new asks ' + after + ', all started after owned closure: ' + held);
    }
    if (!staged) {
      const why = attempts.join('; ');
      check('a menu on the row holds the picture under it', false, why);
      check('closing the menu starts the picture it held', false, why);
    }
    // ---- 4. SYNTHETIC: a release the page never hears ----------------------
    // The real cases above use real input. This one cannot: it is about a
    // release that is never delivered - the pointer left the window, or the
    // button came up where the page did not hear - and the only way to reach
    // that state is to hold a real press and then send the event the page would
    // have got. It is labelled SYNTHETIC so nobody reads it as a real-input
    // case, and it asserts the outcome (the pictures start) rather than the
    // event, so a synthetic event that never reached the handler fails here
    // instead of passing quietly.
    await open();
    const point2 = await centre();
    await page.mouse.move(point2.x, point2.y);
    await page.mouse.down();
    const syntheticMark = mark();
    const syntheticIds = [await appendPhoto(), await appendPhoto()].filter(Boolean);
    await sleep(600);
    const heldBeforeMove = askedFor(syntheticMark, syntheticIds);
    await page.evaluate(() => {
      window.dispatchEvent(new PointerEvent('pointermove', { buttons: 0, bubbles: true }));
    });
    await sleep(1400);
    const afterPointerMove = askedFor(syntheticMark, syntheticIds);
    check('SYNTHETIC pointermove with no buttons clears a press the page never heard end',
      heldBeforeMove === 0 && afterPointerMove > 0,
      syntheticIds.join(',') + ' - asked ' + heldBeforeMove + ' while held, ' + afterPointerMove + ' after the synthetic move');
    await page.mouse.up();

    // ---- 5. SYNTHETIC: the window losing focus during a press --------------
    await open();
    const point3 = await centre();
    await page.mouse.move(point3.x, point3.y);
    await page.mouse.down();
    const blurMark = mark();
    const blurIds = [await appendPhoto(), await appendPhoto()].filter(Boolean);
    await sleep(600);
    const heldBeforeBlur = askedFor(blurMark, blurIds);
    await page.evaluate(() => { window.dispatchEvent(new Event('blur')); });
    await sleep(1400);
    const afterBlur = askedFor(blurMark, blurIds);
    check('SYNTHETIC window blur clears a press in progress',
      heldBeforeBlur === 0 && afterBlur > 0,
      blurIds.join(',') + ' - asked ' + heldBeforeBlur + ' while held, ' + afterBlur + ' after the synthetic blur');
    await page.mouse.up();

    // ---- 6. an account change must not relabel a retained card -------------
    // The account is changed by editing the page's own signed-in state rather
    // than by a real switch: a full switch would rebuild the list, and the case
    // is about a card that survives the change. The mutation reaches the same
    // code the switch reaches - signedInAccount() - so the rule under test is
    // the real one even though the switch is not.
    await open();
    await page.evaluate(() => { document.getElementById('messages').scrollTop = 0; });
    await sleep(600);
    const retainedId = await appendPhoto();
    const retainedMark = mark();
    await page.evaluate(() => { state.status.self.id = 999000111; });
    await page.evaluate((id) => {
      const row = document.querySelector('.msg[data-id="' + id + '"]');
      const list = document.getElementById('messages');
      list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - 200;
    }, retainedId);
    await sleep(1600);
    const retainedAsked = askedFor(retainedMark, [retainedId]);
    check('an account change does not relabel a card the old account rendered',
      retainedId && retainedAsked === 0,
      'row ' + retainedId + ' asked ' + retainedAsked + ' after the account changed');

    // ---- 7. a card admitted with no owner is not picked up by a later one ---
    // The admission has to happen while nothing is allowed to start, and the
    // ready account has to arrive before the drain runs, or the card is simply
    // dropped and the case never reaches the state it is about. A held press is
    // what holds the drain open here.
    await open();
    const point4 = await centre();
    await page.mouse.move(point4.x, point4.y);
    await page.evaluate(() => { state.status.state = 'need_phone'; });
    await page.mouse.down();
    const nullMark = mark();
    const nullId = await appendPhoto();
    await sleep(400);
    await page.evaluate(() => { state.status.state = 'ready'; state.status.self.id = 999000222; });
    await page.mouse.up();
    await sleep(2000);
    const nullAsked = askedFor(nullMark, [nullId]);
    check('a card admitted with no owner is not picked up by a later account',
      nullId && nullAsked === 0,
      'row ' + nullId + ' asked ' + nullAsked + ' after a ready account arrived');


    // ---- 8. a switch that reaches the page retires the old list ------------
    // The two cases above stage the account change by editing state.status,
    // which no product path does: they test the gate's ownership rule. This one
    // delivers the switch the way the product does - a state event for another
    // account - and asks whether the old account's rows and pictures survive it,
    // including through a rebuild afterwards.
    await open();
    await page.evaluate(() => { document.getElementById('messages').scrollTop = 0; });
    await sleep(600);
    const switchId = await appendPhoto();
    const switchMark = mark();
    await page.evaluate(() => handleEvent('state', {
      state: 'ready', has_api_id: true, configured: true,
      self: { id: 999000333, first_name: 'B', last_name: '', username: 'b', phone: '', photo_id: 0 },
    }));
    await sleep(800);
    const stillThere = await page.evaluate((id) => Boolean(document.querySelector('.msg[data-id="' + id + '"]')), switchId);
    await page.evaluate(() => { if (typeof renderMessages === 'function') renderMessages(); });
    await sleep(1400);
    const switchAsked = askedFor(switchMark, [switchId]);
    check('an account switch retires the old account list and its pictures',
      switchId && !stillThere && switchAsked === 0,
      'row ' + switchId + ' still in the list: ' + stillThere + ', asked ' + switchAsked + ' after the switch');


    // ---- 9. a request queued before the switch, dispatched after it --------
    // The cases above test the ownership rule where a card is admitted. This one
    // is the sequence the gate exists for at dispatch: a request admitted under
    // one account, held in the queue because both slots were busy, offered a slot
    // only after the account changed. It is the whole timing argument in one
    // sequence, and it is the only case here that describes a request that was
    // already waiting when the switch happened.
    //
    // The two in-flight requests are held open at the network - the same place
    // the asks are counted - so "in flight" is a fact and not a claim, and
    // releasing them is what lets the queue move. The deadline is 130s, far
    // longer than this case takes, so nothing here depends on a timeout.
    // The interception is installed before the page loads, because a request
    // that has already gone out cannot be held. It holds nothing until the
    // switch below turns it on: the page's own load has media of its own and
    // those asks are not part of this case.
    let holding = false;
    const heldOpen = [];
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (holding && req.url().includes('/api/media')) { heldOpen.push(req); return; }
      req.continue().catch(() => {});
    });
    // A fresh load, because the case above delivered an account switch and the
    // page keeps that account until it reloads. The query goes before the hash:
    // after it, the URL differs only in the fragment, nothing reloads, and the
    // case would stage itself against the account it is supposed to have left.
    const cut = url.indexOf('#');
    const base = cut < 0 ? url : url.slice(0, cut);
    const hash = cut < 0 ? '' : url.slice(cut);
    await page.goto(base + (base.includes('?') ? '&' : '?') + 'case=9' + hash, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { visible: true });
    await page.click('#chatlist .row[data-peer="user:1"]');
    await page.waitForSelector('#messages .msg', { visible: true });
    await sleep(1200);
    await toBottom();
    holding = true;
    const slotsMark = mark();
    const slotA = await appendPhoto();
    const slotB = await appendPhoto();
    await sleep(400);
    const inFlight = askedFor(slotsMark, [slotA, slotB]);
    const queuedMark = mark();
    const queuedId = await appendPhoto();
    await sleep(300);
    const whileBusy = await page.evaluate((id) => {
      const card = document.querySelector('.msg[data-id="' + id + '"]');
      return {
        state: (card && card.dataset.state) || '',
        depth: typeof mediaQueue === 'undefined' ? -1 : mediaQueue.length,
      };
    }, queuedId);
    const askedWhileBusy = askedFor(queuedMark, [queuedId]);
    // The switch the product delivers: a state event for another account. It
    // empties the list and the conversation but it does not empty the queue,
    // which is what leaves a request admitted by the old account waiting for a
    // slot that the new account will hand out.
    await page.evaluate(() => handleEvent('state', {
      state: 'ready', has_api_id: true, configured: true,
      self: { id: 999000444, first_name: 'C', last_name: '', username: 'c', phone: '', photo_id: 0 },
    }));
    await sleep(200);
    for (const req of heldOpen.splice(0)) req.continue().catch(() => {});
    await sleep(2200);
    const queuedAsked = askedFor(queuedMark, [queuedId]);
    check('a request queued before an account switch is never dispatched after it',
      Boolean(slotA) && Boolean(slotB) && Boolean(queuedId) && inFlight === 2 &&
        askedWhileBusy === 0 && queuedAsked === 0,
      'slots ' + slotA + ',' + slotB + ' asked ' + inFlight + '; queued ' + queuedId +
        ' was ' + whileBusy.state + ' with ' + whileBusy.depth + ' in the queue, asked ' +
        queuedAsked + ' across the switch');


    // ---- 10. the owner term at dispatch, with the scope left alone ---------
    // Case 9 changes the account the way the product does, with a state event,
    // and that path changes chatMenuScope() as well - so at dispatch the scope
    // term in current() is already false and the owner term never decides
    // anything there. Deleting `&& ownerStill()` from current() leaves case 9
    // green, which is why this case exists.
    //
    // Here the account changes and the scope does not: the same edit case 6
    // makes, on the same signed-in state, with no state event. The card was
    // admitted before the change, so the admission check has already passed;
    // both slots are busy, so it waits; and when a slot frees the only term in
    // current() that can refuse it is the owner comparison. If this case cannot
    // be made to red with that term deleted, the term is dead on this path and
    // that is worth knowing rather than papering over.
    await page.setRequestInterception(true);
    let holding10 = false;
    const held10 = [];
    page.on('request', (req) => {
      if (holding10 && req.url().includes('/api/media')) { held10.push(req); return; }
      req.continue().catch(() => {});
    });
    const cut10 = url.indexOf('#');
    const base10 = cut10 < 0 ? url : url.slice(0, cut10);
    const hash10 = cut10 < 0 ? '' : url.slice(cut10);
    await page.goto(base10 + (base10.includes('?') ? '&' : '?') + 'case=10' + hash10, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { visible: true });
    await page.click('#chatlist .row[data-peer="user:1"]');
    await page.waitForSelector('#messages .msg', { visible: true });
    await sleep(1200);
    await toBottom();
    holding10 = true;
    const slotMark10 = mark();
    const a10 = await appendPhoto();
    const b10 = await appendPhoto();
    await sleep(400);
    const inFlight10 = askedFor(slotMark10, [a10, b10]);
    const queuedMark10 = mark();
    const queuedId10 = await appendPhoto();
    await sleep(300);
    const depth10 = await page.evaluate(() => (typeof mediaQueue === 'undefined' ? -1 : mediaQueue.length));
    // The account changes; the chat and its scope do not. The snapshot is pinned
    // to the previous account's id first, because chatMenuScope() prefers the
    // snapshot's scope over signedInAccount(): without it the scope term is the
    // account term and refuses the start before ownerStill() is ever asked, and
    // deleting ownerStill() then changes nothing. With the scope pinned, the
    // owner comparison is the only thing left that can refuse the card - which
    // is the state the guard exists for, staged at the layer the guard lives at.
    // Staging found by the watch; it discriminates where the unstaged version
    // did not.
    await page.evaluate(() => {
      const old = String(state.status.self.id);
      accountView.snapshot = Object.assign({}, accountView.snapshot || {}, { scope: old });
      state.status.self.id = 999000555;
    });
    await sleep(150);
    for (const req of held10.splice(0)) req.continue().catch(() => {});
    await sleep(2200);
    const queuedAsked10 = askedFor(queuedMark10, [queuedId10]);
    check('a queued start is refused when only the account has changed, not the chat',
      Boolean(a10) && Boolean(b10) && Boolean(queuedId10) && inFlight10 === 2 &&
        depth10 >= 1 && queuedAsked10 === 0,
      'slots ' + a10 + ',' + b10 + ' asked ' + inFlight10 + '; queued ' + queuedId10 +
        ' with ' + depth10 + ' in the queue, asked ' + queuedAsked10 +
        ' after the account changed under an unchanged chat');

  } catch (err) {
    check('the harness itself completed', false, String((err && err.message) || err).slice(0, 300));
  } finally {
    await browser.close();
  }

  let bad = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  [' + r.detail + ']' : ''}`);
    if (!r.ok) bad++;
  }
  process.exit(bad ? 1 : 0);
})();
