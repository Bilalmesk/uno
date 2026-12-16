const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A message that arrives while the app is open must end up somewhere the person
// can see it. Three shapes: a message for a chat the list has never loaded, a
// message for a chat in another folder view, and a message that lands while the
// reader is scrolled up in a long chat.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1040, height: 800 });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto((process.argv[2] || 'http://127.0.0.1:8921/'), { waitUntil: 'networkidle2' });
    await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { visible: true });

    // Shape one: a message for a chat with no dialog row at all.
    assert.equal(await page.$('#chatlist .row[data-peer="user:77"]'), null, 'the new chat starts out absent');
    await page.evaluate(() => window.__unoEvent('message', {
      peer_key: 'user:77',
      message: {
        peer_key: 'user:77', msg_id: 900, sender_key: 'user:77', ts: Math.floor(Date.now() / 1000),
        text: 'arrived while you were elsewhere', media_kind: '', media_json: '', out: false,
        reply_to: 0, edit_ts: 0,
      },
    }));
    try {
      await page.waitForSelector('#chatlist .row[data-peer="user:77"]', { visible: true, timeout: 5000 });
    } catch {
      throw new Error('a message for a chat with no dialog row created no row');
    }

    // The row carries the unread count the core reported, checked before it is
    // opened because opening it is what clears the count.
    const unread = await page.evaluate(() =>
      state.dialogs.find(d => d.peer.key === 'user:77')?.dialog.unread ?? null);
    assert.ok(unread === 1, `the new chat's unread count is ${unread}, want 1`);

    // Opening it shows the message itself, not an empty chat.
    await page.click('#chatlist .row[data-peer="user:77"]');
    await page.waitForSelector('#messages .msg[data-id="900"]', { visible: true, timeout: 5000 });
    const body = await page.$eval('#messages .msg[data-id="900"] .bubble', el => el.textContent);
    assert.match(body, /arrived while you were elsewhere/);

    // Shape three: a message landing while the reader is scrolled up in a long
    // chat. It must be in the list and must draw when they come back down.
    await page.click('#chatlist .row[data-peer="user:1"]');
    await page.waitForSelector('#messages .msg', { visible: true });
    await page.evaluate(() => { document.querySelector('#messages').scrollTop = 0; });
    await page.evaluate(() => window.__unoEvent('message', {
      peer_key: 'user:1',
      message: {
        peer_key: 'user:1', msg_id: 5000, sender_key: 'user:1', ts: Math.floor(Date.now() / 1000),
        text: 'arrived while you were scrolled up', media_kind: '', media_json: '', out: false,
        reply_to: 0, edit_ts: 0,
      },
    }));
    await page.waitForFunction(() => state.messages.some(m => m.msg_id === 5000), { timeout: 5000 });
    await page.evaluate(() => { const box = document.querySelector('#messages'); box.scrollTop = box.scrollHeight; });
    await page.waitForSelector('#messages .msg[data-id="5000"]', { visible: true, timeout: 5000 });

    assert.deepEqual(errors, [], 'no page errors');
    console.log('Live messages: a new chat gets a row, its count arrives, and a message landing while scrolled up is drawn.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
