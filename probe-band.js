const puppeteer = require('puppeteer-core');
(async () => {
  const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
  const p = await b.newPage();
  await p.setViewport({ width: 1000, height: 760, deviceScaleFactor: 2 });
  await p.goto('http://127.0.0.1:8945/#peer=user:2', { waitUntil: 'networkidle2' });
  await p.evaluate(() => { document.documentElement.dataset.theme = 'telegram-light'; });
  await p.waitForSelector('#chatlist .row[data-peer="user:2"]', { visible: true });
  await p.click('#chatlist .row[data-peer="user:2"]');
  await p.waitForSelector('#messages .msg', { visible: true });
  await new Promise(r => setTimeout(r, 800));
  await p.evaluate(() => { const box = document.querySelector('#messages'); box.scrollTop = Math.max(0, box.scrollTop - 900); box.dispatchEvent(new Event('scroll')); });
  await new Promise(r => setTimeout(r, 700));
  const out = await p.evaluate(() => {
    const rows = [];
    for (let y = 628; y <= 700; y += 4) {
      const el = document.elementFromPoint(600, y);
      if (!el) { rows.push({ y, none: true }); continue; }
      let node = el, paint = 'none', owner = 'none';
      while (node) {
        const cs = getComputedStyle(node);
        if (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent') { paint = cs.backgroundColor; owner = node.tagName + '.' + (node.id || String(node.className || '').slice(0, 24)); break; }
        node = node.parentElement;
      }
      rows.push({ y, top: el.tagName + '.' + (el.id || String(el.className || '').slice(0, 24)), paint, owner });
    }
    const composer = document.querySelector('.composer');
    const msg = document.querySelector('#messages');
    return { rows, composer: { bg: getComputedStyle(composer).backgroundColor, border: getComputedStyle(composer).borderTop,
      padding: getComputedStyle(composer).padding, top: Math.round(composer.getBoundingClientRect().top) },
      messages: { bg: getComputedStyle(msg).backgroundColor, bottom: Math.round(msg.getBoundingClientRect().bottom) } };
  });
  console.log(JSON.stringify(out, null, 1));
  await b.close();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
