const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

function luminance(rgb) {
  const [r, g, b] = rgb.match(/[\d.]+/g).map(x => {
    const y = Number(x) / 255;
    return y <= .04045 ? y / 12.92 : ((y + .055) / 1.055) ** 2.4;
  });
  return r * .2126 + g * .7152 + b * .0722;
}
function contrast(a, b) {
  const raw = a.match(/[\d.]+/g).map(Number);
  const backdrop = b.match(/[\d.]+/g).map(Number);
  const alpha = raw[3] ?? 1;
  const blended = `rgb(${raw.slice(0, 3).map((value, i) => value * alpha + backdrop[i] * (1 - alpha)).join(',')})`;
  const values = [luminance(blended), luminance(b)].sort((x, y) => y - x);
  return (values[0] + .05) / (values[1] + .05);
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox'],
  });
  const failures = [];
  try {
    for (const [width, height, lang, theme] of [
      [960, 600, 'en', 'telegram-light'],
      [320, 420, 'ar', 'telegram-light'],
      [360, 460, 'ar', 'telegram-dark'],
      [960, 600, 'en', 'parchment'],
    ]) {
      const page = await browser.newPage();
      await page.setViewport({ width, height });
      await page.evaluateOnNewDocument((lang, theme) => {
        localStorage.setItem('uno-lang', lang);
        localStorage.setItem('uno-theme', theme);
      }, lang, theme);
      await page.goto(process.argv[2] || 'http://127.0.0.1:8907/#peer=user:1', { waitUntil: 'networkidle2' });
      await page.waitForSelector('#composer', { visible: true });
      assert.equal(await page.$eval('html', node => node.dir), lang === 'ar' ? 'rtl' : 'ltr');
      const observations = await page.evaluate(() => {
        const q = id => document.querySelector(id);
        const style = (id, pseudo) => getComputedStyle(q(id), pseudo);
        const footer = style('.composer').backgroundColor;
        const pairs = [
          ['attachment button', style('#btn-attach').color, footer, 3],
          ['emoji button', style('#btn-emoji').color, footer, 3],
          ['settings button', style('#btn-settings').color, style('.rail').backgroundColor, 3],
          ['placeholder', style('#composer', '::placeholder').color, style('#composer').backgroundColor, 4.5],
          ['attachment recipient', style('.attachment-target').color, style('#attachment-review').backgroundColor, 4.5],
        ];
        const size = document.createElement('div');
        size.className = 'file-sub';
        size.textContent = '22 KB';
        const outgoing = q('.msg.out .bubble');
        outgoing.append(size);
        const out = getComputedStyle(outgoing);
        const backgrounds = out.backgroundImage.match(/rgba?\([^)]+\)/g) || [out.backgroundColor];
        for (const bg of backgrounds) pairs.push(['outgoing attachment metadata', getComputedStyle(size).color, bg, 4.5]);
        size.remove();
        const incoming = q('.msg:not(.out) .bubble');
        incoming.append(size);
        pairs.push(['incoming attachment metadata', getComputedStyle(size).color, getComputedStyle(incoming).backgroundColor, 4.5]);
        size.remove();
        for (const bg of style('.send').backgroundImage.match(/rgba?\([^)]+\)/g) || []) {
          pairs.push(['send button', style('.send').color, bg, 3]);
        }
        const inline = {};
        const box = q('.composer').getBoundingClientRect();
        for (const id of ['#composer', '#btn-send', '#btn-emoji', '#btn-attach']) {
          const rect = q(id).getBoundingClientRect();
          inline[id] = rect.left >= box.left && rect.right <= box.right && rect.bottom <= window.innerHeight;
          if (['#btn-emoji', '#btn-attach'].includes(id)) {
            inline[`${id} 44px target`] = rect.width >= 44 && rect.height >= 44;
          }
        }
        return {pairs, inline};
      });
      for (const [label, fg, bg, min] of observations.pairs) {
        const ratio = contrast(fg, bg);
        if (ratio < min) failures.push(`${theme} ${width}px ${label}: ${ratio.toFixed(2)}:1, expected ${min}:1`);
        if (theme === 'telegram-light' && width === 960) console.log(`${label}: ${ratio.toFixed(2)}:1`);
      }
      for (const [label, seen] of Object.entries(observations.inline)) {
        if (!seen) failures.push(`${theme} ${width}px ${label} is outside the composer or viewport`);
      }
      await page.focus('#composer');
      await page.keyboard.down('Shift');
      await page.keyboard.press('Tab');
      await page.keyboard.up('Shift');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-attach');
      const [outline, backdrop] = await page.$eval('#btn-attach', el =>
        [getComputedStyle(el).outlineColor, getComputedStyle(el.closest('.composer')).backgroundColor]);
      assert.ok(contrast(outline, backdrop) >= 3, 'keyboard outline must stand out from the composer');

      await page.click('#btn-emoji');
      const pop = await page.$eval('#emoji-pop', el => {
        const r = el.getBoundingClientRect();
        return {visible: !el.hidden, fits: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && el.scrollWidth <= el.clientWidth};
      });
      if (!pop.visible || !pop.fits) failures.push(`${theme} ${width}px emoji picker is clipped`);
      await page.close();
    }
    assert.deepEqual(failures, []);
    console.log('Composer controls, text contrast, keyboard focus, and popup fit passed in English/Arabic at 320–960px.');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
