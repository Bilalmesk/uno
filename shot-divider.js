const puppeteer = require('puppeteer-core');
(async () => {
  const [lang, out] = process.argv.slice(2);
  const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
  const p = await b.newPage();
  await p.setViewport({ width: 1000, height: 760, deviceScaleFactor: 2 });
  await p.evaluateOnNewDocument((l) => {
    Object.defineProperty(Navigator.prototype, 'language', { configurable: true, get: () => l === 'ar' ? 'ar' : 'en-US' });
    Object.defineProperty(Navigator.prototype, 'languages', { configurable: true, get: () => [l === 'ar' ? 'ar' : 'en-US'] });
  }, lang);
  await p.goto('http://127.0.0.1:8945/#peer=user:2', { waitUntil: 'networkidle2' });
  await p.evaluate(() => { document.documentElement.dataset.theme = 'telegram-light'; });
  await p.waitForSelector('#chatlist .row[data-peer="user:2"]', { visible: true });
  await p.click('#chatlist .row[data-peer="user:2"]');
  await p.waitForSelector('#messages .divider.unread', { visible: true });
  await new Promise(r => setTimeout(r, 800));
  // hover the first unread row so its action pill opens over the divider's line
  const target = await p.evaluate(() => {
    const d = document.querySelector('#messages .divider.unread');
    const msg = d && d.nextElementSibling;
    if (!msg) return null;
    msg.scrollIntoView({ block: 'center' });
    const r = msg.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (target) await p.mouse.move(target.x, target.y);
  await new Promise(r => setTimeout(r, 600));
  const facts = await p.evaluate(() => {
    const d = document.querySelector('#messages .divider.unread');
    const span = d && d.querySelector('span');
    const pill = document.querySelector('.msg:hover .msg-actions');
    if (!span) return null;
    const r = span.getBoundingClientRect();
    const pr = pill ? pill.getBoundingClientRect() : null;
    return { label: span.textContent.trim(), visibility: getComputedStyle(span).visibility,
      labelRect: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)],
      pillRect: pr ? [Math.round(pr.left), Math.round(pr.top), Math.round(pr.right), Math.round(pr.bottom)] : null,
      overlaps: pr ? !(r.right < pr.left || r.left > pr.right || r.bottom < pr.top || r.top > pr.bottom) : false,
      jumpCountColor: getComputedStyle(document.querySelector('#jump-count')).color,
      jumpCountBg: getComputedStyle(document.querySelector('#jump-count')).backgroundColor };
  });
  await p.screenshot({ path: out });
  await b.close();
  console.log(JSON.stringify(facts));
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
