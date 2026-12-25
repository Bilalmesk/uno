// Client identity: the Advanced switch that changes what Telegram is told about
// the app. The readout under it is the repaint, and the stub core remembers the
// choice, so this proves the switch is stored rather than only ticked.
//
//   node test/ui/client-identity.js http://127.0.0.1:8909/#peer=user:1
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: { width: 1280, height: 800 },
  });
  const page = await browser.newPage();
  const url = process.argv[2];
  try {
    await page.goto(url, { waitUntil: 'networkidle2' });
    const openAdvanced = async () => {
      await page.click('#btn-settings');
      await page.waitForSelector('#settings[open]');
      await page.click('#settings-tab-advanced');
      await page.waitForSelector('#settings-panel-advanced:not([hidden])');
      await page.waitForFunction(() => document.querySelector('#client-spoof-state')?.textContent.trim() !== '…');
    };
    const read = () => page.evaluate(() => ({
      checked: !!document.querySelector('#client-spoof')?.checked,
      state: (document.querySelector('#client-spoof-state')?.textContent || '').trim(),
    }));

    await openAdvanced();
    // The untouched state: an install nobody has configured reports Uno.
    let v = await read();
    assert.equal(v.checked, false, 'the switch starts off');
    assert.equal(v.state, 'Uno', 'an untouched install reports Uno');

    // The visible effect: the readout follows the switch at once, and says the
    // choice is pending rather than claiming the live connection changed.
    await page.click('#client-spoof');
    await page.waitForFunction(() => (document.querySelector('#client-spoof-state')?.textContent || '').includes('after the next connect'));
    v = await read();
    assert.equal(v.checked, true, 'the switch stays on after the save');
    assert.equal(v.state, 'Android client, after the next connect', 'a chosen but not yet connected client reads as pending');

    // A connect that applies it turns the same row into the plain value, with no
    // second switch to press.
    await page.evaluate(async () => {
      await fetch('/api/debug/identity-in-use', { method: 'POST', body: JSON.stringify({ as_android: true }) });
    });
    await page.click('#settings-close');
    await page.waitForFunction(() => !document.querySelector('#settings').open);
    await openAdvanced();
    v = await read();
    assert.equal(v.state, 'Android client', 'once the connection reports it, the row stops saying pending');

    // Stored, not only drawn: closing and reopening Settings reads it back from
    // the core.
    await page.click('#settings-close');
    await page.waitForFunction(() => !document.querySelector('#settings').open);
    await openAdvanced();
    v = await read();
    assert.equal(v.checked, true, 'the choice came back from the core');

    // And back off, which is pending again in the other direction.
    await page.click('#client-spoof');
    await page.waitForFunction(() => (document.querySelector('#client-spoof-state')?.textContent || '').includes('after the next connect'));
    v = await read();
    assert.equal(v.state, 'Uno, after the next connect', 'turning it off is pending too');
    console.log('ok client-identity');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
