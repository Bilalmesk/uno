const puppeteer = require('puppeteer-core');
const { unreadBoundary, fixFixtureDates, atMidnight, sameDay } = require('./unread-boundary');

// Screenshots land beside the run, wherever it is: a CI runner has no
// /downloads, and a harness that cannot save a picture is not a failing app.
const SHOT_DIR = process.env.SHOT_DIR || '/downloads';

// The chat must read oldest at the top whatever order the core answers in. The
// real core answers newest-first, which is what hid this bug: the stub used to
// answer oldest-first and the interface looked right in the harness.
const URL = process.argv[2] || 'http://127.0.0.1:8854/#peer=user:1';
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
    defaultViewport: { width: 1280, height: 900 },
  });
  let allPassed = true;
  try {
    for (const [fixtureTime, expectCalendar] of [[atMidnight, true], [sameDay, false]]) {
      const page = await browser.newPage();
      await page.emulateTimezone('UTC');
      await page.evaluateOnNewDocument(fixFixtureDates, fixtureTime);
      await page.goto(URL, { waitUntil: 'networkidle2' });
      await page.waitForSelector('.msg');
      const ids = await page.$$eval('.msg', rows => rows.map(row => Number(row.dataset.id)));
      const ascending = ids.every((id, i) => i === 0 || id > ids[i - 1]);
      const unread = await page.evaluate(unreadBoundary);
      const pass = ascending && unread.id === 405 && unread.calendar === expectCalendar;
      allPassed = allPassed && pass;
      console.log(`${pass ? 'PASS' : 'FAIL'}  messages read oldest at the top and the unread divider sits on the first unread  [${ids.join(',')} unread-before ${unread.id}, calendar divider: ${unread.calendar}, expected: ${expectCalendar}]`);
      await page.close();
    }
  } finally {
    await browser.close();
  }
  process.exitCode = allPassed ? 0 : 1;
})().catch(err => { console.error(err); process.exitCode = 1; });
