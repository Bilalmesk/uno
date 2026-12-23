const puppeteer = require('puppeteer-core');
(async () => {
  const [url, lang, theme, out] = process.argv.slice(2);
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1000, height: 720, deviceScaleFactor: 2 });
  await page.evaluateOnNewDocument((l) => {
    Object.defineProperty(Navigator.prototype, 'language', { configurable: true, get: () => l === 'ar' ? 'ar' : 'en-US' });
    Object.defineProperty(Navigator.prototype, 'languages', { configurable: true, get: () => [l === 'ar' ? 'ar' : 'en-US'] });
  }, lang);
  await page.goto(url, { waitUntil: 'networkidle2' });
  await page.waitForSelector('#messages .msg', { timeout: 8000 });
  await page.evaluate((th) => { document.documentElement.dataset.theme = th === 'light' ? 'telegram-light' : 'telegram-dark'; }, theme);
  if (process.argv[6] !== 'stay') {
  await page.evaluate(() => { const b = document.querySelector('#messages'); b.scrollTop = 0; }); }
  if (process.argv[6] === 'clamp') await page.evaluate(() => { document.querySelector('#messages').classList.add('keep-divider-label'); });
  if (process.argv[6] === 'clamp') { const b = await page.$('.divider.unread + .msg .bubble'); if (b) await b.hover(); }
  await page.evaluate(() => { document.activeElement && document.activeElement.blur(); });
  await page.mouse.move(5, 5);
  await new Promise(r => setTimeout(r, 700));
  const info = await page.evaluate(() => {
    const jump = document.querySelector('#jump');
    const label = document.querySelector('.divider span');
    const r = label ? label.getBoundingClientRect() : null;
    return { jumpHidden: jump.hidden, jumpText: jump.textContent.replace(/\s+/g, ' ').trim(),
      labelText: label ? label.textContent : null, labelHeight: r ? Math.round(r.height) : null,
      jumpTop: jump ? Math.round(jump.getBoundingClientRect().top) : null,
      composerTop: Math.round(document.querySelector('.composer').getBoundingClientRect().top) };
  });
  await page.screenshot({ path: out });
  await browser.close();
  console.log(JSON.stringify(info));
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
