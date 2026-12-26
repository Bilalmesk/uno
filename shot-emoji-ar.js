const fs = require('fs');
const puppeteer = require('puppeteer-core');
const url = process.argv[2];
(async () => {
  const b64 = fs.readFileSync('/tmp/emoji.woff2').toString('base64');
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1120, height: 820 });
  await page.evaluateOnNewDocument(() => { try { localStorage.setItem("uno-lang","ar"); } catch (e) {} }); await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('#chatlist [data-peer="user:1"]', { timeout: 20000 });
  await page.click('#chatlist [data-peer="user:1"]');
  await page.waitForSelector('#composer', { visible: true });
  await page.addStyleTag({ content: `@font-face{font-family:'EmojiProbe';src:url(data:font/woff2;base64,${b64}) format('woff2');}
    .emoji-pop, .emoji-pop button, .emoji-body { font-family: 'EmojiProbe', sans-serif !important; }` });
  await page.evaluate(() => document.fonts.ready);
  await new Promise((r) => setTimeout(r, 800));
  await page.click('#btn-emoji');
  await new Promise((r) => setTimeout(r, 800));
  await page.screenshot({ path: '/downloads/composer-after-emoji-ar.png' });
  const n = await page.evaluate(() => {
    const pop = document.querySelector('#emoji-pop');
    return { cells: pop ? pop.querySelectorAll('button').length : 0, w: Math.round(pop.getBoundingClientRect().width) };
  });
  console.log(JSON.stringify(n));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
