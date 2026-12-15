const puppeteer = require('puppeteer-core');
const states = [
  ['loading', { messages: 'slow' }],
  ['empty', { messages: [] }],
  ['failed', { messages: 'fail' }],
  ['bot', { messages: [], bot: { description: 'A bot that sends film picks. Press Start to begin.', attempt: '0123456789abcdef0123456789abcdef' } }],
];
(async () => {
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
  for (const lang of ['en', 'ar']) {
    for (const [name, cfg] of states) {
      const page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 760 });
      await page.setRequestInterception(true);
      page.on('request', async (req) => {
        const u = new URL(req.url());
        if (u.pathname === '/api/messages') {
          if (cfg.messages === 'fail') return req.respond({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'Telegram did not answer' }) });
          if (cfg.messages === 'slow') { await new Promise(r => setTimeout(r, 4000)); return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ messages: [] }) }); }
          return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ messages: cfg.messages }) });
        }
        if (u.pathname.startsWith('/api/bot/intro')) {
          return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ intro: cfg.bot || null }) });
        }
        return req.continue();
      });
      await page.evaluateOnNewDocument((l) => localStorage.setItem('uno-lang', l), lang);
      await page.goto(process.argv[2], { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#messages');
      await new Promise(r => setTimeout(r, name === 'loading' ? 600 : 1600));
      const box = await page.$('#messages');
      await box.screenshot({ path: `/tmp/shots/state-${name}-${lang}.png` });
      console.log(name, lang, JSON.stringify(await page.$eval('#messages', el => el.textContent.replace(/\s+/g, ' ').trim().slice(0, 120))));
      await page.close();
    }
  }
  await browser.close();
})();
