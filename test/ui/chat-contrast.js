const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

function rgba(css) {
  const n = css.match(/[0-9.]+/g).map(Number);
  return [n[0], n[1], n[2], n[3] ?? 1];
}
function composite(foreground, background, opacity = 1) {
  const alpha = foreground[3] * opacity;
  return foreground.slice(0, 3).map((value, i) => value * alpha + background[i] * (1 - alpha));
}
function luminance(rgb) {
  const linear = rgb.map((v) => {
    const x = v / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
}
function contrast(a, b) {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: { width: 1440, height: 900 },
  });
  try {
    const page = await browser.newPage();
    await page.goto(process.argv[2] || 'http://127.0.0.1:8908/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg.out .tick.read');
    for (const theme of ['telegram-light', 'telegram-dark', 'uno', 'graphite', 'parchment', 'tideline', 'fern', 'uno-mint', 'cinema']) {
      const targets = await page.evaluate((choice) => {
        document.documentElement.dataset.theme = choice;
        return ['.msg:not(.out) .meta', '.msg.out .meta', '.msg.out .tick.read', '.msg.out .tick:not(.read)'].map((selector) => {
          const el = document.querySelector(selector);
          const css = getComputedStyle(el);
          const meta = getComputedStyle(el.closest('.meta'));
          const bubble = getComputedStyle(el.closest('.bubble'));
          const opacity = Number(meta.opacity) * (el.matches('.tick') ? Number(css.opacity) : 1);
          const stops = bubble.backgroundImage.match(/rgba?\([^)]+\)/g);
          return { selector, foreground: css.color, backgrounds: stops || [bubble.backgroundColor], tint: meta.backgroundColor, opacity };
        });
      }, theme);
      for (const target of targets) {
        const ratio = Math.min(...target.backgrounds.map((background) => {
          const bg = composite(rgba(target.tint), rgba(background), target.opacity);
          return contrast(composite(rgba(target.foreground), bg, target.opacity), bg);
        }));
        assert.ok(ratio >= 4.5, `${theme} ${target.selector}: ${ratio.toFixed(2)}:1 is below 4.5:1`);
        console.log(`${theme}: ${target.selector} ${ratio.toFixed(2)}:1`);
      }
    }
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
