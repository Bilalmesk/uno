const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Telegram measures an entity in UTF-16 code units, the core passes those
// numbers through untouched, and the page slices a JavaScript string, which is
// UTF-16 too. That is only true if nothing in between converts them, so this
// renders the cases where a byte count or a code-point count would land on the
// wrong letters: an emoji before a span, an emoji inside a span, an Arabic word
// with combining marks inside a link, and a custom emoji beside both.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1040, height: 900 });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto((process.argv[2] || 'http://127.0.0.1:8922/'), { waitUntil: 'networkidle2' });
    await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { visible: true });
    await page.click('#chatlist .row[data-peer="user:1"]');
    await page.waitForSelector('#messages .msg[data-id="490"]', { visible: true });
    await new Promise(r => setTimeout(r, 400));

    const spans = await page.evaluate(() => {
      const body = (id) => document.querySelector(`#messages .msg[data-id="${id}"] .body`);
      const text = (id) => body(id)?.textContent ?? '';
      const bold = (id) => [...(body(id)?.querySelectorAll('b') || [])].map(el => el.textContent);
      const links = (id) => [...(body(id)?.querySelectorAll('a') || [])].map(el => el.textContent);
      return {
        490: { text: text(490), bold: bold(490) },
        491: { text: text(491), bold: bold(491) },
        492: { text: text(492), links: links(492) },
        493: { text: text(493), bold: bold(493) },
      };
    });

    // The emoji stays outside the bold span: a code-point count would start the
    // span one unit early and swallow the space.
    assert.deepEqual(spans[490].bold, ['bold word here'], 'an emoji before a span must not move it');
    assert.equal(spans[490].text, '\u{1F600} bold word here');

    // The emoji is inside the span: a code-point count would cut it in half.
    assert.deepEqual(spans[491].bold, ['\u{1F600} end'], 'an emoji inside a span must stay inside it');
    assert.equal(spans[491].text, 'start \u{1F600} end');

    // Combining marks are one UTF-16 unit each, so a byte count would overrun
    // the word and take the space after it.
    assert.deepEqual(spans[492].links, ['مَرْحَبًا'], 'an Arabic word with combining marks must land exactly');
    assert.equal(spans[492].text, 'انظر مَرْحَبًا هنا');

    // Two custom emoji, two units each, then a bold word.
    assert.deepEqual(spans[493].bold, ['done'], 'a custom emoji must not shift the span after it');
    assert.equal(spans[493].text.replace(/\u{1F600}/gu, ''), ' done');

    assert.deepEqual(errors, [], 'no page errors');
    console.log('Entity offsets: spans land exactly across an emoji, a combining mark and a custom emoji.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
