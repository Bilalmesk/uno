const puppeteer = require('puppeteer-core');
(async () => {
  const [lang, theme, out] = process.argv.slice(2);
  const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
  const p = await b.newPage();
  await p.setViewport({ width: 1000, height: 760, deviceScaleFactor: 2 });
  await p.evaluateOnNewDocument((l) => {
    Object.defineProperty(Navigator.prototype, 'language', { configurable: true, get: () => l === 'ar' ? 'ar' : 'en-US' });
    Object.defineProperty(Navigator.prototype, 'languages', { configurable: true, get: () => [l === 'ar' ? 'ar' : 'en-US'] });
  }, lang);
  await p.goto('http://127.0.0.1:8911/#peer=user:1', { waitUntil: 'networkidle2' });
  await p.evaluate((th) => { document.documentElement.dataset.theme = th === 'light' ? 'telegram-light' : 'telegram-dark'; }, theme);
  await p.waitForSelector('#messages .msg', { visible: true });
  await new Promise(r => setTimeout(r, 900));
  await p.evaluate(() => {
    const box = document.querySelector('#messages');
    const sup = document.querySelector('.superseded');
    if (sup) sup.scrollIntoView({ block: 'center' });
    box.dispatchEvent(new Event('scroll'));
  });
  await new Promise(r => setTimeout(r, 500));
  const box = await p.evaluate(() => {
    const sup = document.querySelector('.superseded');
    if (!sup) return null;
    const r = sup.closest('.msg').getBoundingClientRect();
    return { x: Math.max(0, r.left - 20), y: Math.max(0, r.top - 20), width: Math.min(1000 - Math.max(0, r.left - 20), r.width + 40), height: r.height + 40,
      text: sup.textContent.trim(), color: getComputedStyle(sup).color, deco: getComputedStyle(sup).textDecorationLine, bubbleBg: getComputedStyle(sup.closest('.bubble')).backgroundColor };
  });
  if (box) await p.screenshot({ path: out, clip: { x: box.x, y: box.y, width: box.width, height: box.height } });
  else await p.screenshot({ path: out });
  await b.close();
  console.log(JSON.stringify(box));
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
