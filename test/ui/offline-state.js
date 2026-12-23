const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A load that fails with no connection is not Telegram refusing to answer: the
// request never left. The chat says which one it is, because "did not answer"
// invites a retry that cannot work while the link is down. Both directions are
// asserted, so a change that only rewords the failure cannot pass.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new', args: ['--no-sandbox'],
  });
  // `reason` is what the core now says about a page it had to serve from the
  // cache: a rate limit and a slow answer are waits, and a view the reader
  // already left is not a failure at all.
  const open = async (onLine, { reason = '', messages = [], settle = '.hit-empty-failed' } = {}) => {
    const page = await browser.newPage();
    await page.evaluateOnNewDocument((online) => {
      Object.defineProperty(Navigator.prototype, 'onLine', { configurable: true, get: () => online });
    }, onLine);
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.pathname !== '/api/messages') return req.continue();
      // Served from the cache with Telegram not reached: the exact shape the
      // core sends when the live call fails.
      const body = { messages, refresh_failed: true, peers: {}, next_before: null };
      if (reason) body.refresh_reason = reason;
      return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    });
    await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
    if (settle) await page.waitForSelector(settle, { timeout: 8000 });
    else await new Promise((resolve) => setTimeout(resolve, 1200));
    return page;
  };
  try {
    const offline = await open(false);
    // Visible text, not a tooltip: a person on a train does not hover.
    const offlineTitle = await offline.$eval('.hit-empty-failed .hit-empty-detail', (el) => el.textContent);
    assert.equal(offlineTitle, 'You are not connected.',
      `with no connection the chat says so, visibly: ${offlineTitle}`);
    await offline.close();

    const online = await open(true);
    const onlineTitle = await online.$eval('.hit-empty-failed .hit-empty-detail', (el) => el.textContent);
    assert.equal(onlineTitle, 'Telegram did not answer.',
      `with a connection a timeout is still Telegram's: ${onlineTitle}`);
    await online.close();

    // A rate limit and a slow answer name themselves, and neither is red.
    const waiting = await open(true, { reason: 'flood_wait' });
    assert.equal(await waiting.$eval('.hit-empty-failed .hit-empty-detail', (el) => el.textContent),
      'Telegram asked us to wait a moment.', 'a rate limit was reported as Telegram refusing to answer');
    assert.equal(await waiting.$$eval('.toast.bad', (rows) => rows.length), 0, 'a rate limit raised an error toast');
    await waiting.close();

    const slow = await open(true, { reason: 'deadline' });
    assert.equal(await slow.$eval('.hit-empty-failed .hit-empty-detail', (el) => el.textContent),
      'Telegram is slow to answer.', 'a slow answer was reported as a refusal');
    await slow.close();

    // A view the reader already left paints nothing and says nothing.
    const retired = await open(true, { reason: 'retired', settle: '' });
    assert.equal(await retired.$$eval('.hit-empty-failed', (rows) => rows.length), 0,
      'a retired view painted an error over the chat the reader moved to');
    assert.equal(await retired.$$eval('.toast', (rows) => rows.length), 0, 'a retired view raised a toast');
    await retired.close();

    // With something cached, a wait is a quiet notice; a real fault keeps the
    // error notice that offers the retry.
    const cached = [{ msg_id: 5, peer_key: 'user:1', sender_key: 'user:1', ts: 1765858005, text: 'Synthetic cached message' }];
    const cachedWait = await open(true, { reason: 'flood_wait', messages: cached, settle: '.toast' });
    const waitToast = await cachedWait.$eval('.toast', (el) => ({ text: el.textContent, bad: el.classList.contains('bad') }));
    assert.deepEqual(waitToast, { text: 'Telegram asked us to wait. Showing cached messages.', bad: false },
      `a cached page behind a rate limit was announced as an error: ${JSON.stringify(waitToast)}`);
    await cachedWait.close();

    const cachedFault = await open(true, { messages: cached, settle: '.toast' });
    const faultToast = await cachedFault.$eval('.toast', (el) => ({ text: el.textContent, bad: el.classList.contains('bad') }));
    assert.deepEqual(faultToast, { text: 'Showing cached messages. Use Reload history to try again.', bad: true },
      `a real failure lost its error notice: ${JSON.stringify(faultToast)}`);
    await cachedFault.close();

    console.log('PASS offline state: no connection says not connected, a timeout still says Telegram did not answer, and a rate limit or a retired view is never shown as a failure.');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error('FAIL offline state:', err && err.message ? err.message : err);
  process.exit(1);
});
