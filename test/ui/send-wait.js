// A send Telegram will not take yet has to say how long.
//
// Slow mode answers a send with a wait. The row said it did not go and nothing
// said for how long, so the next press failed the same way. The Send button now
// carries the wait: it counts down, says the seconds, and comes back on its own.
// The second case here is a send that fails for another reason, which must keep
// the plain failure and must not put a countdown on the button.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const url = process.argv[2] || 'http://127.0.0.1:8901/';
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    defaultViewport: { width: 1120, height: 820 },
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  try {
    const peer = { key: 'user:12', kind: 'user', id: 12, title: 'Empty contact', bot: false, self: false };
    let refuseWithWait = true;
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const tail = new URL(request.url());
      const answer = (body, status = 200) => request.respond({ status, contentType: 'application/json', body: JSON.stringify(body) });
      switch (tail.pathname) {
        case '/api/state':
          return answer({ state: 'ready', self: { id: 90, first_name: 'Synthetic owner' }, configured: true });
        case '/api/dialogs':
          return answer({ dialogs: [{ peer, dialog: { peer_key: peer.key, unread: 0, read_inbox: 0, top_message: 0 } }] });
        case '/api/messages':
          return answer({ messages: [], peers: { [peer.key]: peer }, next_before: 0, read_inbox: 0, read_inbox_known: true });
        case '/api/send':
          if (refuseWithWait) {
            return answer({ error: 'too many attempts, Telegram asks you to wait 3 seconds', retry_after: 3 }, 429);
          }
          return answer({ error: 'Telegram refused this message' }, 502);
        default:
          return request.continue();
      }
    });

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#chatlist [data-peer="user:12"]', { timeout: 20000 });
    await page.click('#chatlist [data-peer="user:12"]');
    await page.waitForSelector('#composer', { visible: true });

    const send = async (text) => {
      await page.click('#composer');
      await page.type('#composer', text);
      await page.keyboard.press('Enter');
    };

    await send('first try');
    await page.waitForFunction(() => document.querySelector('#btn-send')?.classList.contains('send-waiting'), { timeout: 8000 });
    const first = await page.evaluate(() => {
      const button = document.querySelector('#btn-send');
      return {
        disabled: button.disabled,
        badge: button.querySelector('.send-wait')?.textContent || '',
        label: button.getAttribute('aria-label') || '',
      };
    });
    assert.equal(first.disabled, true, 'Send stayed pressable during the wait');
    assert.ok(/^[123]$/.test(first.badge), `the badge showed ${JSON.stringify(first.badge)} instead of the seconds left`);
    assert.match(first.label, /Wait \ds/, `the label read ${JSON.stringify(first.label)}`);

    // The countdown has to end on its own: three seconds later the button is
    // back and the badge is gone.
    await page.waitForFunction(() => {
      const button = document.querySelector('#btn-send');
      return button && !button.classList.contains('send-waiting') && !button.querySelector('.send-wait');
    }, { timeout: 8000 });
    const cleared = await page.evaluate(() => document.querySelector('#btn-send').getAttribute('aria-label'));
    assert.equal(cleared, 'Send (Enter)', `after the wait the label read ${JSON.stringify(cleared)}`);

    // A failure that is not a wait keeps the plain failure and no countdown.
    refuseWithWait = false;
    await send('second try');
    await page.waitForFunction(() => document.querySelector('#messages .msg.failed') !== null, { timeout: 8000 });
    const afterFailure = await page.evaluate(() => document.querySelector('#btn-send').classList.contains('send-waiting'));
    assert.equal(afterFailure, false, 'an ordinary failure put a countdown on Send');

    assert.deepEqual(errors, [], `page errors: ${errors.join('; ')}`);
    console.log('A refused send counts down on Send and comes back on its own; an ordinary failure does not.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
