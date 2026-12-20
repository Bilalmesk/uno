const puppeteer = require('puppeteer-core');
const OUT = '/tmp/ui2';
const plan = [
  { port: 8971, name: 'chat-list', peer: 'user:1', act: null },
  { port: 8971, name: 'conversation', peer: 'user:1', act: 'open' },
  { port: 8972, name: 'composer-format', peer: 'user:1', act: 'open' },
  { port: 8973, name: 'photo-viewer', peer: 'user:1', act: 'photo' },
  { port: 8974, name: 'empty-chat', peer: 'user:6', act: 'open' },
  { port: 8975, name: 'hundred', peer: 'user:1', act: 'open' },
];
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new', args: ['--no-sandbox', '--disable-gpu'],
  });
  for (const [w, h, label] of [[1100, 760, 'wide'], [380, 640, 'narrow']]) {
    for (const lang of ['en', 'ar']) {
      for (const v of plan) {
        const page = await browser.newPage();
        await page.setViewport({ width: w, height: h });
        await page.evaluateOnNewDocument((l) => localStorage.setItem('uno-lang', l), lang);
        try {
          await page.goto('http://127.0.0.1:' + v.port + '/#peer=' + v.peer, { waitUntil: 'networkidle2' });
          await page.waitForFunction(() => state.status?.state === 'ready', { timeout: 9000 });
          if (v.act === 'open') {
            try { await page.click('#chatlist .row[data-peer="' + v.peer + '"]'); } catch (_) {}
            await new Promise(r => setTimeout(r, 800));
          }
          if (v.act === 'photo') {
            await new Promise(r => setTimeout(r, 900));
            const opener = await page.$('.msg img[data-media]');
            if (opener) { try { await opener.click(); } catch (_) {} }
            await new Promise(r => setTimeout(r, 900));
          }
          await new Promise(r => setTimeout(r, 500));
          await page.screenshot({ path: OUT + '/' + v.name + '-' + label + '-' + lang + '.png' });
          console.log('shot', v.name, label, lang);
        } catch (err) { console.log('FAILED', v.name, label, lang, err.message); }
        await page.close();
      }
    }
  }
  await browser.close();
})();
