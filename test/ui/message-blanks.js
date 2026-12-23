const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A message that arrives and draws nothing is the worst failure this client
// has: the person cannot tell it from a message that never came. This harness
// renders one message per class that could draw nothing and asserts each row
// carries visible text, so a blank bubble turns it red.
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
    await page.goto((process.argv[2] || 'http://127.0.0.1:8919/'), { waitUntil: 'networkidle2' });
    await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { visible: true });
    await page.click('#chatlist .row[data-peer="user:1"]');
    await page.waitForSelector('#messages .msg[data-id="460"]', { visible: true });

    const rows = await page.evaluate(() => [...document.querySelectorAll('#messages .msg')].map(row => {
      // The time and the sender are not content: a bubble holding only those
      // is a message that drew nothing, which is exactly what this checks for.
      // A service message is a line of text now, not a bubble, so the line is
      // where its content lives. Reading only .bubble made a message that drew
      // a perfectly good line look like one that drew nothing.
      const bubble = row.querySelector('.bubble');
      const line = row.querySelector('.service-line');
      const content = bubble ? [...bubble.childNodes]
        .filter(node => !(node.nodeType === 1 && node.matches('.meta, .sender')))
        .map(node => node.textContent || '').join('').trim()
        : (line ? line.textContent.trim() : '');
      return {
        id: Number(row.dataset.id),
        text: content,
        preview: (row.querySelector('.page-preview')?.textContent || '').trim(),
        height: row.getBoundingClientRect().height,
      };
    }));
    const byId = new Map(rows.map(row => [row.id, row]));
    const classes = {
      460: 'a link preview with only an address',
      461: 'a link preview with nothing at all',
      462: 'a media kind the page has never seen',
      463: 'a poll',
      464: 'an unknown entity type beside a known one',
      465: 'a service action the core did not map',
      466: 'text that is only zero-width characters',
    };
    for (const [id, what] of Object.entries(classes)) {
      const row = byId.get(Number(id));
      assert.ok(row, `${what} is missing from the list entirely`);
      assert.ok(row.text.length > 0, `${what} drew an empty bubble`);
      assert.ok(row.height > 8, `${what} drew a row with no height`);
    }
    assert.ok(byId.get(460).preview, 'a link preview with only an address drew no preview card');
    assert.match(byId.get(460).preview, /example\.com/, 'a bare link preview names its domain');
    assert.ok(byId.get(461).preview, 'a link preview with nothing at all drew no preview card');
    assert.match(byId.get(461).preview, /Link preview/i, 'a preview with no address still says what it is');
    assert.match(byId.get(464).text, /bold and future/, 'the text around an unknown entity still renders');
    assert.equal(await page.$eval('#messages .msg[data-id="464"] .body b', el => el.textContent), 'bold',
      'the known entity beside an unknown one still lands on its own letters');
    // A media shape Telegram named that this build cannot draw still says what
    // it was (the fixture carries its kind as the media name).
    assert.match(byId.get(462).text, /Giveaway/, `an unsupported media kind names itself: ${byId.get(462).text}`);
    const storyCard = await page.evaluate(() => {
      window.__unoEvent('message', { peer_key: 'user:1', message: {
        peer_key: 'user:1', msg_id: 9901, sender_key: 'user:1', ts: Math.floor(Date.now() / 1000),
        text: '', media_kind: 'unsupported', media_json: JSON.stringify({ kind: 'unsupported', name: 'story' }),
        out: false, reply_to: 0, edit_ts: 0,
      } });
      const row = document.querySelector('#messages .msg[data-id="9901"]');
      return row ? row.querySelector('.missing-label')?.textContent || '' : 'missing';
    });
    assert.match(storyCard, /Story:/, `a story names itself on the card: ${storyCard}`);
    assert.match(storyCard, /cannot show this kind of message/, 'the card still says Uno cannot draw it');
    assert.deepEqual(errors, [], 'no page errors');
    console.log('Message blanks: every class draws something, a bare preview names its domain, and unsupported media names itself.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
