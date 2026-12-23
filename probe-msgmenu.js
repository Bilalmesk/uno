const puppeteer = require('puppeteer-core');
(async () => {
  const lang = process.argv[2];
  const b = await puppeteer.launch({executablePath:'/usr/bin/google-chrome', headless:'new', args:['--no-sandbox']});
  const p = await b.newPage();
  await p.setViewport({width:1000,height:760});
  await p.evaluateOnNewDocument((l) => {
    Object.defineProperty(Navigator.prototype, 'language', { configurable: true, get: () => l === 'ar' ? 'ar' : 'en-US' });
    localStorage.setItem('uno-lang', l);
  }, lang);
  await p.goto('http://127.0.0.1:8901/#peer=user:1', {waitUntil:'networkidle2'});
  await p.waitForSelector('#messages .msg', {visible:true, timeout:15000});
  const info = await p.evaluate(() => {
    const rows = [...document.querySelectorAll('#messages .msg')];
    const pick = rows.find(r => {
      const b = r.querySelector('.bubble');
      return b && b.textContent.trim().length > 10 && !b.querySelector('a, img, audio, video, button');
    });
    if (!pick) return { none: true, rows: rows.length };
    const r = pick.getBoundingClientRect();
    return { id: pick.dataset.id, x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2), rows: rows.length };
  });
  if (info.none) { console.log('no plain bubble', JSON.stringify(info)); await b.close(); return; }
  await p.mouse.click(info.x, info.y, {button:'right'});
  await new Promise(r=>setTimeout(r,500));
  const menus = await p.evaluate(() => ({
    message: !document.querySelector('#message-menu').hidden,
    surface: !document.querySelector('#surface-menu').hidden,
    items: [...document.querySelectorAll('#message-menu [role="menuitem"]')].map(e=>e.textContent.trim()),
  }));
  console.log(JSON.stringify({info, menus}));
  await b.close();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
