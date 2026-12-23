// The per-folder count is not drawn. AyuGram's folder-counter removal takes the
// number out of the tab; the count stays in the chip's accessible name, and the
// space the number held stays too, so a tab never shifts when the count changes.
//
// What has to be true now: the sidebar draws the count in a fixed column, so the
// badge is a painted box inside its row and a pointer at its centre lands on it.
// The tab strip kept the number for assistive technology only; the redesign gives
// every row a count, and the decision moved with it.
// on something else, the name still carries the count in both languages, and
// the chip's width does not move between a one-digit and a three-digit count.
//
//   node test/ui/folder-count.js <url>
//
// Takes the stub's folder fixture URL, the way run-all.sh calls it.
const puppeteer = require('puppeteer-core');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const base = process.argv[2];
  if (!base) {
    console.error('usage: node test/ui/folder-count.js http://127.0.0.1:PORT/');
    process.exit(2);
  }
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok, detail: detail || '' });
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--window-size=1200,900'],
    defaultViewport: { width: 1200, height: 900 },
  });
  try {
    for (const lang of ['en', 'ar']) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      if (lang === 'ar') await page.evaluateOnNewDocument(() => localStorage.setItem('uno-lang', 'ar'));
      await page.goto(base, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#folders .chip .folder-badge', { timeout: 20000 });
      await sleep(300);

      const drawn = await page.evaluate(() => {
        return Array.from(document.querySelectorAll('#folders .chip .folder-badge')).map((badge) => {
          const cs = getComputedStyle(badge);
          const r = badge.getBoundingClientRect();
          const hit = r.width && r.height ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
          return {
            visibility: cs.visibility,
            opacity: cs.opacity,
            clip: cs.clipPath || cs.clip,
            box: `${Math.round(r.width)}x${Math.round(r.height)}`,
            text: badge.textContent.trim(),
            hidden: badge.hidden,
            width: Math.round(r.width),
            hit: hit ? hit.className : '',
            isBadge: hit === badge,
          };
        });
      });
      const withCount = drawn.filter((b) => !b.hidden && b.text);
      check(`the fixture draws a folder count (${lang})`, withCount.length > 0,
        JSON.stringify(drawn.map((b) => ({ text: b.text, hidden: b.hidden }))));
      // A real box in the row's count column, not the clipped 1px node the strip
      // kept for screen readers.
      const painted = (b) => {
        const [w, h] = String(b.box).split('x').map(Number);
        return b.visibility !== 'hidden' && b.opacity !== '0' &&
          !/inset\(50%\)/.test(b.clip || '') && w > 1 && h > 1;
      };
      check(`every drawn count is painted in its row (${lang})`, withCount.every(painted),
        JSON.stringify(drawn.map((b) => ({ visibility: b.visibility, clip: b.clip, box: b.box }))));
      check(`a pointer at the count's centre lands on the badge, inside the row (${lang})`,
        drawn.every((b) => b.hidden || !b.text || b.isBadge), JSON.stringify(drawn.map((b) => b.hit)));

      const named = await page.evaluate(() => {
        return Array.from(document.querySelectorAll('#folders .chip')).map((chip) => {
          const badge = chip.querySelector('.folder-badge');
          return {
            label: chip.getAttribute('aria-label') || '',
            count: badge && !badge.hidden ? badge.textContent.trim() : '',
            title: chip.title || '',
          };
        }).filter((c) => c.count);
      });
      check(`the count still reaches the chip's name (${lang})`,
        named.length > 0 && named.every((c) => c.label.includes(c.count)),
        JSON.stringify(named));

      // A three-digit count must not widen the tab, or every tab shifts when a
      // number grows.
      const widths = await page.evaluate(() => {
        const chip = Array.from(document.querySelectorAll('#folders .chip'))
          .find((c) => { const b = c.querySelector('.folder-badge'); return b && !b.hidden; });
        if (!chip) return null;
        const badge = chip.querySelector('.folder-badge');
        const measure = () => Math.round(chip.getBoundingClientRect().width);
        const before = measure();
        const original = badge.textContent;
        badge.textContent = '105';
        const after = measure();
        badge.textContent = original;
        return { before, after };
      });
      check(`a longer count does not move the tab (${lang})`,
        widths && Math.abs(widths.after - widths.before) <= 1, JSON.stringify(widths));
      check(`no page errors (${lang})`, errors.length === 0, errors.join(' | '));
      await context.close();
    }
  } finally {
    await browser.close();
  }
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ` [${r.detail}]` : ''}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
})();
