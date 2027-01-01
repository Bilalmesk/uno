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
    if (!button) return { opened: false, clicked: false };
    await button.click();
    try {
      await page.waitForSelector('#message-menu:not([hidden])', { timeout: 5000 });
    } catch (err) {
      return { opened: false, clicked: false };
    }
    const item = await page.$(`#message-menu [data-message-menu-action="${action}"]`);
    if (item) { await item.click(); await sleep(700); }
    await page.keyboard.press('Escape');
    await sleep(150);
    return { opened: true, clicked: Boolean(item) };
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
      window.toast = (text, bad) => { window.__toastCalls.push(String(text)); return real(text, bad); };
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

    // 7b. A refused plain write is the one failure the reader has to hear
    //     about: nothing reached the clipboard. It used to end in a rejected
    //     promise nobody caught - no message, and an unhandled rejection in the
    //     page - where the old one-line path said "Could not copy".
    await putAndShow(rowFor(7109, 'a copy that will be refused', []));
    await page.evaluate(() => { window.__refuseWrite = true; window.__refuseText = true; });
    const callsBeforeRefusal = (await toastCalls()).length;
    await useAction(7109, 'copy_text');
    await sleep(700);
    const refusalCalls = (await toastCalls()).slice(callsBeforeRefusal);
    const unhandled = await page.evaluate(() => window.__unhandled.slice());
    check('a refused plain write says it could not copy',
      refusalCalls.some((t) => /could not copy/i.test(t)),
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
    check('an entity-only edit during protection does not paste the previous address',
      !afterEdit.some((w) => (w.plain || '').includes('old.example')),
      JSON.stringify(afterEdit.map((w) => w.plain)));
    const editToasts = (await toasts()).slice(toastsBeforeEdit);
    check('and nothing is announced as copied when the row changed under the copy',
      !editToasts.some((t) => /^copied$/i.test(t.trim())),
      JSON.stringify(editToasts));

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

    // 11. The two image corrections, which had no cases of their own.
    //
    //     Both exports ask the caller's guard again after the point where the
    //     bytes arrive, because a row can leave the screen while a write is in
    //     flight: a reload, a delete, a switch. Copy image returned 'copied'
    //     straight after the clipboard write without asking, and the notice
    //     that follows it depended on the intent alone - so a copy whose row
    //     was reloaded under it still said "Copied" about a picture that is no
    //     longer the one on screen. Save image's two failure toasts were
    //     unguarded for the same reason: a fetch that fails after the row went
    //     away told the reader to try again on a message that is not there.
    //
    //     Each pair is a control and a retirement: the control proves the
    //     harness can hear the announcement at all, so silence in the retired
    //     case is the guard and not a toast nobody could have seen.
    const photoRow = (id) => ({
      peer_key: 'user:1', msg_id: id, text: '', sender_key: 'user:1', ts: now - 30, edit_ts: 0,
      media_kind: 'photo', media_json: '{"kind":"photo","photo_id":123,"w":2,"h":2,"size":77}',
      photo_revision: 'f'.repeat(32), out: false, reply_to: 0, reactions: '',
      entities: JSON.stringify([]),
    });
    // A clipboard write the case releases by hand, because the stub's held write
    // can only reject: the property here is about a write that SUCCEEDS after the
    // row has gone, which is the path that used to claim it copied.
    const holdImageWrite = () => page.evaluate(() => {
      // The pristine write, kept once: a second hold that captured the first
      // wrapper would nest two promises and the copy would never settle, which
      // looks exactly like a guard.
      window.__realClipWrite = window.__realClipWrite || navigator.clipboard.write.bind(navigator.clipboard);
      const real = window.__realClipWrite;
      window.__releaseImageWrite = null;
      window.__imageWriteEntered = false;
      navigator.clipboard.write = (items) => new Promise((resolve, reject) => {
        window.__imageWriteEntered = true;
        window.__releaseImageWrite = () => { try { resolve(real(items)); } catch (err) { reject(err); } };
      });
    });
    const releaseImageWrite = async () => {
      await page.evaluate(() => { if (window.__releaseImageWrite) window.__releaseImageWrite(); });
      await sleep(600);
    };

    // 11a. Copy image, control: the row stays, so the copy says it copied.
    await putAndShow(photoRow(7201));
    let imgBefore = (await toastCalls()).length;
    await holdImageWrite();
    await useAction(7201, 'copy_image');
    await releaseImageWrite();
    let imgCalls = (await toastCalls()).slice(imgBefore);
    check('an image copy whose row is still there says it copied',
      imgCalls.some((t) => /^copied$/i.test(t.trim())), JSON.stringify(imgCalls));

    // 11b. Copy image, retired: the history reloads while the write is held, and
    //      the write then succeeds. Nothing may be announced.
    await putAndShow(photoRow(7202));
    imgBefore = (await toastCalls()).length;
    await holdImageWrite();
    await useAction(7202, 'copy_image');
    // The write has to be the thing that is in flight, not the fetch: a reload
    // that lands before the pre-write check makes every version silent, and the
    // case would pass on code that has no guard at all.
    const entered = await page.waitForFunction(() => window.__imageWriteEntered === true, { timeout: 5000 })
      .then(() => true).catch(() => false);
    check('the image write was in flight before the row was retired', entered, entered ? '' : 'the copy never reached the clipboard write');
    // Retired the way another device retires a row: the message is deleted
    // under the copy while its bytes are on their way to the clipboard. A
    // reload is not used here because it also takes the export intent with it,
    // and the defect is precisely the retirement that leaves the intent alone.
    await page.evaluate((id) => {
      const one = state.messages.find((m) => m.msg_id === id);
      if (one) one.deleted = true;
    }, 7202);
    await sleep(200);
    await releaseImageWrite();
    imgCalls = (await toastCalls()).slice(imgBefore);
    check('an image copy whose row was deleted under it says nothing',
      imgCalls.length === 0, JSON.stringify(imgCalls));

    // 11c. Save image, control: the fetch fails with the row still on screen, so
    //      the reader is told the save did not happen.
    await putAndShow(photoRow(7203));
    const failMediaFetch = (id) => page.evaluate((msg) => {
      const real = window.fetch.bind(window);
      window.__releaseMedia = null;
      window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        if (url.includes('/api/media-b64') && url.includes('id=' + msg)) {
          return new Promise((resolve, reject) => {
            window.__releaseMedia = () => { window.fetch = real; reject(new Error('the bytes never arrived')); };
          });
        }
        return real(input, init);
      };
    }, id);
    const failHeldMedia = async () => {
      await page.evaluate(() => { if (window.__releaseMedia) window.__releaseMedia(); });
      await sleep(600);
    };
    let saveBefore = (await toastCalls()).length;
    await failMediaFetch(7203);
    await useAction(7203, 'save_media');
    await failHeldMedia();
    let saveCalls = (await toastCalls()).slice(saveBefore);
    check('a save that fails with the row still there says it could not save',
      saveCalls.some((t) => /could not save the image/i.test(t)), JSON.stringify(saveCalls));

    // 11d. Save image, retired: the same failure, but the row reloads first. The
    //      toast is about a message that is no longer on screen, so it must not
    //      be said at all.
    await putAndShow(photoRow(7204));
    saveBefore = (await toastCalls()).length;
    await failMediaFetch(7204);
    await useAction(7204, 'save_media');
    await page.evaluate((id) => {
      const one = state.messages.find((m) => m.msg_id === id);
      if (one) one.deleted = true;
    }, 7204);
    await sleep(200);
    await failHeldMedia();
    saveCalls = (await toastCalls()).slice(saveBefore);
    check('a save that fails after its row was deleted says nothing',
      saveCalls.length === 0, JSON.stringify(saveCalls));

    check('no uncaught page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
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
