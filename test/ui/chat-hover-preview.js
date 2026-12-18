const puppeteer = require('puppeteer-core');

// A hover card on a chat row shows what the list already knows: the title, the
// last message, its time, the unread count and the mute state. It must not ask
// the core for anything - a hover that costs a request is worse than no card -
// and it must disappear when the pointer leaves.
const URL = process.argv[2] || 'http://127.0.0.1:8960/';
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
    defaultViewport: { width: 1200, height: 900 },
  });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.goto(URL, { waitUntil: 'networkidle2' });
    await page.waitForSelector('.row[data-peer]');
    await sleep(400);

    const card = () => page.evaluate(() => {
      const el = document.querySelector('#chat-hover');
      if (!el || el.hidden) return null;
      return {
        title: el.querySelector('.chat-hover-title')?.textContent?.trim() || '',
        preview: el.querySelector('.chat-hover-preview')?.textContent?.trim() || '',
        time: el.querySelector('.chat-hover-time')?.textContent?.trim() || '',
        unread: el.querySelector('.chat-hover-unread')?.textContent?.trim() || '',
        muted: el.querySelector('.chat-hover-muted')?.textContent?.trim() || '',
        box: el.getBoundingClientRect().toJSON(),
      };
    });

    check('no card is drawn before the pointer rests on a row', (await card()) === null);

    // Count every request the page makes from here: hovering must add none.
    const requests = [];
    page.on('request', (req) => requests.push(req.url()));
    const row = await page.$('.row[data-peer]');
    const rowText = await page.evaluate((el) => ({
      title: el.querySelector('.row-name')?.textContent?.trim() || '',
      preview: el.querySelector('.row-preview')?.textContent?.trim() || '',
      time: el.querySelector('.row-time')?.textContent?.trim() || '',
    }), row);
    await row.hover();
    await sleep(500);
    const shown = await card();

    check('resting on a row draws the card', !!shown, JSON.stringify(shown));
    check('the card names the chat', shown && shown.title === rowText.title, JSON.stringify(shown && shown.title));
    // A row showing "typing…" has replaced its last message with that state; the
    // card is about the chat, so it keeps the message the indicator replaced.
    const rowTyping = /typing/i.test(rowText.preview);
    check('the card shows the last message, which typing does not replace',
      shown && shown.preview.length > 0 && (rowTyping || shown.preview === rowText.preview),
      JSON.stringify({ card: shown && shown.preview, row: rowText.preview }));
    check('the card says when that message arrived',
      shown && shown.time.length > 0 && shown.time === rowText.time, JSON.stringify(shown && shown.time));
    check('the card says whether anything is unread',
      shown && /unread/i.test(shown.unread), JSON.stringify(shown && shown.unread));
    check('the card says whether the chat is muted',
      shown && /muted/i.test(shown.muted), JSON.stringify(shown && shown.muted));
    check('the card stays inside the window',
      shown && shown.box.left >= 0 && shown.box.top >= 0 &&
      shown.box.right <= 1200 && shown.box.bottom <= 900, JSON.stringify(shown && shown.box));
    check('hovering a row asks the core for nothing', requests.length === 0, JSON.stringify(requests.slice(0, 3)));

    // Leaving the row takes the card with it.
    await page.mouse.move(5, 5);
    await sleep(300);
    check('leaving the row hides the card', (await card()) === null);

    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
    const failed = results.filter((r) => !r.ok);
    for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ' :: ' + r.detail : ''}`);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    if (failed.length) process.exitCode = 1;
  }
})();
