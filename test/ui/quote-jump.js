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

  const quoteState = await page.evaluate(() => {
    const row = document.querySelector('#messages .msg[data-id="421"]');
    const quote = row && row.querySelector('.quote[data-quote]');
    return quote ? { tag: quote.tagName, pending: quote.dataset.preview || '',
      text: quote.textContent.replace(/\s+/g, ' ').trim() } : null;
  });
  check('an unloaded original still offers a way to it',
    Boolean(quoteState) && quoteState.tag === 'BUTTON' && quoteState.pending === 'pending', JSON.stringify(quoteState));
  check('and it asks nothing of the reader while it loads',
    Boolean(quoteState) && quoteState.text === 'Reply', JSON.stringify(quoteState));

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

  const holdQuotedHistory = async () => {
    const fixture = await browser.newPage();
    await fixture.goto(TARGET, { waitUntil: 'networkidle2' });
    await fixture.waitForSelector('#messages .msg[data-id="421"] .quote[data-quote="305"]');
    await fixture.evaluate(() => {
      const fetchNormally = window.fetch;
      window.quotePages = [];
      window.releaseQuotePage = (rows) => window.quotePages.shift().resolve(Response.json({
        messages: rows.map(([msgID, service]) => ({
          peer_key: 'user:1',
          sender_key: 'user:1',
          msg_id: msgID,
          ts: 1765858000 + msgID,
          text: service ? '' : 'ordinary reply context',
          media_kind: service ? 'service' : '',
          media_json: service
            ? '{"kind":"service","name":"callended","call_direction":"in","call_reason":"ended"}' : '',
        })),
        peers: {},
      }));
      window.fetch = (url, options) => {
        const u = new URL(url, location.href);
        if (u.pathname === '/api/messages' && u.searchParams.get('peer') === 'user:1' && u.searchParams.has('before')) {
          return new Promise((resolve) => window.quotePages.push({ before: Number(u.searchParams.get('before')), resolve }));
        }
        return fetchNormally(url, options);
      };
    });
    await fixture.click('#messages .msg[data-id="421"] .quote[data-quote="305"]');
    await fixture.waitForFunction(() => window.quotePages.length === 1);
    return fixture;
  };

  // The quoted target itself becomes timed while the real reply click waits on
  // a stale page. Its older, untimed copy must not be opened or staged.
  const timedTarget = await holdQuotedHistory();
  await timedTarget.evaluate(() => {
    handleEvent('delete', { peer_key: 'user:1', ids: [305], service_only: true });
    window.releaseQuotePage([[304, false], [305, true]]);
  });
  await timedTarget.waitForFunction(() => document.querySelector('#messages .msg[data-id="305"].linked') ||
    [...document.querySelectorAll('.toast')].some(t => t.textContent.includes('not in this chat any more')));
  const unavailable = await timedTarget.evaluate(() => ({
    cached: state.messages.some(m => m.msg_id === 305 || m.msg_id === 304),
    landed: !!document.querySelector('#messages .msg[data-id="305"].linked'),
  }));
  check('a held reply to a newly timed service cannot land or save the page', !unavailable.cached && !unavailable.landed,
    JSON.stringify(unavailable));
  await timedTarget.close();

  // A normal quoted target remains reachable even when a neighboring service
  // was staged on a prior page, or a whole page contained hidden rows only.
  const adjacent = await holdQuotedHistory();
  await adjacent.evaluate(() => window.releaseQuotePage([[345, true]]));
  await adjacent.waitForFunction(() => window.quotePages[0]?.before === 345);
  await adjacent.evaluate(() => {
    handleEvent('delete', { peer_key: 'user:1', ids: [345, 335, 304], service_only: true });
    window.releaseQuotePage([[335, true]]);
  });
  await adjacent.waitForFunction(() => window.quotePages[0]?.before === 335);
  await adjacent.evaluate(() => window.releaseQuotePage([[304, true], [305, false], [306, false]]));
  await adjacent.waitForSelector('#messages .msg[data-id="305"].linked');
  const retained = await adjacent.evaluate(() => ({
    removed: !state.messages.some(m => [304, 335, 345].includes(m.msg_id)),
    ordinary: state.messages.some(m => m.msg_id === 306),
  }));
  check('a scoped timer removes adjacent services, including a staged one, without blocking the ordinary target',
    retained.removed && retained.ordinary, JSON.stringify(retained));
  await adjacent.close();

  await browser.close();
  let failed = 0;
  for (const r of results) { console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.ok ? '' : '  -> ' + r.detail)); if (!r.ok) failed++; }
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
