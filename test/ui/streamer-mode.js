// Streamer mode: a local Appearance toggle that blurs names, avatars and
// numbers on this device so a stream or screenshot does not show who the
// person talks to. Nothing is sent to Telegram; the text stays in the DOM.
//
//   node test/ui/streamer-mode.js http://127.0.0.1:8909/#peer=user:1
//
// Runs against the ordinary stub fixture like message-width.js: it toggles the
// real Settings field and reads the computed CSS the browser paints.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: { width: 1280, height: 800 },
  });
  const page = await browser.newPage();
  const url = process.argv[2];
  try {
    const filters = () => page.evaluate(() => {
      const f = (selector) => {
        const el = document.querySelector(selector);
        return el ? getComputedStyle(el).filter : null;
      };
      const blurred = (selector) => /\d+(\.\d+)?px/.test(f(selector) || '');
      return {
        on: document.documentElement.hasAttribute('data-streamer'),
        rowName: blurred('.row-name'),
        rowText: (document.querySelector('.row-name')?.textContent || '').trim(),
        headTitle: blurred('.chat-head-text h3'),
        avatar: blurred('#chat-avatar'),
        rowTime: blurred('.row-time'),
        meta: blurred('.msg .meta'),
        sender: blurred('.msg .sender'),
        body: f('.msg .body'),
        composer: f('#composer'),
        settingsName: f('.row-name'),
      };
    });
    const toggle = async (on) => {
      await page.click('#btn-settings');
      await page.waitForSelector('#settings[open]');
      const checked = await page.$eval('#streamer-mode', el => el.checked);
      if (checked !== on) await page.click('#streamer-mode');
      await page.click('#settings-close');
      await page.waitForFunction(() => !document.querySelector('#settings').open);
    };

    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForSelector('#messages .msg');
    await page.waitForSelector('#chatlist [data-peer]');

    const before = await filters();
    assert.equal(before.on, false, 'streamer mode is off by default');
    assert.equal(before.settingsName, 'none', 'nothing is blurred before the toggle');
    assert.equal(before.composer, 'none');
    assert.equal(await page.evaluate(() => localStorage.getItem('uno-streamer-mode')), null);
    assert.equal(await page.$eval('#streamer-mode', el => el.checked), false);

    const group = '#chatlist .row[data-peer="chat:3"]';
    const preview = () => page.$eval(group + ' .row-preview', el => el.textContent);
    const plain = await preview();
    assert.match(plain, /^Karim El Yaagoubi: streamcue:/);
    await toggle(true);
    const on = await filters();
    assert.equal(on.on, true);
    assert.equal(on.rowName, true, 'chat list names are blurred');
    assert.equal(on.headTitle, true, 'the open chat title is blurred');
    assert.equal(on.avatar, true, 'avatars are blurred');
    assert.equal(on.rowTime, true, 'timestamps are blurred');
    assert.equal(on.meta, true, 'message times are blurred');
    assert.equal(on.body, 'none', 'the message body itself stays readable');
    const text = plain.slice('Karim El Yaagoubi: '.length);
    assert.equal(await preview(), text, 'the group preview keeps the message without its speaker');
    // The default history endpoint serves the private chat. Give the real
    // group row its own last message through the normal history renderer.
    await page.evaluate(() => {
      const original = window.fetch;
      const dialog = state.dialogs.find(d => d.peer.key === 'chat:3');
      window.fetch = (url, init) => {
        const u = new URL(url, location.href);
        if (u.pathname === '/api/messages' && u.searchParams.get('peer') === dialog.peer.key) {
          return Promise.resolve(Response.json({ messages: [dialog.last], peers: state.peers }));
        }
        return original(url, init);
      };
    });
    await page.click(group);
    const sender = '#messages .msg[data-id="88"] .sender';
    await page.waitForSelector(sender);
    assert.equal(await page.$eval(sender, el => el.textContent), 'Karim El Yaagoubi');
    assert.equal((await filters()).sender, true, 'the actual group sender must be blurred');
    assert.equal(await preview(), text);
    assert.equal(on.composer, 'none', 'the composer stays readable');
    assert.ok(on.rowText.length > 0, 'the name is still in the DOM (blur is paint only)');
    assert.equal(await page.evaluate(() => localStorage.getItem('uno-streamer-mode')), '1');

    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('#messages .msg');
    const reloaded = await filters();
    assert.equal(reloaded.on, true, 'a chosen on survives reloading');
    assert.equal(reloaded.rowName, true);
    assert.equal(await page.$eval('#streamer-mode', el => el.checked), true);

    await toggle(false);
    const off = await filters();
    assert.equal(off.on, false);
    assert.equal(await preview(), plain, 'turning off restores the speaker');
    assert.equal(off.rowName, false);
    assert.equal(off.avatar, false);
    assert.equal(await page.evaluate(() => localStorage.getItem('uno-streamer-mode')), '0');
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('#messages .msg');
    assert.equal((await filters()).on, false, 'a chosen off survives reloading too');

    console.log('Streamer mode: local blur of names, avatars and times, off by default, survives reload, leaves message text readable.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
