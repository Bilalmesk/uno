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
  const open = async (onLine) => {
    const page = await browser.newPage();
    await page.evaluateOnNewDocument((online) => {
      Object.defineProperty(Navigator.prototype, 'onLine', { configurable: true, get: () => online });
    }, onLine);
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.pathname !== '/api/messages') return req.continue();
      // Served from the cache with Telegram not reached: the exact shape the
      // core sends when the live call fails and there is nothing cached.
      return req.respond({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ messages: [], refresh_failed: true, peers: {}, next_before: null }) });
    });
    await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
    await page.waitForSelector('.hit-empty-failed', { timeout: 8000 });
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
    console.log('PASS offline state: no connection says not connected, and a timeout still says Telegram did not answer.');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error('FAIL offline state:', err && err.message ? err.message : err);
  process.exit(1);
});
