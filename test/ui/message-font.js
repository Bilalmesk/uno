// Message typography settings: a typeface (System / Monospace) and a text size
// (13-18 px) for message bubbles on this device only. Both are local choices
// remembered per profile; code keeps its monospace face, the composer and the
// chat list are not resized, and the defaults change nothing.
//
//   node test/ui/message-font.js http://127.0.0.1:8909/#peer=user:1
//
// Runs against the ordinary stub fixture like message-width.js and toggles the
// real Settings fields, then reads the computed CSS.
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
    const css = () => page.evaluate(() => {
      const bubble = document.querySelector('#messages .msg .bubble');
      const body = document.querySelector('#messages .msg .body');
      const code = document.querySelector('#messages .msg code.inline');
      const composer = document.querySelector('#composer');
      const row = document.querySelector('.row-name');
      const px = (el) => el ? parseFloat(getComputedStyle(el).fontSize) : null;
      return {
        font: document.documentElement.getAttribute('data-message-font'),
        sizeVar: document.documentElement.style.getPropertyValue('--message-size'),
        bubbleSize: px(bubble),
        bodySize: px(body),
        bubbleFont: bubble ? getComputedStyle(bubble).fontFamily : '',
        codeFont: code ? getComputedStyle(code).fontFamily : null,
        composerSize: px(composer),
        rowSize: px(row),
        label: document.querySelector('#message-size-value')?.textContent || '',
        fontValue: document.querySelector('#message-font')?.value || '',
        sizeValue: document.querySelector('#message-size')?.value || '',
      };
    });
    const setSize = async (value) => {
      await page.click('#btn-settings');
      await page.waitForSelector('#settings[open]');
      // The slider listens to input; setting the value through the element and
      // firing the event drives the same handler a drag does.
      await page.$eval('#message-size', (el, v) => {
        el.value = String(v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }, value);
      await page.click('#settings-close');
      await page.waitForFunction(() => !document.querySelector('#settings').open);
    };
    const setFont = async (value) => {
      await page.click('#btn-settings');
      await page.waitForSelector('#settings[open]');
      await page.select('#message-font', value);
      await page.click('#settings-close');
      await page.waitForFunction(() => !document.querySelector('#settings').open);
    };

    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForSelector('#messages .msg');
    // Put a code entity in the fixture chat so the monospace code face is measurable.
    await page.evaluate(() => {
      const m = state.messages.find((x) => x.text);
      m.text = 'code here: run x';
      m.entities = JSON.stringify([{ t: 'code', o: 11, l: 5 }]);
      renderMessages();
    });
    await page.waitForSelector('#messages .msg code.inline');

    const base = await css();
    assert.equal(base.font, null, 'no face is forced by default');
    assert.equal(base.sizeVar, '', 'no size is forced by default');
    assert.equal(base.bubbleSize, 15, 'default bubble text is 15px');
    // A value compared to itself passes for undefined and NaN, which is what
    // this row did: the composer font was never measured at all.
    assert.ok(Number.isFinite(base.composerSize) && base.composerSize > 0,
      `the composer font must be measured, got ${base.composerSize}`);
    assert.equal(await page.evaluate(() => localStorage.getItem('uno-message-font')), null);
    assert.equal(await page.evaluate(() => localStorage.getItem('uno-message-size')), null);
    const baseComposer = base.composerSize, baseRow = base.rowSize;

    await setSize(18);
    const big = await css();
    assert.equal(big.bubbleSize, 18, 'size 18 grows the bubble text');
    assert.equal(big.bodySize, 18, 'the message body itself grows');
    assert.equal(big.sizeVar, '18px');
    assert.equal(big.label, '18', 'the output label follows the slider');
    assert.equal(big.composerSize, baseComposer, 'the composer is not resized');
    assert.equal(big.rowSize, baseRow, 'the chat list is not resized');
    assert.equal(await page.evaluate(() => localStorage.getItem('uno-message-size')), '18');

    await setSize(13);
    const small = await css();
    assert.equal(small.bubbleSize, 13, 'size 13 shrinks the bubble text');
    assert.equal(await page.evaluate(() => localStorage.getItem('uno-message-size')), '13');

    const codeBefore = base.codeFont;
    await setFont('mono');
    const mono = await css();
    assert.equal(mono.font, 'mono');
    assert.match(mono.bubbleFont, /mono/i, 'the bubble uses a monospace face: ' + mono.bubbleFont);
    assert.notEqual(mono.bubbleFont, base.bubbleFont, 'the bubble face changed from the system face');
    assert.equal(mono.codeFont, codeBefore, 'code keeps the same monospace face it had before');
    assert.equal(await page.evaluate(() => localStorage.getItem('uno-message-font')), 'mono');

    // Reload: both survive.
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('#messages .msg');
    await page.waitForFunction(() => document.querySelector('#message-size-value')?.textContent === '13');
    const reloaded = await css();
    assert.equal(reloaded.font, 'mono', 'the chosen face survives reloading');
    assert.equal(reloaded.bubbleSize, 13, 'the chosen size survives reloading');
    assert.equal(reloaded.sizeValue, '13');
    assert.equal(reloaded.fontValue, 'mono');

    // Back to the defaults: nothing is left forced.
    await setSize(15);
    await setFont('system');
    const back = await css();
    assert.equal(back.bubbleSize, 15);
    assert.equal(back.sizeVar, '', 'the default size removes the override');
    assert.equal(back.font, null, 'the default face removes the override');
    assert.match(back.bubbleFont, /Segoe UI|Inter|system|sans-serif/i);

    await setFont('custom');
    const family = value => page.$eval('#message-family', (el, name) => {
      el.value = name;
      el.dispatchEvent(new Event('input'));
    }, value);
    await family('Arial');
    assert.match((await css()).bubbleFont, /^"?Arial/);
    await family('bad", url(foo)');
    assert.equal((await css()).font, null);
    await family('Segoe UI');
    await page.evaluate(() => document.querySelector('#large-emoji').click());
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('#messages .msg');
    assert.equal((await css()).font, 'custom');
    assert.equal(await page.$eval('#message-family', el => el.value), 'Segoe UI');
    const counts = await page.evaluate(() => {
      const m = state.messages.find(x => x.text);
      m.text = '👩🏽‍💻';
      m.entities = '';
      m.media_kind = '';
      renderMessages();
      const body = document.querySelector('#messages .body[data-emoji-count="1"]');
      const big = parseFloat(getComputedStyle(body).fontSize);
      document.querySelector('#large-emoji').click();
      const normal = parseFloat(getComputedStyle(body).fontSize);
      return [big > normal, ...['👩🏽‍💻', '🇲🇦 \n👍', '1️⃣❤️👌', '🙂🙂🙂🙂', '123', 'hi 🙂'].map(text => plainEmojiCount({ text })),
        plainEmojiCount({ text: '🙂', media_kind: 'photo' }), plainEmojiCount({ text: '🙂', entities: '[{}]' })];
    });
    assert.deepEqual(counts, [true, 1, 2, 3, 0, 0, 0, 0, 0]);

    console.log('Message typography: local face and size for bubbles, code keeps mono, composer/list untouched, survives reload, defaults restore.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
