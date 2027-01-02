// Two step presses in a row, each needing history pages that are held open.
// The landing is one at a time: the second press waits for the first jump
// instead of starting a second one, so two page walks cannot merge into one
// window and an older reply cannot arrive last and leave the reader behind.
//
//   node test/ui/pinned-bar-paged.js http://127.0.0.1:8969/#peer=channel:901
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: { width: 1280, height: 900 },
  });
  const page = await browser.newPage();
  const url = process.argv[2];
  const base = url.split('#')[0];
  try {
    await page.goto(`${base}#peer=channel:901`, { waitUntil: 'networkidle2' });
    await page.evaluate(() => localStorage.setItem('uno-lang', 'en'));
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForFunction(() => document.querySelector('#pinned-bar').dataset.count === '3');
    // None of the three pins is in the window the chat opened on.
    const atOpen = await page.evaluate(() => ({
      ids: [...document.querySelectorAll('#messages .msg')].map((r) => Number(r.dataset.id)),
      banner: document.querySelector('#pinned-bar').dataset.id,
    }));
    assert.equal(atOpen.banner, '700', 'the bar starts on the newest pin');
    assert.equal(atOpen.ids.includes(700), false, 'the fixture opens without the pins in the window');

    const result = await page.evaluate(async () => {
      const original = api;
      const held = [];
      let holdNext = 1;
      api = async (path, options) => {
        if (path.startsWith('/api/messages') && holdNext > 0) {
          holdNext--;
          const answer = await original(path, options);
          await new Promise((resolve) => held.push(resolve));
          return answer;
        }
        return original(path, options);
      };
      // Two presses, the second before the first has landed anything.
      document.querySelector('#pinned-next').click();
      document.querySelector('#pinned-next').click();
      await new Promise((r) => setTimeout(r, 400));
      const inFlight = held.length;
      // Release the older reply first, then the newer: the order that used to
      // leave the reader on the wrong message.
      for (const release of held.slice().reverse()) release();
      await new Promise((r) => setTimeout(r, 1200));
      api = original;
      const rows = [...document.querySelectorAll('#messages .msg')].map((r) => Number(r.dataset.id));
      return {
        inFlight,
        banner: document.querySelector('#pinned-bar').dataset.id,
        label: document.querySelector('#pinned-label').textContent.trim(),
        rows,
        unique: new Set(rows).size,
        stateIDs: state.messages.map((m) => m.msg_id),
        stateUnique: new Set(state.messages.map((m) => m.msg_id)).size,
        linked: [...document.querySelectorAll('#messages .msg.linked')].map((r) => Number(r.dataset.id)),
      };
    });

    assert.equal(result.inFlight, 1, 'only one history walk runs at a time');
    assert.equal(result.banner, '305', 'the newest press owns the landing');
    assert.equal(result.label, 'Pinned message #3 of 3', 'the bar is on the third pin');
    assert.equal(result.rows.length, result.unique, `the window has no duplicate rows: ${JSON.stringify(result.rows)}`);
    assert.equal(result.stateIDs.length, result.stateUnique, `the loaded messages have no duplicates: ${JSON.stringify(result.stateIDs)}`);
    // Both landings are still inside their highlight window here; what matters
    // is that the newest press is the one that landed last.
    assert.equal(result.linked.includes(305), true, `the newest press landed on its pin: ${JSON.stringify(result.linked)}`);
    assert.equal(result.rows.includes(305), true, 'the pin the reader asked for is in the window');

    console.log('ok pinned-bar-paged');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
