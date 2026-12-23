const puppeteer = require('puppeteer-core');
(async () => {
  const b = await puppeteer.launch({executablePath:'/usr/bin/google-chrome', headless:'new', args:['--no-sandbox']});
  const p = await b.newPage();
  await p.setViewport({width:1000,height:760});
  await p.goto('http://127.0.0.1:8901/#peer=user:1', {waitUntil:'domcontentloaded'});
  await p.waitForSelector('#messages .msg', {visible:true, timeout:15000});
  await p.evaluate(() => {
    const row = document.createElement('div');
    row.className = 'msg'; row.dataset.id = '7900';
    const bubble = document.createElement('div'); bubble.className = 'bubble';
    const image = document.createElement('img'); image.setAttribute('data-media','');
    image.src = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGQAAAAyCAYAAACqNX6+AAAAOklEQVR42u3OMQEAAAgDoC251a3gLzQgTZ2sAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA4G8GmQABAV3PqAAAAABJRU5ErkJggg==';
    bubble.append(image); row.append(bubble);
    document.querySelector('#messages').append(row);
  });
  await new Promise(r => setTimeout(r, 300));
  await p.click('#messages .msg[data-id="7900"] img', {button:'right'});
  await p.waitForSelector('#surface-menu:not([hidden])');
  const info = await p.evaluate(() => {
    const m = document.querySelector('#surface-menu');
    const r = m.getBoundingClientRect();
    return { innerHeight, top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height),
      styleTop: m.style.top, styleLeft: m.style.left, offsetH: m.offsetHeight };
  });
  console.log(JSON.stringify(info));
  await b.close();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
