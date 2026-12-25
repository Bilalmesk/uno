// Message effects: the composer chip is the only sign that a send will carry an
// effect, so this checks that it appears when one is chosen, that the effect
// reaches the request body, and that it is spent with the message it was chosen
// for rather than riding along on the next send.
//
//   node test/ui/message-effect.js http://127.0.0.1:8909/#peer=user:1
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
    await page.waitForSelector('#composer');
    const chip = () => page.evaluate(() => {
      const el = document.querySelector('#effect-chip');
      return {
        hidden: !el || el.hidden,
        emoji: (document.querySelector('#effect-chip-emoji')?.textContent || '').trim(),
        buttonOn: !!document.querySelector('#btn-effect')?.dataset.on,
      };
    });

    // The untouched state: no chip, nothing chosen.
    let v = await chip();
    assert.equal(v.hidden, true, 'no chip until an effect is chosen');
    assert.equal(v.buttonOn, false, 'the effect button starts unmarked');

    // Choosing one shows the chip with that effect's own mark.
    await page.click('#btn-effect');
    await page.waitForSelector('#effect-pop:not([hidden])');
    await page.waitForSelector('#effect-body button[data-effect]');
    const first = await page.$eval('#effect-body button[data-effect]', (b) => ({ id: b.dataset.effect, text: b.textContent.trim() }));
    await page.click('#effect-body button[data-effect]');
    await page.waitForFunction(() => !document.querySelector('#effect-pop').hidden === false);
    v = await chip();
    assert.equal(v.hidden, false, 'the chip shows once an effect is chosen');
    assert.equal(v.emoji, first.text, 'the chip carries the effect that was chosen');
    assert.equal(v.buttonOn, true, 'the effect button is marked while one is chosen');

    // It reaches the wire.
    await page.type('#composer', 'hello with an effect');
    await page.keyboard.press('Enter');
    await page.waitForFunction(async () => {
      const r = await fetch('/api/debug/last-send');
      const body = await r.json();
      return !!body && typeof body.effect === 'number';
    }, { timeout: 8000 });
    const sent = await page.evaluate(async () => (await (await fetch('/api/debug/last-send')).json()));
    assert.equal(String(sent.effect), first.id, 'the send carried the chosen effect id');

    // And it is spent with that message.
    await page.waitForFunction(() => document.querySelector('#effect-chip')?.hidden === true);
    v = await chip();
    assert.equal(v.hidden, true, 'the chip is gone after the send');
    assert.equal(v.buttonOn, false, 'the effect button is unmarked after the send');
    console.log('ok message-effect');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
