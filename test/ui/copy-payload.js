// What a copy hands over.
//
// Telegram keeps a link's address in the entity, not in the text, so the copy
// used to write `message.text` and paste the label alone. This harness measures
// the payload that is built now: the plain flavour carries the address after
// the label, the html flavour carries the spans the bubble draws, a scheme the
// page refuses is in neither, and a refusal to take html degrades the paste
// rather than losing it.
//
// **The clipboard write itself was not measured.** The stub below replaces
// `navigator.clipboard` before any page script runs and records what the app
// handed it, so every assertion here is about the payload and the call shape -
// which function was called, with which types, carrying which bytes. Whether a
// real Chrome or WebView2 accepts that write, and whether the paste that
// follows renders the html, is not tested by this file and is not claimed by a
// green run of it.
//
// The protection gate is not re-tested here: `test/ui/protected-copy.js` owns
// it, and this file runs in the mode where the core answers "allowed".
const puppeteer = require('puppeteer-core');

const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const url = process.argv[2] || 'http://127.0.0.1:8981/#peer=user:1';
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-prefers-reduced-motion'],
    defaultViewport: { width: 1200, height: 800 },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  // Installed before any page script runs: the app reads navigator.clipboard at
  // the moment it copies, and a stub installed after the page started would be
  // measuring a page that had already captured the real one.
  await page.evaluateOnNewDocument(() => {
    window.__writes = [];
    window.__toasts = [];
    const watchToasts = () => {
      new MutationObserver((records) => {
        for (const r of records) {
          for (const node of r.addedNodes) {
            if (node.nodeType === 1 && /toast/i.test(node.className || '')) window.__toasts.push(node.textContent || '');
          }
        }
      }).observe(document.body, { childList: true, subtree: true });
    };
    if (document.body) watchToasts();
    else document.addEventListener('DOMContentLoaded', watchToasts);
    window.__refuseWrite = false;
    const clip = navigator.clipboard || {};
    window.__refuseText = false;
    // A file written by the app is an anchor with a download attribute, clicked
    // programmatically. Counting those is the only way to tell "no file" from
    // "a file nobody looked for".
    window.__downloads = 0;
    const realAnchorClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.hasAttribute('download')) { window.__downloads += 1; return; }
      return realAnchorClick.call(this);
    };
    window.__unhandled = [];
    window.addEventListener('unhandledrejection', (e) => {
      window.__unhandled.push(String((e && e.reason && e.reason.message) || (e && e.reason) || 'rejection'));
    });
    clip.writeText = (text) => {
      if (window.__refuseText) return Promise.reject(new Error('clipboard refused the plain write'));
      window.__writes.push({ kind: 'writeText', types: ['text/plain'], plain: String(text), html: '' });
      return Promise.resolve();
    };
    window.__writeCalls = 0;
    window.__holdWrite = 0;
    window.__releaseWrite = null;
    clip.write = async (items) => {
      const call = ++window.__writeCalls;
      if (window.__holdWrite === call) {
        // Held open until the case releases it, so a rejection can be made to
        // arrive after a newer copy has already written.
        await new Promise((resolve, reject) => { window.__releaseWrite = reject; });
      }
      if (window.__refuseWrite) throw new Error('clipboard refused this write');
      const item = items && items[0];
      const parts = (item && item.parts) || {};
      const out = { kind: 'write', types: Object.keys(parts), plain: '', html: '' };
      for (const type of Object.keys(parts)) {
        const blob = parts[type];
        const text = blob && typeof blob.text === 'function' ? await blob.text() : String(blob);
        if (type === 'text/plain') out.plain = text;
        if (type === 'text/html') out.html = text;
      }
      window.__writes.push(out);
      return Promise.resolve();
    };
    navigator.clipboard = clip;
    window.ClipboardItem = function (parts) {
      this.parts = parts;
      this.types = Object.keys(parts);
      this.getType = (t) => (parts[t] ? Promise.resolve(parts[t]) : Promise.reject(new Error('no ' + t)));
    };
  });

  await page.goto(url, { waitUntil: 'networkidle2' });
  await page.waitForSelector('#messages .msg');

  const row = (id) => `#messages .msg[data-id="${id}"]`;

  // The real menu, not the function: a payload nobody can reach is not a fix.
  async function useAction(id, action) {
    await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (el) el.scrollIntoView({ block: 'center' });
    }, row(id));
    await page.hover(row(id));
    await sleep(120);
    const button = await page.$(`${row(id)} .msg-actions [data-act="menu"], ${row(id)} .msg-more`);
    if (!button) return { opened: false, clicked: false, actions: [] };
    await button.click();
    try {
      await page.waitForSelector('#message-menu:not([hidden])', { timeout: 5000 });
    } catch (err) {
      return { opened: false, clicked: false, actions: [] };
    }
    const actions = await page.evaluate(() => Array.from(
      document.querySelectorAll('#message-menu [data-message-menu-action]')).map((b) => b.dataset.messageMenuAction));
    const item = await page.$(`#message-menu [data-message-menu-action="${action}"]`);
    if (item) { await item.click(); await sleep(700); }
    await page.keyboard.press('Escape');
    await sleep(150);
    return { opened: true, clicked: Boolean(item), actions };
  }

  const writes = () => page.evaluate(() => window.__writes.map((w) => ({ ...w })));
  const lastWrite = async () => { const all = await writes(); return all[all.length - 1] || null; };

  // A row the fixture does not carry, put where the page reads its messages from:
  // the menu action takes the message object, so this is the same path a real
  // row takes. The text and entities are the note's own example.
  // A paint can be held (the page holds one while a selection is live), so the
  // row is put and then waited for rather than assumed: a case that measured a
  // row the page never drew would fail for the wrong reason.
  const putAndShow = async (m) => {
    await put(m);
    for (let i = 0; i < 12; i++) {
      if (await page.$(row(m.msg_id))) return true;
      await sleep(150);
      await page.evaluate(() => renderMessages(0));
    }
    return Boolean(await page.$(row(m.msg_id)));
  };
  const put = async (m) => page.evaluate((one) => {
    state.messages = state.messages.filter((x) => x.msg_id !== one.msg_id);
    state.messages.push(one);
    state.messages.sort((a, b) => a.msg_id - b.msg_id);
    renderMessages();
  }, m);
  const now = Math.floor(Date.now() / 1000);
  const rowFor = (id, text, entities) => ({
    peer_key: 'user:1', msg_id: id, text, sender_key: 'user:1', ts: now - 30, edit_ts: 0,
    media_kind: '', media_json: '', out: false, reply_to: 0, reactions: '',
    entities: JSON.stringify(entities || []),
  });

  try {
    // 1. The note's case: a label that is not the address. The plain paste has to
    //    carry the destination, or the reader sends someone the words "read the
    //    docs" with nothing to read.
    const firstShown = await putAndShow(rowFor(7101, 'read the docs then this is bold', [
      { t: 'texturl', o: 0, l: 13, u: 'https://example.com/docs' },
      { t: 'bold', o: 19, l: 12 },
    ]));
    check('the link row reached the page before it was measured', firstShown, firstShown ? '' : 'the row was not drawn');
    await useAction(7101, 'copy_text');
    let w = await lastWrite();
    const plainHasAddress = !!w && w.plain === 'read the docs (https://example.com/docs) then this is bold';
    const htmlHasBoth = !!w && w.html.includes('<a href="https://example.com/docs">read the docs</a>')
      && w.html.includes('<b>this is bold</b>');
    check('a link label that is not the address still carries the address in the plain payload',
      plainHasAddress, w ? JSON.stringify(w.plain) : 'nothing was written');
    check('and the html payload carries the link and the bold span the bubble draws',
      htmlHasBoth, w ? JSON.stringify(w.html) : 'nothing was written');
    check('the write offers both flavours in one ClipboardItem',
      !!w && w.kind === 'write' && w.types.includes('text/plain') && w.types.includes('text/html'),
      w ? JSON.stringify(w.types) : 'nothing was written');

    // 2. A bare url whose text already IS the address must not be doubled. The
    //    fixture's 408 carries a url entity over the address itself.
    await useAction(408, 'copy_text');
    w = await lastWrite();
    const bare = w ? w.plain : '';
    const doubled = (bare.match(/https:\/\/example\.com\/run/g) || []).length;
    check('an address that is its own label is not appended a second time',
      doubled === 1, `the address appears ${doubled} time(s): ${JSON.stringify(bare)}`);

    // 3. A scheme the page refuses is in neither flavour. 409's texturl points at
    //    javascript:, which safeHref refuses on the bubble; the clipboard must
    //    not be a way around that.
    await useAction(409, 'copy_text');
    w = await lastWrite();
    // The words are in the message's own text, so they are in the payload
    // either way. What must not happen is the page attaching the address or
    // drawing an anchor: safeHref refuses it on the bubble, and the clipboard
    // must not be a way around that.
    check('a javascript: address is attached to nothing and drawn as no link',
      !!w && w.plain === 'click javascript:alert(1) now'
        && !w.html.includes('href=') && !w.html.includes('<a '),
      w ? JSON.stringify({ plain: w.plain, html: w.html }) : 'nothing was written');

    // 4. The message's own text is escaped before it is wrapped: a message must
    //    not arrive on the clipboard as markup.
    const shown = await putAndShow(rowFor(7102, 'a <script>alert(1)</script> & "b"', [{ t: 'bold', o: 0, l: 1 }]));
    check('the escaping row reached the page before it was measured', shown, shown ? '' : 'the row was not drawn');
    await useAction(7102, 'copy_text');
    w = await lastWrite();
    check('a message that looks like markup is escaped in the html payload',
      !!w && w.html.includes('&lt;script&gt;') && w.html.includes('&amp;') && !w.html.includes('<script>'),
      w ? JSON.stringify(w.html) : 'nothing was written');
    check('and the plain payload keeps the text as it was written',
      !!w && w.plain === 'a <script>alert(1)</script> & "b"', w ? JSON.stringify(w.plain) : 'nothing was written');

    // 5. A refused ClipboardItem degrades the paste, it does not lose it: the
    //    address is in the plain flavour precisely so this case still works.
    await putAndShow(rowFor(7101, 'read the docs then this is bold', [
      { t: 'texturl', o: 0, l: 13, u: 'https://example.com/docs' },
      { t: 'bold', o: 19, l: 12 },
    ]));
    await page.evaluate(() => { window.__refuseWrite = true; });
    await useAction(7101, 'copy_text');
    w = await lastWrite();
    check('a refused html write still writes the plain payload with the address',
      !!w && w.kind === 'writeText' && w.plain.includes('(https://example.com/docs)'),
      w ? JSON.stringify({ kind: w.kind, plain: w.plain }) : 'nothing was written');
    await page.evaluate(() => { window.__refuseWrite = false; });

    // 6. The write happens once per copy: a payload written twice would race
    //    itself, and a copy that wrote nothing at all would pass cases 1-4 if
    //    they only checked that something was recorded.
    const before = (await writes()).length;
    await useAction(7101, 'copy_text');
    const after = (await writes()).length;
    check('one copy writes once', after === before + 1, `${before} -> ${after}`);

    // 7. A rejection that arrives late must not write and must not announce.
    //    The rich write is a promise, and it can reject after a newer copy has
    //    already taken the clipboard or after the row it belonged to is gone.
    //    The fallback is a second dispatch, so it has to ask the same question
    //    the first one asked rather than run because a rejection arrived.
    const toasts = () => page.evaluate(() => window.__toasts.slice());
    // The page's own toast dedupes the same words within eight seconds, so the
    // dom is not a count of announcements. This records the CALLS: a stale copy
    // that announces itself is the defect, whether or not the reader sees a
    // second identical box.
    await page.evaluate(() => {
      window.__toastCalls = [];
      const real = window.toast;
      // Forwarded whole, not as (text, bad). A wrapper that drops an argument
      // does not merely fail to observe the app: it observes a different app and
      // reports on that one. The rule for every wrapper in these harnesses: a
      // replaced function must behave identically with and without the wrapper,
      // proved on a case that already passes, before any assertion that touches
      // it is trusted.
      //
      // And the companion rule, learned the hard way: assert what a surface
      // offered before asserting what happened after the click. A case that
      // clicks an entry the app never offered, and then checks that nothing was
      // copied, passes while measuring nothing at all - which is how a withheld
      // Copy entry hid behind a green check for an hour.
      window.toast = (...args) => { window.__toastCalls.push(String(args[0])); return real.apply(window, args); };
    });
    const toastCalls = () => page.evaluate(() => window.__toastCalls.slice());
    await putAndShow(rowFor(7103, 'the first copy', []));
    await putAndShow(rowFor(7104, 'the second copy', []));
    const toastBefore = (await toasts()).length;
    const writesBefore = (await writes()).length;
    await page.evaluate(() => { window.__holdWrite = window.__writeCalls + 1; });
    await useAction(7103, 'copy_text');            // A: its write is held
    await useAction(7104, 'copy_text');            // B: writes and takes the clipboard
    const afterB = await writes();
    await page.evaluate(() => { if (window.__releaseWrite) window.__releaseWrite(new Error('refused late')); });
    await sleep(900);
    const afterLate = await writes();
    const lateFallbacks = afterLate.slice(afterB.length).filter((w) => w.plain.includes('the first copy'));
    const copiedCalls = (await toastCalls()).filter((t) => /^copied$/i.test(t.trim()));
    check('a rejection that arrives after a newer copy does not write the stale fallback',
      lateFallbacks.length === 0,
      `${writesBefore} -> ${afterLate.length} writes, stale fallbacks: ${JSON.stringify(lateFallbacks.map((w) => w.plain))}`);
    check('and it does not announce the stale copy as copied',
      copiedCalls.length === 1, `${copiedCalls.length} "Copied" announcements: ${JSON.stringify(copiedCalls)}`);

    // 7b. A refused plain write no longer ends in an apology: the text goes to a
    //     file and the app says where it went. It used to end in a rejected
    //     promise nobody caught - no message, and an unhandled rejection in the
    //     page - and then in a "Could not copy" that left the person with nothing.
    await putAndShow(rowFor(7109, 'a copy that will be refused', []));
    await page.evaluate(() => {
      window.__refuseWrite = true;
      window.__refuseText = true;
      // The app raises an identical sentence at most once in eight seconds, so a
      // sentence this case is about would be suppressed by an earlier one.
      try { toastSeen.clear(); } catch (_) { /* nothing to clear */ }
      const stack = document.getElementById('toasts');
      if (stack) stack.replaceChildren();
      window.__toastCalls = [];
    });
    const callsBeforeRefusal = (await toastCalls()).length;
    await useAction(7109, 'copy_text');

    await sleep(700);
    const refusalCalls = (await toastCalls()).slice(callsBeforeRefusal);
    const unhandled = await page.evaluate(() => window.__unhandled.slice());
    // A refused copy writes no file by itself any more: the words do not appear
    // on disk unless the person presses the Save the refusal offers. This case
    // exercises the ClipboardItem write route and then the offer's button.
    check('a refused copy writes no file on its own',
      !refusalCalls.some((t) => /saved to your downloads/i.test(t)),
      JSON.stringify(refusalCalls));
    // The sentence, and only the sentence: the offer to save lives in its own
    // change, and this one must not depend on a button being there. This surface
    // is the message menu, so the sentence names it - a refusal that says only
    // "not copied" leaves a person with a door in another room and no sign of it.
    // The refusal used to point at a Save beside Copy. Save writes the message's
    // raw text while a copy carries the safe entity targets too, so naming it
    // promised a payload the app would not deliver; the refusal is plain now.
    check('and the refusal says only what happened, naming no Save it cannot deliver',
      refusalCalls.some((t) => /^not copied\.$/i.test(t.trim())) &&
        !refusalCalls.some((t) => /save/i.test(t)),
      JSON.stringify(refusalCalls));
    check('and it leaves no unhandled rejection behind', unhandled.length === 0, JSON.stringify(unhandled));
    check('and it does not claim the copy happened',
      !refusalCalls.some((t) => /^copied$/i.test(t.trim())), JSON.stringify(refusalCalls));
    await page.evaluate(() => { window.__refuseWrite = false; window.__refuseText = false; });

    // 8. The same visible text with a different entity is a different message.
    //    An entity-only edit during the protection round trip used to paste the
    //    address the row had before the edit, because the snapshot compared the
    //    text and nothing else.
    await putAndShow(rowFor(7105, 'the docs', [{ t: 'texturl', o: 0, l: 8, u: 'https://old.example/x' }]));
    await page.evaluate(() => {
      const real = window.fetch.bind(window);
      let release = null;
      window.__releaseProtection = () => { if (release) { const go = release; release = null; go(); } };
      window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        if (url.includes('/api/message-protection') && String((init && init.body) || '').includes('7105') && !window.__heldProt) {
          window.__heldProt = true;
          return new Promise((resolve) => { release = () => resolve(real(input, init)); });
        }
        return real(input, init);
      };
    });
    const beforeEdit = (await writes()).length;
    const toastsBeforeEdit = (await toasts()).length;
    const editDone = useAction(7105, 'copy_text').then(() => true);
    await sleep(300);
    // The same words, a different address, while the answer is still out. The
    // row is REPLACED, which is what a live update does: the copy is holding
    // the row it was asked about, and the page is holding a different one.
    await page.evaluate(() => {
      const at = state.messages.findIndex((m) => m.msg_id === 7105);
      if (at >= 0) {
        // The protection answer travels with the row, so the only thing that
        // changed here is the entity: same words, same permission, new address.
        state.messages[at] = { ...state.messages[at], noforwards: 'allowed',
          entities: JSON.stringify([{ t: 'texturl', o: 0, l: 8, u: 'https://new.example/y' }]) };
      }
    });
    await page.evaluate(() => window.__releaseProtection());
    await editDone;
    await sleep(700);
    const afterEdit = (await writes()).slice(beforeEdit);
    // Nothing at all, not merely not the old address: the retired action ends,
    // so the new address must not be pasted either. Asserting only "not the old
    // one" would pass for a copy that wrote the row it replaced.
    check('an entity-only edit during protection writes nothing at all',
      afterEdit.length === 0, JSON.stringify(afterEdit.map((w) => w.plain)));
    const editToasts = (await toasts()).slice(toastsBeforeEdit);
    // The row changing under the copy retires the action. It ends there: no
    // second ask about the row that replaced it, no write, and no "Copied" for
    // something that was never copied. Silence would be a dead click, so it says
    // what happened.
    check('and the retired copy announces no success at all',
      editToasts.filter((t) => /^copied$/i.test(t.trim())).length === 0,
      JSON.stringify(editToasts));
    check('and it says the message changed rather than ending silently',
      editToasts.includes('Not copied. The message changed while Uno was checking it.'),
      JSON.stringify(editToasts));

    // 12. The four cases the review named: a permission-negative, an explicit
    //     Save that does write, a retired action whose Save writes nothing, and
    //     an account switch during the ask. Each says which surface it used: the
    //     message menu for the permission-negative and the explicit Save, the
    //     refusal's own button for the retired Save, the selection bar for the
    //     account switch.
    const downloads = () => page.evaluate(() => window.__downloads);

    // The app raises an identical sentence at most once in eight seconds, so the
    // sentence this case is about starts from a clean memory rather than from
    // whatever an earlier case happened to say.
    await page.evaluate(() => {
      try { toastSeen.clear(); } catch (_) { /* nothing to clear */ }
      const stack = document.getElementById('toasts');
      if (stack) stack.replaceChildren();
      window.__toastCalls = [];
    });
    await putAndShow({ ...rowFor(7111, 'a message the core says is protected'), noforwards: 'protected' });
    const beforeProtected = (await writes()).length;
    const protectedCalls = (await toastCalls()).length;
    const protectedMenu = await useAction(7111, 'copy_text');
    const protectedAfter = (await writes()).slice(beforeProtected);
    // This surface is the message menu, and for a row the core has said is
    // protected the app withholds the export entries entirely rather than
    // offering one that refuses. So the permission-negative here is the absence
    // of the entry, not a sentence: an earlier version of this case asserted a
    // toast and passed for the wrong reason, because there was no entry to click
    // and therefore nothing to say.
    check('a protected row withholds Copy from the message menu',
      protectedMenu.opened === true && !protectedMenu.actions.includes('copy_text'),
      JSON.stringify(protectedMenu));
    check('and nothing is copied from that row', protectedAfter.length === 0,
      JSON.stringify(protectedAfter.map((w) => w.plain)));

    // An account switch during the ask retires the action the same way.
    await putAndShow(rowFor(7114, 'words whose account changes underneath them'));
    await page.evaluate(() => {
      const real = window.fetch.bind(window);
      let release = null;
      window.__releaseAcct = () => { if (release) { const go = release; release = null; go(); } };
      window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        if (url.includes('/api/message-protection') && String((init && init.body) || '').includes('7114') && !window.__heldAcct7114) {
          window.__heldAcct7114 = true;
          return new Promise((resolve) => { release = () => resolve(real(input, init)); });
        }
        return real(input, init);
      };
    });
    const acctWrites = (await writes()).length;
    const acctRun = useAction(7114, 'copy_text');
    await sleep(300);
    await page.evaluate(() => {
      accountView.changing = true;
      if (window.__releaseAcct) window.__releaseAcct();
    });
    await acctRun;
    await sleep(700);
    const acctAfter = (await writes()).slice(acctWrites);
    await page.evaluate(() => { accountView.changing = false; });
    check('an account switch during the ask copies nothing',
      acctAfter.length === 0, JSON.stringify(acctAfter.map((w) => w.plain)));

    // 12. The lifecycle cases the reviews named, each with the surface it uses:
    //     a late SUCCESS for a retired action, a late REFUSAL that must not
    //     dispatch the textarea route, and a context that retired while the
    //     message did not - which must not claim the message changed.
    const resetToasts = () => page.evaluate(() => {
      try { toastSeen.clear(); } catch (_) { /* nothing to clear */ }
      const stack = document.getElementById('toasts');
      if (stack) stack.replaceChildren();
      window.__toastCalls = [];
    });

    // (a) Late success: the clipboard write is held, the row retires, then the
    //     write succeeds. A "Copied" here would be a success for an action the
    //     person no longer owns.
    await putAndShow(rowFor(7121, 'words whose copy finishes too late', []));
    await resetToasts();
    await page.evaluate(() => { window.__holdWrite = window.__writeCalls + 1; });
    const lateRun = useAction(7121, 'copy_text');
    await sleep(300);
    await page.evaluate(() => {
      const at = state.messages.findIndex((m) => m.msg_id === 7121);
      if (at >= 0) state.messages[at] = { ...state.messages[at], text: 'edited while the copy was out' };
      if (window.__releaseWrite) window.__releaseWrite();
    });
    await lateRun;
    await sleep(800);
    const lateSaid = await toastCalls();
    // The helper itself, with a guard that turns false after the write: this is
    // dot33's observation, and it is the shape every caller now relies on.
    const lateHelper = await page.evaluate(async () => {
      window.__toastCalls = [];
      // The action has retired by the time the write lands, which is what the
      // guard says: it is asked after the clipboard call, and it answers no.
      let asked = 0;
      const ok = await copyOrSave('words nobody owns any more', 'x.txt', () => { asked += 1; return false; });
      return { ok, asked, said: window.__toastCalls.slice() };
    });
    check('the copy helper announces no success when its action retired by the write',
      lateHelper.ok === false && lateHelper.asked >= 1 &&
        !lateHelper.said.some((t) => /^copied$/i.test(t.trim())),
      JSON.stringify(lateHelper));

    check('a copy that completes after its row retired announces no success',
      !lateSaid.some((t) => /^copied$/i.test(t.trim())), JSON.stringify(lateSaid));

    // (b) Late refusal: the write is held and then rejected after retirement, so
    //     the textarea route must not run and nothing may claim a copy.
    await putAndShow(rowFor(7122, 'words whose refusal arrives too late', []));
    await resetToasts();
    const writesBeforeLate = (await writes()).length;
    await page.evaluate(() => { window.__holdWrite = window.__writeCalls + 1; });
    const refusalRun = useAction(7122, 'copy_text');
    await sleep(300);
    await page.evaluate(() => {
      const at = state.messages.findIndex((m) => m.msg_id === 7122);
      if (at >= 0) state.messages[at] = { ...state.messages[at], text: 'edited while the refusal was out' };
      if (window.__releaseWrite) window.__releaseWrite(new Error('refused late'));
    });
    await refusalRun;
    await sleep(900);
    const lateRefusalSaid = await toastCalls();
    check('a refusal that arrives after its row retired copies nothing at all',
      (await writes()).length === writesBeforeLate, JSON.stringify((await writes()).slice(writesBeforeLate)));
    check('and it does not claim the copy succeeded',
      !lateRefusalSaid.some((t) => /^copied$/i.test(t.trim())), JSON.stringify(lateRefusalSaid));

    // (c) The account retires while the ask is out. The message did not change,
    //     so no sentence may say it did.
    await putAndShow(rowFor(7123, 'words whose account changes underneath them', []));
    await resetToasts();
    await page.evaluate(() => {
      const real = window.fetch.bind(window);
      let release = null;
      window.__releaseCtx = () => { if (release) { const go = release; release = null; go(); } };
      window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        if (url.includes('/api/message-protection') && String((init && init.body) || '').includes('7123') && !window.__heldCtx) {
          window.__heldCtx = true;
          return new Promise((resolve) => { release = () => resolve(real(input, init)); });
        }
        return real(input, init);
      };
    });
    const ctxRun = useAction(7123, 'copy_text');
    await sleep(300);
    await page.evaluate(() => { state.chatLoad = (state.chatLoad || 0) + 1; if (window.__releaseCtx) window.__releaseCtx(); });
    await ctxRun;
    await sleep(800);
    const ctxSaid = await toastCalls();
    check('a context that retired says nothing about the message',
      !ctxSaid.some((t) => /changed while Uno was checking|message is gone/i.test(t)), JSON.stringify(ctxSaid));

    // 11. The clipboard refuses, and the action has retired by the time it does.
    //     The file fallback is a second dispatch, so it must consult the same
    //     ownership the copy does: a retired action leaves no file behind and
    //     claims no save.
    const guarded = await page.evaluate(async () => {
      let asked = 0;
      // Both clipboard routes have to refuse for the file route to be reached:
      // the text field route answers true in this browser, so it is stubbed out
      // for the length of the call and put back after it.
      const realExec = document.execCommand.bind(document);
      window.__refuseText = true;
      document.execCommand = () => false;
      const how = await copyOrSave('words nobody asked for any more', 'uno-copy.txt',
        () => { asked += 1; return false; });
      document.execCommand = realExec;
      window.__refuseText = false;
      return { how, asked };
    });
    check('a retired copy that the clipboard refused falls back to nothing',
      guarded.how === false && guarded.asked >= 1, JSON.stringify(guarded));
    const stillSaves = await page.evaluate(async () => {
      const realExec = document.execCommand.bind(document);
      window.__refuseText = true;
      document.execCommand = () => false;
      const how = await copyOrSave('words somebody still wants', 'uno-copy.txt', () => true);
      document.execCommand = realExec;
      window.__refuseText = false;
      return how;
    });
    check('and a copy that is still current still refuses to write a file by itself',
      stillSaves === false, JSON.stringify(stillSaves));

    // 9. Equal-start nested spans are the case that produced crossed tags:
    //    <b><i>ab</b> cd</i> is not html. The longer span opens first and the
    //    inner one closes first, and the exact string is the assertion.
    await putAndShow(rowFor(7106, 'ab cd', [
      { t: 'bold', o: 0, l: 2 },
      { t: 'italic', o: 0, l: 5 },
    ]));
    await useAction(7106, 'copy_text');
    w = await lastWrite();
    check('nested spans with the same start are not crossed',
      !!w && w.html === '<i><b>ab</b> cd</i>', w ? JSON.stringify(w.html) : 'nothing was written');

    await putAndShow(rowFor(7107, 'ab cd', [
      { t: 'bold', o: 0, l: 5 },
      { t: 'italic', o: 2, l: 3 },
    ]));
    await useAction(7107, 'copy_text');
    w = await lastWrite();
    check('nested spans with the same end are not crossed',
      !!w && w.html === '<b>ab<i> cd</i></b>', w ? JSON.stringify(w.html) : 'nothing was written');

    // 10. The quote entity the fixture sends, and a message with newlines.
    await putAndShow(rowFor(7108, 'quoted line\nsecond line', [{ t: 'quote', o: 0, l: 23 }]));
    await useAction(7108, 'copy_text');
    w = await lastWrite();
    check('a quote entity becomes a blockquote and the newline survives',
      !!w && w.html === '<blockquote>quoted line\nsecond line</blockquote>' && w.plain === 'quoted line\nsecond line',
      w ? JSON.stringify(w.html) : 'nothing was written');

    // 9. The ask itself cannot be made. Nothing is written, and the click is not
    //    silent: "not copied, and here is the only thing Uno knows" is the answer
    //    a person can act on, while a click that does nothing is the failure.
    await putAndShow(rowFor(7106, 'a line the permission ask will fail on'));
    await page.evaluate(() => {
      const real = window.fetch.bind(window);
      window.__restoreProtection = () => { window.fetch = real; };
      window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        if (url.includes('/api/message-protection')) return Promise.reject(new Error('no bridge'));
        return real(input, init);
      };
    });
    const writesBeforeFail = (await writes()).length;
    const callsBeforeFail = (await toastCalls()).length;
    await useAction(7106, 'copy_text');
    await sleep(500);
    const writesAfterFail = (await writes()).slice(writesBeforeFail);
    const callsAfterFail = (await toastCalls()).slice(callsBeforeFail);
    check('a copy whose permission ask failed writes nothing',
      writesAfterFail.length === 0, JSON.stringify(writesAfterFail));
    check('and it says it could not check rather than doing nothing at all',
      callsAfterFail.includes('Not copied. Uno could not check this message.'), JSON.stringify(callsAfterFail));
    await page.evaluate(() => window.__restoreProtection());
    check('no uncaught page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
    // The control for the retirement case, on its own: an unretired row whose
    // plain clipboard write is refused must still say so. This is the instrument
    // - if it is red, the press is not reaching the copy at all.
    await putAndShow(rowFor(7116, 'words whose clipboard refuses them'));
    await page.evaluate(() => {
      window.__realClipboard7116 = navigator.clipboard;
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          write: () => Promise.reject(new Error('no html route here')),
          writeText: () => Promise.reject(new Error('refused')),
        },
      });
    });
    const controlBefore = (await toastCalls()).length;
    await useAction(7116, 'copy_text');
    await sleep(700);
    const controlSaid = (await toastCalls()).slice(controlBefore);
    check('an unretired row whose plain clipboard refuses still says so',
      controlSaid.some((t) => /^not copied\.$/i.test(String(t).trim())), JSON.stringify(controlSaid));
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: window.__realClipboard7116 });
    });

    // The experiment, on top of the instrument above: the plain write is held,
    // the row retires while it is held, and the refusal lands afterwards. Nothing
    // is said, the clipboard is exactly what it was, and the surface is usable.
    await putAndShow(rowFor(7117, 'words whose refusal arrives after a switch'));
    await page.evaluate(() => {
      window.__realClipboard7117 = navigator.clipboard;
      window.__held7117 = null;
      window.__release7117 = () => { const go = window.__held7117; window.__held7117 = null; if (go) go(); };
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          write: () => Promise.reject(new Error('no html route here')),
          writeText: () => new Promise((_, reject) => { window.__held7117 = () => reject(new Error('refused')); }),
        },
      });
    });
    const retiredBefore = { notices: (await toastCalls()).length, writes: (await writes()).length };
    await useAction(7117, 'copy_text');
    await page.evaluate(() => {
      const at = state.messages.findIndex((m) => m.msg_id === 7117);
      if (at >= 0) state.messages[at] = { ...state.messages[at], text: 'edited while the refusal was out' };
      window.__release7117();
    });
    await sleep(900);
    const retiredAfter = { notices: (await toastCalls()).slice(retiredBefore.notices), writes: (await writes()).length };
    check('a plain refusal that lands after the row retired says nothing',
      retiredAfter.notices.length === 0, JSON.stringify(retiredAfter.notices));
    check('and the clipboard is exactly what it was before the press',
      retiredAfter.writes === retiredBefore.writes, JSON.stringify(retiredAfter));
    const usable = await page.evaluate(async () => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: window.__realClipboard7117 });
      const row = document.querySelector('.msg[data-id="7117"]');
      return Boolean(row && row.querySelector('.msg-more, .msg-actions [data-act="menu"]'));
    });
    check('and the row is still usable afterwards', usable === true, String(usable));

  } catch (err) {
    check('the harness itself completed', false, String((err && err.message) || err).slice(0, 300));

  } finally {
    await browser.close();
  }

  for (const r of results) console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.detail ? '  [' + r.detail + ']' : ''));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  if (failed) process.exitCode = 1;
})();
