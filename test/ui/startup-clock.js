// Startup never waits on the clock request.
//
// The bootstrap used to await /api/local-clock with a 1,500 ms bound before it
// chose a language, ran the bindings or asked for the first state. A slow,
// refused or absent clock therefore delayed the first paint by up to that bound,
// and nothing measured it. The clock only decides how a time is drawn, and the
// app already falls back to the system clock when the request fails.
//
// So this harness holds the clock reply open for longer than the old bound and
// asserts the app came up anyway: messages drawn, bindings live, first state
// loaded, all while the clock request is still pending. Then it answers the
// clock and asserts the page takes the rules and redraws without error.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const url = process.argv[2] || 'http://127.0.0.1:8908/#peer=user:1';

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    args: ['--no-sandbox'], headless: true,
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  try {
    await page.setViewport({ width: 1120, height: 760 });
    await page.evaluateOnNewDocument(() => {
      const fetchOriginal = window.fetch.bind(window);
      window.clockAsked = 0;
      window.clockPending = false;
      window.releaseClock = null;
      window.fetch = (input, options) => {
        const u = new URL(typeof input === 'string' ? input : input.url, location.origin);
        if (u.pathname === '/api/local-clock') {
          window.clockAsked += 1;
          window.clockPending = true;
          // Held open: this resolves only when the harness says so.
          return new Promise((resolve) => {
            window.releaseClock = (rules) => {
              window.clockPending = false;
              resolve(Response.json(rules));
            };
          });
        }
        return fetchOriginal(input, options);
      };
    });
    const started = Date.now();
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    // The clock has been asked for and is deliberately unanswered.
    await page.waitForFunction(() => window.clockAsked > 0, { timeout: 15000 });
    assert.equal(await page.evaluate(() => window.clockPending), true,
      'the clock request is pending, so anything that follows was not waiting on it');

    // The first state load and the first paint happen anyway.
    await page.waitForSelector('.msg', { timeout: 15000 });
    const drawn = Date.now() - started;
    assert.ok(await page.evaluate(() => window.clockPending),
      'the messages were drawn while the clock was still unanswered');

    // The bindings ran: a bound control answers a click.
    await page.click('#btn-vault');
    await page.waitForSelector('#vault-channels-open', { visible: true });
    assert.ok(await page.evaluate(() => window.clockPending),
      'the bindings were live while the clock was still unanswered');

    // Answering it is taken up, and redrawing does not throw.
    const rules = [[0, 0]];
    await page.evaluate((rules) => window.releaseClock(rules), rules);
    await page.waitForFunction(() => window.clockPending === false);
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(errors, [], 'no browser script errors');
    console.log(`startup clock: ok (messages drawn ${drawn} ms after navigation, clock still pending)`);
  } finally {
    await page.close();
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
