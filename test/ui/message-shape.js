const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A message's box comes from its content, not from a frame the content has to
// fit into. A photo is as wide as the column and as tall as its own aspect
// needs: the 320px cap that used to be here shrank a portrait to a narrow strip
// (1080x1920 drew at 180x320), which is the "not full" the person reported.
// These cases are the awkward ones on purpose - a tall portrait, a wide
// panorama, a photo whose file is gone, and three forwards carrying pictures.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    defaultViewport: { width: 1100, height: 900 },
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const TARGET = process.argv[2] || 'http://127.0.0.1:8965/#peer=user:1';
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  try {
    await page.goto(TARGET, { waitUntil: 'networkidle2' });
    await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { visible: true });
    await page.click('#chatlist .row[data-peer="user:1"]');
    await page.waitForSelector('#messages .msg', { visible: true });
    // Walk the list so every lazy picture is asked for, then measure.
    const ids = await page.$$eval('#messages .msg:has(.shot:not(.missing))', els => els.map(e => e.dataset.id));
    for (const id of ids) {
      const shot = `.msg[data-id="${id}"] .shot`;
      await page.$eval(shot, el => el.scrollIntoView({ block: 'center' }));
      // The stub generates full-size PNGs on demand. Keep the lazy preview
      // in view until it is drawn, even on slower machines.
      await page.waitForSelector(shot + '[data-state="ready"] img[data-media]', { visible: true });
    }
    const rows = await page.evaluate(() => Array.from(document.querySelectorAll('#messages .msg')).map((m) => {
      const img = m.querySelector('img[data-media]');
      const bubble = m.querySelector('.bubble');
      const box = img ? img.getBoundingClientRect() : null;
      return {
        id: m.dataset.id,
        natural: img ? [img.naturalWidth, img.naturalHeight] : [0, 0],
        drawn: box ? [Math.round(box.width), Math.round(box.height)] : [0, 0],
        bubble: bubble ? Math.round(bubble.getBoundingClientRect().width) : 0,
        overflow: bubble ? Math.round(bubble.scrollWidth - bubble.clientWidth) : 0,
      };
    }));
    const by = (id) => rows.find((r) => r.id === id);

    // The picture itself, not a frame: drawn proportions equal its own.
    for (const id of ['470', '471', '472', '474', '476', '477']) {
      const row = by(id);
      assert.ok(row && row.drawn[0] > 0, `message ${id} drew its picture: ${JSON.stringify(row)}`);
      const natural = row.natural[0] / row.natural[1];
      const drawn = row.drawn[0] / row.drawn[1];
      assert.ok(Math.abs(drawn - natural) / natural < 0.02,
        `message ${id} keeps its own proportions: natural ${row.natural.join('x')}, drawn ${row.drawn.join('x')}`);
      // And it fills the column rather than shrinking to fit a cap.
      assert.ok(row.drawn[0] >= row.bubble - 4,
        `message ${id} is as wide as the column: drawn ${row.drawn[0]}, bubble ${row.bubble}`);
    }
    // A portrait is tall: the cap drew it 320 high whatever the picture was.
    const portrait = by('470');
    assert.ok(portrait.drawn[1] > 500,
      `the tall portrait is drawn at its own height, not clamped: ${portrait.drawn.join('x')}`);
    // Nothing is clipped by the bubble in any of them.
    for (const row of rows) {
      assert.equal(row.overflow, 0, `message ${row.id} does not overflow its bubble: ${row.overflow}px`);
    }
    // A picture whose file is gone is not drawn as the picture it is not.
    assert.deepEqual(by('473').drawn, [0, 0], 'a missing photo draws no picture element');
    assert.deepEqual(errors, [], 'no page errors: ' + errors.join(' | '));
    console.log('PASS message-shape: photos keep their own proportions at column width, portrait height is its own, no bubble clips its content');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
