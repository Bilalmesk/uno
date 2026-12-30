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
    window.__refuseWrite = false;
    const clip = navigator.clipboard || {};
    clip.writeText = (text) => {
      window.__writes.push({ kind: 'writeText', types: ['text/plain'], plain: String(text), html: '' });
      return Promise.resolve();
    };
    clip.write = async (items) => {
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
