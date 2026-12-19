const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Two composer limits and one edit gate:
//  * a media message's caption can be edited from the composer (the message is
//    the caption; Telegram edits it through the same messages.editMessage call);
//  * the composer shows a quiet UTF-16 counter only near Telegram's 4096-unit
//    ceiling, refuses to send over it (client and server), and counts an astral
//    emoji as two units, the unit Telegram measures.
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
    page.on('pageerror', (err) => errors.push(err.message));
    await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
    await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { visible: true });
    await page.click('#chatlist .row[data-peer="user:1"]');
    await page.waitForSelector('.msg[data-id="402"]', { visible: true });
    await page.waitForFunction(() => state.status?.state === 'ready');

    // A photo message whose caption text is an own message: the context menu
    // offers Edit for the caption. Inject a cache row that looks like the core
    // kept a caption on an own photo and redraw.
    await page.evaluate(() => {
      const row = state.messages.find((m) => m.msg_id === 411);
      if (row) { row.out = true; row.text = 'old caption'; row.media_kind = 'photo'; row.media_json = '{"w":320,"h":200}'; }
      renderMessages();
    });
    const captionEdit = await page.evaluate(() => {
      const row = document.querySelector('.msg[data-id="411"]');
      const menu = messageMenuActions(row, state.messages.find((m) => m.msg_id === 411));
      return menu.includes('edit');
    });
    assert.equal(captionEdit, true, 'an own media caption offers Edit');
    await page.evaluate(() => {
      state.messages = state.messages.map((m) => m.msg_id === 411 ? { ...m, out: true, text: 'old caption' } : m);
    });
    // Start the edit through the existing path and check the composer is filled
    // with the caption and the counter is quiet at this length.
    await page.evaluate(() => startEdit(411));
    assert.equal(await page.$eval('#composer', (el) => el.value), 'old caption');
    assert.equal(await page.$eval('#composer-count', (el) => el.hidden), true, 'a short caption shows no counter');
    await page.click('#edit-cancel');

    // Counter appears near the limit and counts UTF-16 units (emoji = 2).
    const setComposer = (value) => page.evaluate((v) => {
      const box = document.querySelector('#composer');
      box.value = v;
      box.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
    await setComposer('a'.repeat(3800));
    assert.equal(await page.$eval('#composer-count', (el) => el.hidden), false, 'the counter appears near the limit');
    assert.match(await page.$eval('#composer-count', (el) => el.textContent), /3,800\s*\/\s*4,096/, 'the counter shows units / limit');
    // 1990 astral emoji = 3980 units, plus 100 ascii = 4080 units: under the limit.
    await setComposer('😀'.repeat(1990) + 'a'.repeat(100));
    assert.equal(await page.$eval('#btn-send', (el) => el.disabled), false, '4080 units is not over the limit');
    // 2000 emoji = 4000 units + 97 ascii = 4097: over the limit.
    await setComposer('😀'.repeat(2000) + 'a'.repeat(97));
    assert.equal(await page.$eval('#btn-send', (el) => el.disabled), true, '4097 units disables Send');
    assert.equal(await page.$eval('#composer-count', (el) => el.classList.contains('over')), true, 'the counter marks the overflow');
    const sent = await page.evaluate(async () => {
      const before = state.messages.length;
      await sendMessage();
      return state.messages.length - before;
    });
    assert.equal(sent, 0, 'an over-limit message is refused before any optimistic bubble');
    const toast = await page.$eval('#toasts', (el) => el.textContent);
    assert.match(toast, /too long/i, 'the refusal says why');

    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    console.log('Edit caption and the 4096-unit composer limit passed.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
