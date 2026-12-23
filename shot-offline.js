const puppeteer = require('puppeteer-core');
(async () => {
  const [url, lang, theme, out] = process.argv.slice(2);
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1000, height: 720, deviceScaleFactor: 2 });
  await page.evaluateOnNewDocument((l, th) => {
    Object.defineProperty(Navigator.prototype, 'onLine', { configurable: true, get: () => false });
    Object.defineProperty(Navigator.prototype, 'language', { configurable: true, get: () => l === 'ar' ? 'ar' : 'en-US' });
    Object.defineProperty(Navigator.prototype, 'languages', { configurable: true, get: () => [l === 'ar' ? 'ar' : 'en-US'] });
  }, lang, theme);
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const u = new URL(req.url());
    if (u.pathname !== '/api/messages') return req.continue();
    return req.respond({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ messages: [], refresh_failed: true, peers: {}, next_before: null }) });
  });
  await page.goto(url, { waitUntil: 'networkidle2' });
  await page.waitForSelector('.hit-empty-failed');
  await page.evaluate((th) => { document.documentElement.dataset.theme = th; }, theme === 'light' ? 'telegram-light' : 'telegram-dark');
  await new Promise(r => setTimeout(r, 700));
  await page.screenshot({ path: out });
  await browser.close();
  console.log(out);
})().catch(e => { console.error(e.message); process.exit(1); });
