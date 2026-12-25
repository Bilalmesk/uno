const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    defaultViewport: { width: 1120, height: 820 },
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    const fixtures = [
      ['user:7', 'Fresh bot', true],
      ['user:8', 'Regular contact', false],
      ['user:9', 'Offline bot', true],
      ['user:10', 'Second bot', true],
      ['user:11', 'Already started', true],
      ['user:12', 'Empty contact', false],
    ];
    const bots = Object.fromEntries(fixtures.map(([key, title, bot]) => [key, { key, title, kind: 'user', bot }]));
    const dialogs = fixtures.map(([key]) => ({ peer: bots[key], dialog: { peer_key: key, unread: 0 } }));
    const historical = (key) => ({ msg_id: 30, peer_key: key, text: 'Real cached history', ts: 100 });
    const attempts = { 'user:7': 'a'.repeat(32), 'user:10': 'b'.repeat(32) };
    const desc = 'Useful <img src=x> bot.\nThis description is plain text.';
    const intro = (key) => ({ intro: { description: desc, attempt: attempts[key] } });
    const starts = [];
    const errors = [];
    const heldIntro = [];
    const heldStart = [];
    let failNextContact = false;
    let rejectContact;
    let holdIntroFor = 'user:7';
    let holdStartFor = 'user:7';
    let releaseIntro;
    let releaseStart;
    const introStarted = new Promise((r) => { releaseIntro = r; });
    const startPosted = new Promise((r) => { releaseStart = r; });
    page.on('pageerror', (err) => errors.push(err.message));
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const tail = new URL(request.url());
      const answer = (body, status = 200) => request.respond({ status, contentType: 'application/json', body: JSON.stringify(body) });
      const key = tail.searchParams.get('peer');
      switch (tail.pathname) {
        case '/api/dialogs':
          return answer({ dialogs });
        case '/api/messages':
          if (key === 'user:8' && failNextContact) {
            if (tail.searchParams.get('cached') === '1') return answer({ peers: { [key]: bots[key] }, messages: [] });
            rejectContact = () => { failNextContact = false; return answer({ error: 'offline' }, 502); };
            return;
          }
          return answer({
            peers: { [key]: bots[key] },
            messages: key === 'user:8' || key === 'user:11' ? [historical(key)] : [],
          });
        case '/api/bot/intro':
          if (key === 'user:9') return answer({ error: 'offline' }, 502);
          if (key === holdIntroFor) {
            holdIntroFor = '';
            heldIntro.push(() => answer(intro(key)));
            releaseIntro();
            return;
          }
          return answer(intro(key));
        case '/api/bot/start': {
          const body = JSON.parse(request.postData());
          starts.push(body);
          const result = {
            message: { peer_key: body.peer, msg_id: 500, text: '/start', out: true, ts: 101 },
          };
          if (body.peer === holdStartFor) {
            holdStartFor = '';
            heldStart.push(() => answer(result));
            releaseStart();
            return;
          }
          return answer(result);
        }
        default:
          return request.continue();
      }
    });
    await page.goto(process.argv[2] || 'http://127.0.0.1:8901/', { waitUntil: 'domcontentloaded' });
    const select = (key) => page.click('#chatlist [data-peer="' + key + '"]');
    const noCard = () => page.$eval('#messages', (el) => !el.querySelector('.bot-intro'));
    await page.waitForSelector('#chatlist [data-peer="user:7"]');
    await select('user:7');
    await introStarted;
    assert.ok(await noCard(), 'empty cache showed Start before Telegram confirmed eligibility');
    assert.equal(starts.length, 0, 'opening a bot sent a command');
    await select('user:8');
    await page.waitForSelector('.msg[data-id="30"]');
    await heldIntro.shift()();
    assert.ok(await noCard(), 'slow bot intro repainted another chat');
    assert.equal(await page.$eval('#composer', (el) => getComputedStyle(el.closest('.composer')).display === 'none'), false);

    await select('user:7');
    await page.waitForSelector('#bot-start', { visible: true });
    assert.equal(await page.$eval('.bot-intro-description', (el) => el.textContent), desc);
    assert.equal(await page.$eval('.bot-intro-description', (el) => el.childElementCount), 0, 'description became markup');
    assert.equal(await page.$eval('#composer', (el) => getComputedStyle(el.closest('.composer')).display), 'none');
    assert.equal(starts.length, 0, 'rendering the card sent Start');

    // The old card's data marker must be cleared even if the next chat
    // has no cached rows and the live response is still held or fails.
    failNextContact = true;
    await select('user:8');
    await page.waitForSelector('#messages > .hit-empty');
    const markerState = () => page.$eval('#messages', el => ({
      bot: el.hasAttribute('data-bot-intro'),
      empty: el.classList.contains('hit-empty-state'),
      composer: getComputedStyle(document.querySelector('#composer').closest('.composer')).display !== 'none',
    }));
    assert.deepEqual(await markerState(), { bot: false, empty: true, composer: true }, 'ordinary chat loading drops stale bot marker');
    assert.equal(typeof rejectContact, 'function');
    await rejectContact();
    await page.waitForSelector('#chat-retry');
    assert.deepEqual(await markerState(), { bot: false, empty: true, composer: true }, 'ordinary retry state remains centered, composer visible');
    await page.click('#chat-retry');
    await page.waitForSelector('.msg[data-id="30"]');
    assert.deepEqual(await markerState(), { bot: false, empty: false, composer: true });

    await select('user:12');
    await page.waitForSelector('#messages > .hit-empty-empty');
    assert.deepEqual(await markerState(), { bot: false, empty: true, composer: true });
    // Exercise the same append function as a live message; no redraw.
    await page.evaluate(() => appendMessage({ msg_id: 301, peer_key: 'user:12', text: 'First live message', ts: 101 }));
    await page.waitForSelector('.msg[data-id="301"]');
    assert.deepEqual(await markerState(), { bot: false, empty: false, composer: true }, 'first live append clears empty-state marker');

    await select('user:7');
    await page.waitForSelector('#bot-start', { visible: true });
    await page.focus('#bot-start');
    await page.keyboard.press('Enter');
    await startPosted;
    assert.equal(await page.$eval('#bot-start', (el) => el.disabled), true);
    await page.keyboard.press('Enter');
    assert.deepEqual(starts, [{ peer: 'user:7', attempt: attempts['user:7'] }]);

    await select('user:8');
    await page.waitForSelector('.msg[data-id="30"]');
    await heldStart.shift()();
    await page.waitForNetworkIdle({ idleTime: 100 });
    assert.equal(await page.$eval('#messages', (el) => el.textContent.includes('/start')), false, 'Start response repainted another chat');
    assert.ok(await noCard());

    await Promise.all([
      page.waitForResponse((response) => response.url().includes('/api/bot/intro?peer=user%3A9')),
      select('user:9'),
    ]);
    assert.ok(await noCard(), 'offline generic history showed Start');
    await select('user:11');
    await page.waitForSelector('.msg[data-id="30"]');
    assert.ok(await noCard(), 'old bot history was replaced with Start');

    await select('user:10');
    await page.waitForSelector('#bot-start', { visible: true });
    await page.click('#bot-start');
    await page.waitForSelector('.msg[data-id="500"]');
    assert.ok(await noCard());
    assert.equal(await page.$eval('#composer', (el) => getComputedStyle(el.closest('.composer')).display === 'none'), false);
    assert.deepEqual(starts, [{ peer: 'user:7', attempt: attempts['user:7'] }, { peer: 'user:10', attempt: attempts['user:10'] }]);
    assert.deepEqual(errors, []);
    console.log('Bot intro waits for live eligibility, sends only on click, escapes descriptions, and ignores stale views.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
