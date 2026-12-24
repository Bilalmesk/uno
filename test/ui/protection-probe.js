const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// The build's protection probe has two halves. This is the page's: told by the
// core that this launch is a probe, the page asks about one message, once, and
// through the same call every copy uses. The other half - that the request
// crossed the installed shell's bridge and arrived at the core - is the CI job
// that reads the core's own log, because a browser cannot prove a bridge.
(async () => {
  const target = process.argv[2] || 'http://127.0.0.1:8953/#peer=user:1';
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-prefers-reduced-motion'],
    defaultViewport: { width: 1200, height: 800 },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(target, { waitUntil: 'networkidle2' });
  await page.waitForFunction(() => typeof window.messageProtection === 'function', { timeout: 20000 });
  // The boot hook fires on its own; give it the round trip it needs.
  await page.waitForFunction(async () => {
    const res = await fetch('/__probe/asked');
    return (await res.json()).asked > 0;
  }, { timeout: 20000 }).catch(() => {});
  const asked = await page.evaluate(async () => (await (await fetch('/__probe/asked')).json()).asked);
  const details = await page.evaluate(async () => (await (await fetch('/__probe/asked')).json()).details);
  assert.equal(asked, 1, 'the page asks exactly once for the probe, not on every render');
  assert.equal(details[0].peer, 'channel:1', 'the probe asks about the message it names');
  assert.equal(details[0].msg_id, 1, 'the probe asks about the message it names');
  assert.deepEqual(errors, [], 'the page logged no errors');
  console.log('protection probe: the page asked once, over the same call every copy uses');
  await browser.close();
})().catch((err) => { console.error(err); process.exit(1); });
