const puppeteer = require('puppeteer-core');
(async () => {
  const [lang, theme, kind, out] = process.argv.slice(2);
  const b = await puppeteer.launch({executablePath:'/usr/bin/google-chrome', headless:'new', args:['--no-sandbox']});
  const p = await b.newPage();
  await p.setViewport({width:1000,height:760,deviceScaleFactor:2});
  await p.evaluateOnNewDocument((l) => {
    Object.defineProperty(Navigator.prototype, 'language', { configurable: true, get: () => l === 'ar' ? 'ar' : 'en-US' });
    localStorage.setItem('uno-lang', l);
  }, lang);
  await p.goto('http://127.0.0.1:8901/#peer=user:1', {waitUntil:'domcontentloaded'});
  await p.waitForSelector('#messages .msg', {visible:true, timeout:15000});
  await p.evaluate((t) => { document.documentElement.dataset.theme = t === 'light' ? 'telegram-light' : 'telegram-dark'; }, theme);
  await p.evaluate(() => {
    const row = document.createElement('div');
    row.className = 'msg'; row.dataset.id = '7900';
    const bubble = document.createElement('div'); bubble.className = 'bubble';
    const link = document.createElement('a'); link.href = 'https://example.com/notes'; link.textContent = 'Product walkthrough';
    const image = document.createElement('img'); image.setAttribute('data-media','');
    image.src = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGQAAAAyCAYAAACqNX6+AAAAOklEQVR42u3OMQEAAAgDoC251a3gLzQgTZ2sAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA4G8GmQABAV3PqAAAAABJRU5ErkJggg==';
    bubble.append(link, image); row.append(bubble);
    document.querySelector('#messages').prepend(row);
  });
  await new Promise(r => setTimeout(r, 300));
  const sel = kind === 'link' ? '#messages .msg[data-id="7900"] a' : '#messages .msg[data-id="7900"] img';
  await p.click(sel, {button:'right'});
  await p.waitForSelector('#surface-menu:not([hidden])');
  await new Promise(r => setTimeout(r, 300));
  await p.screenshot({path: out});
  await b.close();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
