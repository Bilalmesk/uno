const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: { width: 1440, height: 900 },
  });
  const page = await browser.newPage();
  const url = process.argv[2];
  try {
    async function addLongMessage() {
      await page.waitForSelector('.msg');
      await page.evaluate(() => {
        // Use the fixture's existing bubble to exercise CSS without relying
        // on the timing of a new live event during language reload.
        const bubble = document.querySelector('.msg .bubble');
        bubble.dataset.widthFixture = 'true';
        bubble.querySelector('.body').textContent = 'مرحبا بكم في Uno. '.repeat(110) + 'x'.repeat(800);
      });
    }
    const geometry = () => page.evaluate(() => {
      const area = document.querySelector('#messages');
      const box = area.getBoundingClientRect();
      const bubble = area.querySelector('.bubble[data-width-fixture]').getBoundingClientRect();
      return { width: bubble.width, contained: bubble.left >= box.left && bubble.right <= box.right,
        dir: document.documentElement.dir, wide: document.documentElement.hasAttribute('data-wide-messages'),
        scrolls: area.scrollWidth > area.clientWidth + 2 };
    });
    async function setWide() {
            // Reading view below 900 hides the sidebar and the gear on it: back first.
      if (await page.evaluate(() => {
        const gear = document.querySelector('#btn-settings');
        return !!gear && gear.getBoundingClientRect().width === 0;
      })) {
        await page.click('#chat-back');
        await page.waitForFunction(() => !document.querySelector('#app').classList.contains('reading'));
      }
      await page.click('#btn-settings');
      await page.click('#wide-messages');
      await page.click('#settings-close');
    }

    await page.goto(url, { waitUntil: 'networkidle2' });
    await addLongMessage();
    const usual = await geometry();
    assert.equal(usual.wide, false, 'the default must not widen anything');
    assert.ok(usual.contained && !usual.scrolls);
    assert.equal(await page.evaluate(() => localStorage.getItem('uno-wide-messages')), null);
    await setWide();
    const wider = await geometry();
    assert.equal(wider.wide, true);
    assert.ok(wider.contained && !wider.scrolls);
    assert.ok(wider.width >= usual.width + 90, [usual.width, wider.width]);
    await page.reload({ waitUntil: 'networkidle2' });
    await addLongMessage();
    assert.equal((await geometry()).wide, true, 'a chosen on must survive reloading');
    await setWide();
    assert.equal((await geometry()).wide, false);
    await setWide();
    await page.evaluate(() => localStorage.setItem('uno-lang', 'ar'));
    await page.reload({ waitUntil: 'networkidle2' });
    await addLongMessage();
    const rtl = await geometry();
    assert.equal(rtl.dir, 'rtl');
    assert.equal(rtl.wide, true);
    assert.ok(rtl.width >= usual.width + 90 && rtl.contained && !rtl.scrolls);

    await page.setViewport({ width: 870, height: 700 });
    const narrow = await geometry();
    assert.ok(narrow.contained && !narrow.scrolls);
    assert.equal(await page.evaluate(() => localStorage.getItem('uno-wide-messages')), '1');
    await setWide();
    assert.equal((await geometry()).wide, false);
    assert.equal(await page.evaluate(() => localStorage.getItem('uno-wide-messages')), '0');
    console.log('Message width: off by default, a chosen on survives reload, persistent in RTL, and contained on narrow screens.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
