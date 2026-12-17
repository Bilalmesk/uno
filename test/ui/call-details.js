const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A phone call arrives as a service message whose only content is its facts:
// which way it went, whether anyone picked up, how long it ran. This harness
// renders one message per shape and asserts the card names the call instead of
// a generic "a call started here", in English and in Arabic.
const PORT = (process.argv[2] || 'http://127.0.0.1:8944/').match(/:(\d+)/)[1];

async function open(browser, lang) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1040, height: 800 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  if (lang) await page.evaluateOnNewDocument((value) => localStorage.setItem('uno-lang', value), lang);
  await page.goto(`http://127.0.0.1:${PORT}/#peer=user:1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { visible: true });
  await page.click('#chatlist .row[data-peer="user:1"]');
  await page.waitForSelector('#messages .msg[data-id="470"]', { visible: true, timeout: 15000 });
  return { page, errors };
}

async function cards(page) {
  return page.evaluate(() => [...document.querySelectorAll('#messages .msg')].filter((row) =>
    row.querySelector('.call-card')).map((row) => ({
    id: Number(row.dataset.id),
    label: (row.querySelector('.service-label')?.textContent || '').trim(),
    missed: Boolean(row.querySelector('.call-card.call-missed')),
    icon: Boolean(row.querySelector('.call-card svg path')),
  })));
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox'],
  });
  try {
    const { page, errors } = await open(browser);
    const byId = new Map((await cards(page)).map((c) => [c.id, c]));
    const expected = {
      470: ['Incoming call', false],
      471: ['Outgoing call · 1:15', false],
      472: ['Missed call', true],
      473: ['Line busy', true],
      474: ['Call disconnected', false],
      475: ['Outgoing video call · 1:30', false],
    };
    for (const [id, [label, missed]] of Object.entries(expected)) {
      const card = byId.get(Number(id));
      assert.ok(card, `the ${label} card is missing entirely`);
      assert.equal(card.label, label, `message ${id} names the call`);
      assert.equal(card.missed, missed, `the ${label} card ${missed ? 'wears' : 'does not wear'} the missed tint`);
      assert.ok(card.icon, `the ${label} card carries an icon`);
    }
    assert.equal(await page.$$eval('#messages .call-card', (els) => els.length), 6,
      'every call message drew a call card, none fell back to the generic service card');
    assert.deepEqual(errors, [], 'no page errors');

    // The same shapes in Arabic: the labels are translated and read RTL.
    const ar = await open(browser, 'ar');
    const arLabels = (await cards(ar.page)).map((c) => c.label);
    assert.ok(arLabels.some((l) => l.includes('مكالمة واردة')), 'the incoming call is named in Arabic');
    assert.ok(arLabels.some((l) => l.includes('مكالمة فائتة')), 'the missed call is named in Arabic');
    assert.ok(arLabels.some((l) => l.includes('مكالمة صادرة')), 'the outgoing call is named in Arabic');
    assert.ok(arLabels.some((l) => l.includes('الخط مشغول')), 'the busy line is named in Arabic');
    assert.ok(arLabels.some((l) => l.includes('مكالمة فيديو')), 'the video call is named in Arabic');
    assert.deepEqual(ar.errors, [], 'no page errors in Arabic');
    console.log('Call cards: every call shape names its direction, outcome and length, in English and Arabic.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
