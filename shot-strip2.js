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
  await p.goto('http://127.0.0.1:8945/#peer=user:2', { waitUntil: 'networkidle2' });
  await p.evaluate((th) => { document.documentElement.dataset.theme = th === 'light' ? 'telegram-light' : 'telegram-dark'; }, theme);
  await p.waitForSelector('#chatlist .row[data-peer="user:2"]', { visible: true });
  await p.click('#chatlist .row[data-peer="user:2"]');
  await p.waitForSelector('#messages .msg', { visible: true });
  await new Promise(r => setTimeout(r, 900));
  await p.evaluate(() => { const box = document.querySelector('#messages'); box.scrollTop = box.scrollHeight; box.dispatchEvent(new Event('scroll')); });
  await new Promise(r => setTimeout(r, 800));
  const facts = await p.evaluate(() => {
    const jump = document.querySelector('#jump');
    const row = document.querySelector('.jump-row');
    const cs = getComputedStyle(row);
    return { jumpHidden: jump.hidden, rowPosition: cs.position, rowBg: cs.backgroundColor,
      jumpBg: getComputedStyle(jump).backgroundColor,
      composerBg: getComputedStyle(document.querySelector('.composer')).backgroundColor,
      jumpRect: jump.getBoundingClientRect().toJSON(), composerTop: document.querySelector('.composer').getBoundingClientRect().top };
  });
  await p.screenshot({ path: out, clip: { x: 0, y: 400, width: 1000, height: 360 } });
  await b.close();
  console.log(JSON.stringify(facts));
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
