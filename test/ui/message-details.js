const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Message details say what the core already knows about one message: when it
// went out, when it was edited, when the post it forwards was published, how
// many times it was forwarded, its view and comment counters, and what the file
// it carries is. A fact Telegram never reported is left out rather than drawn
// as a zero, and the dialog is the same one the app uses for alerts without the
// red mark that says something went wrong.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1100, height: 800 });
    const errors = [];
    const precisionFailures = [];
    const precise = (label, ok, detail) => {
      console.log((ok ? 'PASS ' : 'FAIL ') + label + ': ' + JSON.stringify(detail));
      if (!ok) precisionFailures.push(label);
    };
    await page.emulateTimezone('Africa/Casablanca');
    page.on('pageerror', (err) => errors.push(err.message));
    await page.goto(process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForFunction(() => state.status?.state === 'ready');

    // One message that carries everything, rendered and opened in one evaluate:
    // a re-render between the two would remove the row the menu belongs to.
    const open = (message) => page.evaluate((message) => {
      const peer = { key: message.peer_key, kind: 'channel', id: 9, access_hash: 0, title: 'Channel' };
      state.peers[peer.key] = peer;
      if (!state.dialogs.some((d) => d.peer.key === peer.key)) {
        state.dialogs.push({ peer, dialog: { peer_key: peer.key, top_message: message.msg_id, unread: 0, read_inbox: message.msg_id } });
      }
      state.active = message.peer_key;
      state.messages = [message];
      state.searchTarget = 0;
      state.selectMode = false;
      renderMessages();
      const row = document.querySelector(`.msg[data-id="${message.msg_id}"]`);
      if (!row || !row.isConnected) return { opened: false };
      showMessageMenu(row, null, null);
      return { opened: !!document.querySelector('#message-menu [data-message-menu-action="details"]') };
    }, message);

    const full = {
      peer_key: 'channel:9', msg_id: 9001, sender_key: 'channel:9', ts: 1765000001, out: false,
      text: 'a forwarded post', media_kind: 'document', reply_to: 0, edit_ts: 1765000035,
      views: 1350, replies: 7, forwards: 41, fwd_date: 1764913637, access_hash: 876543210123456,
      media_json: JSON.stringify({ name: 'season one.srt', size: 20480, mime: 'text/plain', w: 1920, h: 1080, duration: 754, dc: 4 }),
    };

    // Opening and clicking are one unit: the menu closes the moment its row
    // stops being connected, so a wait followed by a click leaves a window where
    // a re-render removes the item between the two.
    const activate = async (message) => {
      let lastError;
      for (let attempt = 0; attempt < 3; attempt++) {
        const menu = await open(message);
        assert.ok(menu.opened, 'a message offers Message details');
        try {
          await page.click('#message-menu [data-message-menu-action="details"]');
          await page.waitForSelector('#alert-modal[open]', { visible: true });
          return;
        } catch (err) { lastError = err; }
      }
      throw lastError;
    };

    // 1. The action is offered, and it opens the dialog.
    await activate(full);

    // 2. Every fact it holds is there, each on its own line.
    const text = await page.evaluate(() => document.querySelector('#alert-modal-text').textContent);
    const lines = text.split('\n');
    const has = (label) => lines.some((line) => line.startsWith(label + ':'));
    for (const label of ['Sent', 'Edited', 'Original post', 'views', 'Forwards', 'comments', 'Name', 'Size', 'Type', 'Resolution', 'Duration', 'Data centre']) {
      assert.ok(has(label), `the details name ${label}: ${JSON.stringify(lines)}`);
    }
    assert.ok(text.includes('1,350'), 'the view counter is written as a number');
    assert.ok(text.includes('41'), 'the forward count is written');
    assert.ok(text.includes('season one.srt'), 'the file is named');
    assert.ok(text.includes('20 KB') || text.includes('20.0 KB') || text.includes('20KB'), `the size is written: ${text}`);
    assert.ok(text.includes('1920×1080'), 'the resolution is written');
    assert.ok(text.includes('12:34'), 'the duration is minutes and seconds');

    // C16: ID is the exact message's decimal token, not a grouped quantity or
    // an access hash. Verify all three timestamps to seconds in the user's
    // displayed local timezone, independently of the formatter in the app.
    const checkPrecision = async (lang, zone, source, shown) => {
      const labels = lang === 'en'
        ? ['Message ID', 'Sent', 'Edited', 'Original post']
        : ['معرّف الرسالة', 'أُرسلت', 'عُدّلت', 'المنشور الأصلي'];
      const expected = await page.evaluate(({ source, zone, lang }) => {
        const fmt = new Intl.DateTimeFormat(lang === 'ar' ? ['ar-u-nu-latn'] : [],
          { dateStyle: 'medium', timeStyle: 'medium', timeZone: zone });
        return [String(source.msg_id), ...['ts', 'edit_ts', 'fwd_date'].map(key => fmt.format(new Date(source[key] * 1000)))];
      }, {source, zone, lang});
      // Sent/Edited labels are the existing localized strings.
      if (lang === 'ar') {
        const oldLabels = await page.evaluate(() => [t('Sent'), t('Edited')]);
        labels[1] = oldLabels[0]; labels[2] = oldLabels[1];
      }
      const rows = shown.split('\n');
      for (let i = 0; i < labels.length; i++) {
        const want = labels[i] + ': ' + expected[i];
        precise(lang + ' exact ' + labels[i] + ' in ' + zone,
          rows.includes(want), {want, row:rows.find(row => row.startsWith(labels[i] + ':')) || null});
      }
      precise(lang + ' details exclude access hash',
        !shown.includes('876543210123456'), shown.includes('876543210123456'));
    };
    await checkPrecision('en', 'Africa/Casablanca', full, text);

    // 3. It is information, not a warning: the alert mark is gone.
    const marked = await page.evaluate(() => {
      const icon = document.querySelector('#alert-modal .alert-modal-icon');
      return icon ? getComputedStyle(icon).display !== 'none' : false;
    });
    assert.equal(marked, false, 'the details dialog carries no alert mark');
    await page.evaluate(() => document.querySelector('#alert-modal').close());

    // 4. A message with only a real ID and date says only those facts. A
    // zero Telegram never reported is not a fact and is not drawn.
    const plain = { peer_key: 'channel:9', msg_id: 9002, sender_key: 'channel:9', ts: 1765000100,
      out: false, text: 'an ordinary line', media_kind: '', media_json: '', reply_to: 0, edit_ts: 0 };
    await activate(plain);
    const plainLines = await page.evaluate(() => document.querySelector('#alert-modal-text').textContent.split('\n'));
    precise('plain row has exactly the real ID and sent date',
      plainLines.length === 2 && plainLines.includes('Message ID: 9002') &&
        plainLines.some(line => line.startsWith('Sent:')), plainLines);
    await page.evaluate(() => document.querySelector('#alert-modal').close());

    // Invalid data is checked directly at the real formatter boundary so a
    // malformed timestamp does not first break an unrelated message renderer.
    const malformed = await page.evaluate(() => {
      const ids = [undefined, null, 0, -1, 1.5, '9001', 2147483648, 1e12, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity];
      const dates = [undefined, null, 0, -1, 1.5, '1765000001', Number.MAX_SAFE_INTEGER + 1, 8640000000001, NaN, Infinity];
      const read = (message) => {
        try { return {lines:messageDetailLines(message)}; }
        catch(e) { return {error:e.name}; }
      };
      const original = window.fetch;
      let calls = 0;
      window.fetch = (...args) => { calls++; return original(...args); };
      try {
        return {ids:ids.map(x => read({msg_id:x})),
          dates:dates.map(x => read({ts:x, edit_ts:x, fwd_date:x})),
          max:read({msg_id:2147483647}),
          validID:read({msg_id:9001,ts:Infinity}),
          validDate:read({msg_id:1e12,ts:1765000001}), calls};
      } finally { window.fetch = original; }
    });
    precise('missing/invalid IDs including local stand-in are omitted',
      malformed.ids.every(result => !result.error && result.lines.length === 0), malformed.ids);
    precise('missing/invalid dates are omitted without throwing',
      malformed.dates.every(result => !result.error && result.lines.length === 0), malformed.dates);
    precise('largest protocol message ID is shown without grouping',
      malformed.max.lines?.join('\n') === 'Message ID: 2147483647', malformed.max);
    precise('invalid date does not hide an exact real ID',
      malformed.validID.lines?.join('\n') === 'Message ID: 9001', malformed.validID);
    precise('a stand-in ID does not hide a valid date',
      malformed.validDate.lines?.length === 1 && malformed.validDate.lines[0].startsWith('Sent:'),
      malformed.validDate);
    precise('formatter does not make network requests', malformed.calls === 0, malformed.calls);

    // 5. Arabic. The words the app already says are reused; the new ones are
    //    proposed for review, so the Arabic window reads Arabic rather than a
    //    half-translated list.
    await page.evaluate(() => localStorage.setItem('uno-lang', 'ar'));
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForFunction(() => state.status?.state === 'ready');
    const menuItem = await page.evaluate(async (message) => {
      const peer = { key: message.peer_key, kind: 'channel', id: 9, access_hash: 0, title: 'Channel' };
      state.peers[peer.key] = peer;
      if (!state.dialogs.some((d) => d.peer.key === peer.key)) {
        state.dialogs.push({ peer, dialog: { peer_key: peer.key, top_message: message.msg_id, unread: 0, read_inbox: message.msg_id } });
      }
      state.active = message.peer_key;
      state.messages = [message];
      renderMessages();
      const row = document.querySelector(`.msg[data-id="${message.msg_id}"]`);
      showMessageMenu(row, null, null);
      return document.querySelector('#message-menu [data-message-menu-action="details"]')?.textContent || '';
    }, full);
    assert.match(menuItem, /[\u0600-\u06ff]/, `the action is named in Arabic: ${menuItem}`);
    await activate(full);
    const arabicText = await page.evaluate(() => document.querySelector('#alert-modal-text').textContent);
    assert.match(arabicText, /[\u0600-\u06ff]/, `the details are Arabic: ${arabicText}`);
    assert.ok(!/^Sent:/m.test(arabicText), `no English label survives in Arabic: ${arabicText}`);
    await checkPrecision('ar', 'Africa/Casablanca', full, arabicText);
    const beforeTZ = await page.evaluate(() => messageDetailLines({ts:1765000001}).join('\n'));
    await page.emulateTimezone('America/New_York');
    // The stored timestamp is unchanged; only its local presentation moves.
    const moved = await page.evaluate(message => messageDetailLines(message).join('\n'), full);
    await checkPrecision('ar', 'America/New_York', full, moved);
    const afterTZ = await page.evaluate(() => messageDetailLines({ts:1765000001}).join('\n'));
    precise('different local timezone changes the displayed timestamp', beforeTZ !== afterTZ, {beforeTZ, afterTZ});
    const buttons = await page.evaluate(() => Array.from(document.querySelectorAll('#alert-modal > button'), el => el.id));
    precise('details keeps existing single dismiss control and adds no sharing/export action',
      JSON.stringify(buttons) === JSON.stringify(['alert-modal-ok']), buttons);
    assert.deepEqual(errors, []);
    assert.deepEqual(precisionFailures, [], 'message details precision and identity');
    console.log('Message details: the action, every fact it holds, a zero left out, no alert mark, and Arabic labels');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
