// The one-time move of the old default palette, which every other theme
// harness opts out of by setting the marker itself. Without this file the
// migration has no test: if the condition inverted, or the marker were written
// on the wrong branch, nothing would go red and the only symptom would be one
// person's app changing colour once.
//
//   node test/ui/theme-migration.js http://127.0.0.1:8909/#peer=user:1
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const MARKER = 'uno-theme-followed-default';
const CASES = [
  // A fresh install starts on the redesign's palette and is written down.
  { name: 'fresh install', stored: null, marker: null, theme: 'uno-mint', kept: 'uno-mint', marked: null },
  // The old default, never chosen: it follows once and says so.
  { name: 'old default, never chosen', stored: 'telegram-dark', marker: null, theme: 'uno-mint', kept: 'uno-mint', marked: '1' },
  // Any other stored palette is a choice, and a choice is not overwritten.
  { name: 'another palette, never marked', stored: 'graphite', marker: null, theme: 'graphite', kept: 'graphite', marked: null },
  { name: 'another palette, marked', stored: 'parchment', marker: '1', theme: 'parchment', kept: 'parchment', marked: '1' },
  // Going back to the old default sticks: the marker stops the move repeating.
  { name: 'went back to the old default', stored: 'telegram-dark', marker: '1', theme: 'telegram-dark', kept: 'telegram-dark', marked: '1' },
];

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    for (const item of CASES) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.evaluateOnNewDocument((stored, marker, key) => {
        localStorage.removeItem('uno-theme');
        localStorage.removeItem(key);
        if (stored) localStorage.setItem('uno-theme', stored);
        if (marker) localStorage.setItem(key, marker);
      }, item.stored, item.marker, MARKER);
      await page.goto(process.argv[2] || 'http://127.0.0.1:8909/#peer=user:1', { waitUntil: 'networkidle2' });
      await page.waitForSelector('#composer', { visible: true });
      const seen = await page.evaluate((key) => ({
        theme: document.documentElement.dataset.theme,
        kept: localStorage.getItem('uno-theme'),
        marked: localStorage.getItem(key),
        select: document.querySelector('#theme')?.value,
      }), MARKER);
      assert.deepEqual(errors, [], `${item.name}: no page errors`);
      assert.equal(seen.theme, item.theme, `${item.name}: the applied palette`);
      assert.equal(seen.kept, item.kept, `${item.name}: the stored palette`);
      assert.equal(seen.marked, item.marked, `${item.name}: the marker`);
      assert.equal(seen.select, item.kept, `${item.name}: Settings shows the palette in use`);
      console.log(`ok   ${item.name}: applied ${seen.theme}, stored ${seen.kept}, marker ${seen.marked}`);
      await context.close();
    }
    console.log('Theme migration: a fresh install starts on Uno Mint, the old default follows once, a chosen palette is never overwritten, and going back sticks.');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
