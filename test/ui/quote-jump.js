const puppeteer = require('puppeteer-core');

// A reply quote is a way back to the message it quotes. The hard case is the
// one that is not loaded: the jump has to fetch history, land on that exact
// message and show it, not scroll to the bottom or land on something nearby
// that looks plausible. And when the message is gone, it has to say so: a jump
// that silently does nothing is the version of this that ships.
const TARGET = process.argv[2] || 'http://127.0.0.1:8920/#peer=user:1';
const results = [];
function check(name, ok, detail) { results.push({ name, ok, detail: detail || '' }); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-prefers-reduced-motion'],
    defaultViewport: { width: 1200, height: 800 },
  });
  const page = await browser.newPage();
  const fetches = [];
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (url.pathname === '/api/messages') fetches.push(url.search);
  });
  await page.goto(TARGET, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg');
  await sleep(400);

  const rowOf = (id) => page.evaluate((msgID) => {
    const row = document.querySelector(`#messages .msg[data-id="${msgID}"]`);
    if (!row) return null;
    const box = document.querySelector('#messages');
    const r = row.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    return {
      present: true,
      jump: row.classList.contains('linked'),
      centerOffset: Math.round((r.top + r.height / 2) - (b.top + b.clientHeight / 2)),
      boxHeight: Math.round(b.height),
    };
  }, id);

  const pressQuote = async (msgID) => {
    const handle = await page.evaluateHandle((id) => {
      const row = document.querySelector(`#messages .msg[data-id="${id}"]`);
      return row ? row.querySelector('.quote[data-quote]') : null;
    }, msgID);
    const element = handle.asElement();
    if (!element) throw new Error('no quote on message ' + msgID);
    await element.click();
    await sleep(900);
  };

  // --- an original that does not exist says so instead of doing nothing.
  // This runs first, on a page nobody has scrolled: the reader sits where the
  // chat opens, and a failed jump must leave them there.
  const rowsBefore = await page.evaluate(() => document.querySelectorAll('#messages .msg').length);
  const scrollBefore = await page.evaluate(() => document.querySelector('#messages').scrollTop);
  await pressQuote(422);
  const missing = await page.evaluate(() => ({
    toasts: [...document.querySelectorAll('.toast')].map((t) => t.textContent.trim()),
    scrollTop: document.querySelector('#messages').scrollTop,
    dialog: document.querySelector('#alert-modal').open,
    rows: document.querySelectorAll('#messages .msg').length,
  }));
  check('a missing original is reported, not swallowed',
    missing.toasts.some((t) => /not in this chat any more/.test(t)), JSON.stringify(missing.toasts));
  check('and the reader is not thrown somewhere else',
    Math.abs(missing.scrollTop - scrollBefore) < 40, `${scrollBefore} -> ${missing.scrollTop}`);
  check('it is a toast, not a dialog', missing.dialog === false);
  check('and a failed jump adds no rows', missing.rows === rowsBefore, `${rowsBefore} -> ${missing.rows}`);

  // --- and it does not strand the chat: a jump that would have worked still
  // works, which is what a failed jump used to break
  // --- the original is two pages back and has never been loaded
  const before = await page.evaluate(() => Boolean(document.querySelector('#messages .msg[data-id="305"]')));
  check('the original is not loaded to begin with', before === false);

  const quoteText = await page.evaluate(() => {
    const row = document.querySelector('#messages .msg[data-id="421"]');
    const quote = row && row.querySelector('.quote[data-quote]');
    return quote ? quote.textContent.replace(/\s+/g, ' ').trim() : '';
  });
  check('an unloaded original still offers a way to it', /Press to load/.test(quoteText), quoteText);

  fetches.length = 0;
  await pressQuote(421);
  const requested = fetches.filter((s) => /before=\d+/.test(s));
  check('the jump asks the core for older pages', requested.length > 0, JSON.stringify(fetches));

  const landed = await rowOf(305);
  check('it lands on the exact message that was quoted', Boolean(landed), JSON.stringify(landed));
  check('that message is on screen, near the middle', Boolean(landed) && Math.abs(landed.centerOffset) < landed.boxHeight / 2,
    JSON.stringify(landed));
  check('it is marked so the eye finds it', Boolean(landed) && landed.jump === true, JSON.stringify(landed));

  // --- the same jump again needs no fetching: it is in memory now
  fetches.length = 0;
  await pressQuote(421);
  check('a second jump to the same message fetches nothing', fetches.filter((s) => /before=\d+/.test(s)).length === 0,
    JSON.stringify(fetches));
  const again = await rowOf(305);
  check('and it still lands on it', Boolean(again) && Math.abs(again.centerOffset) < again.boxHeight / 2, JSON.stringify(again));

  // --- the failed jump left the ability to load history alone
  fetches.length = 0;
  const rowsNow = await page.evaluate(() => document.querySelectorAll('#messages .msg').length);
  await page.evaluate(() => { document.querySelector('#messages').scrollTop = 0; });
  await sleep(1200);
  const afterScroll = await page.evaluate(() => ({
    rows: document.querySelectorAll('#messages .msg').length,
    hasOlder: Boolean(document.querySelector('#messages .msg[data-id="300"]')),
  }));
  check('scrolling to the top still loads older history after a failed jump',
    fetches.some((s) => /before=\d+/.test(s)) || afterScroll.rows > rowsNow,
    JSON.stringify({ fetches, rowsNow, rows: afterScroll.rows }));

  await browser.close();
  let failed = 0;
  for (const r of results) { console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.ok ? '' : '  -> ' + r.detail)); if (!r.ok) failed++; }
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
