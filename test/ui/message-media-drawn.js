const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A photo with no caption is legitimately text-free, so "the bubble has text"
// cannot see a media message at all. This harness checks the media classes
// separately: each bubble must hold something that renders with a box, either
// an img, video, canvas or audio element, or a label that says what it is.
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
    await page.goto((process.argv[2] || 'http://127.0.0.1:8920/'), { waitUntil: 'networkidle2' });
    await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { visible: true });
    await page.click('#chatlist .row[data-peer="user:1"]');
    await page.waitForSelector('#messages .msg[data-id="470"]', { visible: true });
    // The previews load when they come near the screen, and a chat that just
    // opened needs the reader's first scroll to settle that.
    await page.evaluate(() => {
      const box = document.querySelector('#messages');
      box.scrollTop = 0;
      box.dispatchEvent(new Event('scroll'));
    });
    try {
      await page.waitForFunction(() =>
        document.querySelector('#messages .msg[data-id="470"] .inline-preview')?.dataset.state === 'ready',
        { timeout: 8000 });
    } catch {
      throw new Error('the photo never loaded, so its bubble cannot be checked');
    }
    await new Promise(r => setTimeout(r, 800));

    const rows = await page.evaluate(() => [...document.querySelectorAll('#messages .msg')].map(row => {
      const bubble = row.querySelector('.bubble');
      const boxed = (el) => {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 4 && rect.height > 4;
      };
      const media = ['img', 'video', 'canvas', 'audio'].map(tag => bubble?.querySelector(tag)).find(boxed);
      // Anything with real box and text of its own counts as a labelled card.
      const labelled = [...(bubble?.querySelectorAll('*') || [])].find(el =>
        !el.matches('.meta, .sender') && boxed(el) && (el.textContent || '').trim().length > 0);
      // A wait is a shape rather than a sentence, so a card waiting for its
      // preview draws a box with no words in it and that is still a card.
      const shape = [...(bubble?.querySelectorAll('.waiting-shape') || [])].some(boxed);
      return {
        id: Number(row.dataset.id),
        media: media ? media.tagName.toLowerCase() : '',
        label: labelled ? labelled.textContent.trim().slice(0, 40) : '',
        shape,
        height: row.getBoundingClientRect().height,
      };
    }));
    const byId = new Map(rows.map(row => [row.id, row]));
    const classes = {
      470: 'photo', 471: 'sticker', 472: 'video', 473: 'gif', 474: 'video message',
      475: 'voice', 476: 'audio', 477: 'file', 478: 'location', 479: 'contact',
      480: 'dice', 481: 'a pending preview',
    };
    for (const [id, what] of Object.entries(classes)) {
      const row = byId.get(Number(id));
      assert.ok(row, `${what} is missing from the list entirely`);
      assert.ok(row.height > 8, `${what} drew a row with no height`);
      assert.ok(row.media || row.label || row.shape, `${what} drew a bubble with nothing in it`);
    }
    // The classes that must actually be a rendered picture or player, not a label.
    for (const [id, what] of [[470, 'photo'], [471, 'sticker']]) {
      assert.ok(['img', 'canvas'].includes(byId.get(id).media), `${what} is not a rendered picture: ${JSON.stringify(byId.get(id))}`);
    }
    assert.deepEqual(errors, [], 'no page errors');
    console.log('Media classes: each draws a picture, a player or a labelled card.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
