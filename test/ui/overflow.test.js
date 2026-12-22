// The measure itself, proved on a page built to fail it.
//
// Two cases, and both matter: an Arabic string that leaves its box past the start
// edge must be reported, and one that fits must not. A measure that reports
// everything is as useless as one that reports nothing.
//
// What scrollWidth misses is the negative side: it does see a clipped word in a
// nowrap box that grows to the right in left-to-right (291 against 120 in the
// case below), and it does not see a word that leaves past the start edge - the
// right in right-to-left, the left in left-to-right. That is the case this page
// constructs, and the last assertion records that scrollWidth stays blind to it.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const { overflow } = require('./overflow');

const PAGE = `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8">
<style>
  body { margin: 0; font: 16px sans-serif; }
  .box { inline-size: 120px; block-size: 24px; position: relative; white-space: nowrap; }
  /* A word that does not fit and is laid out to the left of its box: the case a
     scrolling container reports and a plain block does not. */
  .outside { position: absolute; inset-inline-start: -140px; }
</style></head><body>
  <div class="box" id="overflows"><span class="outside">محادثة طويلة جدا لا تنتهي</span></div>
  <div class="box" id="fits">قصير</div>
</body></html>`;

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 400, height: 200 });
    await page.setContent(PAGE, { waitUntil: 'load' });

    const overflowing = await overflow(page, '#overflows');
    assert.equal(overflowing.overflow, true,
      'an Arabic string that runs out of its box on the left must be reported as overflow: ' + JSON.stringify(overflowing));
    assert.ok(Math.max(overflowing.left, overflowing.right) > 0,
      'the overflow has to be reported on one side or the other: ' + JSON.stringify(overflowing));

    const fitting = await overflow(page, '#fits');
    assert.equal(fitting.overflow, false,
      'an Arabic string that fits must not be reported as overflow: ' + JSON.stringify(fitting));

    // What the old measure would have said, recorded so the blindness is in the
    // record rather than in someone's memory of this conversation.
    const scrollWidthSays = await page.$eval('#overflows', (el) => ({
      scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
    }));
    assert.equal(scrollWidthSays.scrollWidth <= scrollWidthSays.clientWidth, true,
      'scrollWidth was expected to miss this overflow; if it now sees it, this note needs rewriting: ' + JSON.stringify(scrollWidthSays));

    console.log('overflow: the measure sees what scrollWidth cannot');
    console.log('  overflowing box:', JSON.stringify(overflowing));
    console.log('  fitting box:', JSON.stringify(fitting));
    console.log('  scrollWidth on the overflowing box:', JSON.stringify(scrollWidthSays));
  } finally {
    await browser.close();
  }
})();
