const puppeteer = require('puppeteer-core');
const fs = require('node:fs');
(async () => {
  fs.mkdirSync('/tmp/shots', { recursive: true });
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
  const out = {};
  for (const [width, lang] of [[1280, 'en'], [1280, 'ar'], [420, 'ar']]) {
    const page = await browser.newPage();
    await page.setViewport({ width, height: 900 });
    await page.evaluateOnNewDocument(l => localStorage.setItem('uno-lang', l), lang);
    await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg[data-id="414"]');
    await new Promise(r => setTimeout(r, 700));
    const m = await page.evaluate(() => {
      const measure = (id) => {
        const msg = document.querySelector(`.msg[data-id="${id}"]`);
        const card = msg.querySelector('.file');
        const name = msg.querySelector('.file-name');
        const sub = msg.querySelector('.file-sub');
        const nameRects = [...name.getClientRects()];
        const nameRange = document.createRange(); nameRange.selectNodeContents(name);
        const nr = [...nameRange.getClientRects()];
        const facts = sub ? [...sub.querySelectorAll('bdi > bdi')].map(b => {
          const r = document.createRange(); r.selectNodeContents(b);
          const rect = r.getBoundingClientRect();
          return { text: b.textContent, left: Math.round(rect.left), right: Math.round(rect.right), dir: b.dir };
        }) : [];
        const group = sub ? sub.querySelector('bdi') : null;
        const subBox = sub ? sub.getBoundingClientRect() : null;
        const cardBox = card.getBoundingClientRect();
        const cs = getComputedStyle(sub || name);
        return {
          cardDir: getComputedStyle(card).direction,
          lineDir: sub ? getComputedStyle(sub).direction : null,
          groupDir: group ? getComputedStyle(group).direction : null,
          groupInline: group ? getComputedStyle(group).display : null,
          nameText: name.textContent,
          nameDir: name.dir,
          nameBox: { left: Math.round(nr[0] ? Math.min(...nr.map(r => r.left)) : 0), right: Math.round(nr[0] ? Math.max(...nr.map(r => r.right)) : 0), top: Math.round(nr[0] ? nr[0].top : 0), bottom: Math.round(nr[0] ? nr[nr.length-1].bottom : 0) },
          nameLines: nr.length,
          subText: sub ? sub.textContent : null,
          subBox: subBox ? { left: Math.round(subBox.left), right: Math.round(subBox.right), top: Math.round(subBox.top), bottom: Math.round(subBox.bottom) } : null,
          facts,
          clipped: sub ? sub.scrollWidth > sub.clientWidth + 1 : null,
          cardBox: { left: Math.round(cardBox.left), right: Math.round(cardBox.right) },
          overflowCard: sub ? Math.round(subBox.right - cardBox.right) : null,
          family: cs.fontFamily,
        };
      };
      return { ar: measure(414), en: measure(417) };
    });
    out[`${lang}-${width}`] = m;
    const el = await page.$('.msg[data-id="414"]');
    await el.screenshot({ path: `/tmp/shots/doc-ar-${lang}-${width}.png` });
    const el2 = await page.$('.msg[data-id="417"]');
    await el2.screenshot({ path: `/tmp/shots/doc-en-${lang}-${width}.png` });
    await page.close();
  }
  console.log(JSON.stringify(out, null, 1));
  await browser.close();
})();
