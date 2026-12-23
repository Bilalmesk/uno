const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Common Telegram service actions that used to draw only "A service message."
// now say what happened: the auto-delete timer changed, a screenshot was
// taken, a game score posted, the chat created, someone joined Telegram,
// history cleared, a payment sent, someone came near, a bot added, a topic
// changed. Each fixture is the media_json the core writes for that service
// name.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1100, height: 900 });
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.goto(process.argv[2] || 'http://127.0.0.1:8902/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg', { visible: true });
    await page.waitForFunction(() => state.status?.state === 'ready');

    const expected = {
      ttlchanged: 'The auto-delete timer changed.',
      screenshot: 'Someone took a screenshot.',
      gamescore: 'A game score was posted.',
      created: 'The chat was created.',
      signedup: 'Someone joined Telegram.',
      historycleared: 'The chat history was cleared.',
      payment: 'A payment was sent.',
      proximity: 'Someone came near.',
      botallowed: 'The bot was allowed to send direct messages.',
      topic: 'The topic changed.',
    };
    const drawn = await page.evaluate((names) => {
      const now = Math.floor(Date.now() / 1000);
      let id = 9300;
      for (const name of names) {
        window.__unoEvent('message', {
          peer_key: 'user:1',
          message: {
            peer_key: 'user:1', msg_id: ++id, sender_key: 'user:1', ts: now + id,
            text: '', media_kind: 'service',
            media_json: JSON.stringify({ kind: 'service', name }),
            out: false, reply_to: 0, edit_ts: 0,
          },
        });
      }
      const out = {};
      for (const row of document.querySelectorAll('#messages .msg[data-id]')) {
        const id = Number(row.dataset.id);
        if (id < 9301) continue; // only the rows this harness injected
        // A service message is a line of text in the conversation's flow, not a
        // card in a bubble: no bubble, no avatar, no timestamp.
        const label = row.querySelector('.service-line');
        if (label && !row.querySelector('.bubble') && !row.querySelector('.avatar') && !row.querySelector('.time')) {
          out[id] = label.textContent.trim();
        }
      }
      return out;
    }, Object.keys(expected));
    const values = Object.values(drawn);
    for (const label of Object.values(expected)) {
      assert.ok(values.includes(label), `a service card says "${label}"; drawn: ${JSON.stringify(values)}`);
    }
    assert.ok(!values.includes('A service message.'), 'no known action falls back to the generic sentence');
    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    console.log('Service labels: the common service actions say what happened.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
