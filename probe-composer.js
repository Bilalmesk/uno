const puppeteer = require('puppeteer-core');
(async () => {
  const b = await puppeteer.launch({executablePath:'/usr/bin/google-chrome', headless:'new', args:['--no-sandbox']});
  const p = await b.newPage();
  await p.setViewport({width:1000,height:760});
  await p.goto('http://127.0.0.1:8901/#peer=user:1', {waitUntil:'networkidle2'});
  await p.waitForSelector('#messages .msg', {visible:true, timeout:15000});
  await p.evaluate(() => { const f = document.querySelector('#composer'); f.value='a draft with words'; f.focus(); f.setSelectionRange(0,5); });
  await p.keyboard.down('Shift'); await p.keyboard.press('End'); await p.keyboard.up('Shift');
  const pt = await p.evaluate(() => { const r = document.querySelector('#composer').getBoundingClientRect(); return {x: Math.round(r.left+30), y: Math.round(r.top+r.height/2)}; });
  await p.mouse.click(pt.x, pt.y, {button:'right'});
  await new Promise(r=>setTimeout(r,500));
  const info = await p.evaluate(() => {
    const m = document.querySelector('#surface-menu');
    const r = m.getBoundingClientRect();
    return { innerHeight, click: null, top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height), offsetH: m.offsetHeight, styleTop: m.style.top, items: [...m.querySelectorAll('[data-surface-action]')].map(e=>e.dataset.surfaceAction) };
  });
  console.log(JSON.stringify({pt, info}));
  await b.close();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
