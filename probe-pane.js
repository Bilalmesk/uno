const puppeteer = require('puppeteer-core');
(async () => {
  const b = await puppeteer.launch({executablePath:'/usr/bin/google-chrome', headless:'new', args:['--no-sandbox']});
  const p = await b.newPage();
  await p.setViewport({width:1000,height:760});
  await p.goto('http://127.0.0.1:8901/#peer=user:1', {waitUntil:'networkidle2'});
  await p.waitForSelector('#messages .msg', {visible:true, timeout:15000});
  const box = await p.evaluate(() => { const r = document.querySelector('#messages').getBoundingClientRect(); return {x: Math.round(r.left + 20), y: Math.round(r.top + 8)}; });
  await p.mouse.click(box.x, box.y, {button:'right'});
  await new Promise(r=>setTimeout(r,400));
  const out = await p.evaluate(() => {
    const m = document.querySelector('#surface-menu');
    return { hidden: m.hidden, items: [...m.querySelectorAll('[data-surface-action]')].map(e => e.dataset.surfaceAction) };
  });
  console.log(JSON.stringify(out));
  await b.close();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
