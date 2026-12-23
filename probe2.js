const puppeteer = require('puppeteer-core');
(async () => {
  const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
  const p = await b.newPage();
  await p.setViewport({ width: 1000, height: 760, deviceScaleFactor: 1 });
  await p.goto('http://127.0.0.1:8945/#peer=user:2', { waitUntil: 'networkidle2' });
  await p.evaluate(() => { document.documentElement.dataset.theme = 'telegram-light'; });
  await p.waitForSelector('#chatlist .row[data-peer="user:2"]', { visible: true });
  await p.click('#chatlist .row[data-peer="user:2"]');
  await p.waitForSelector('#messages .msg', { visible: true });
  await new Promise(r => setTimeout(r, 800));
  await p.evaluate(() => { const box = document.querySelector('#messages'); box.scrollTop = Math.max(0, box.scrollTop - 900); box.dispatchEvent(new Event('scroll')); });
  await new Promise(r => setTimeout(r, 700));
  const out = await p.evaluate(() => {
    const list = [];
    const walk = (el, depth) => {
      const r = el.getBoundingClientRect();
      if (r.height && r.bottom > 640 && r.top < 690) {
        const cs = getComputedStyle(el);
        list.push({ d: depth, tag: el.tagName, id: el.id, cls: String(el.className || '').slice(0, 30),
          top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right),
          bg: cs.backgroundColor, bt: cs.borderTopWidth + '/' + cs.borderTopColor, pos: cs.position, hidden: el.hidden });
      }
      for (const c of el.children) walk(c, depth + 1);
    };
    walk(document.querySelector('#chat-pane'), 0);
    const at = (x, y) => { const e = document.elementFromPoint(x, y); return e ? e.tagName + '.' + (e.id || String(e.className || '').slice(0, 24)) : 'none'; };
    return { list, col625: [660, 670, 678, 682].map(y => y + ':' + at(625, y)), col900: [660, 670, 678, 682].map(y => y + ':' + at(900, y)) };
  });
  console.log(out.list.map(o=>[o.d,o.tag,o.id,o.cls,o.top,o.bottom,o.left,o.right,o.bg,o.bt,o.pos,o.hidden].join('|')).join('\n'));console.log('COL625',out.col625.join(' '),'COL900',out.col900.join(' '));
  await b.close();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
