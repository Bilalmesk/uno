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
  await new Promise(r => setTimeout(r, 400));
  if (kind === 'composer') {
    await p.evaluate(() => {
      const f = document.querySelector('#composer');
      f.value = 'a draft with words';
      f.focus();
      f.setSelectionRange(0, 5);
    });
    // Select with the keyboard: a click would collapse the selection before
    // the menu is built, and the picture is of the menu a selection gets.
    await p.keyboard.down('Shift');
    await p.keyboard.press('End');
    await p.keyboard.up('Shift');
    const field = await p.evaluate(() => {
      const r = document.querySelector('#composer').getBoundingClientRect();
      return { x: Math.round(r.left + 30), y: Math.round(r.top + r.height / 2) };
    });
    await p.mouse.click(field.x, field.y, {button:'right'});
  } else if (kind === 'message') {
    // A bubble that is only text: a link or a photo inside one has its own
    // menu by design, and the picture is of the message menu.
    const handle = await p.evaluateHandle(() => {
      const rows = [...document.querySelectorAll('#messages .msg')];
      const row = rows.find(r => {
        const b = r.querySelector('.bubble');
        return b && b.textContent.trim().length > 3 && !b.querySelector('a, img, audio, video');
      }) || rows[0];
      return row.querySelector('.bubble') || row;
    });
    // The keyboard path the app itself supports: focus the row's More button
    // and press Shift+F10, which opens the same menu the pointer does.
    await handle.evaluate((el) => { el.setAttribute('tabindex', '-1'); el.focus(); });
    await p.keyboard.down('Shift'); await p.keyboard.press('F10'); await p.keyboard.up('Shift');
  } else {
    const point = await p.evaluate(() => {
      const r = document.querySelector('#messages').getBoundingClientRect();
      return {x: Math.round(r.left + 24), y: Math.round(r.top + 10)};
    });
    await p.mouse.click(point.x, point.y, {button:'right'});
  }
  await p.waitForSelector(kind === 'message' ? '#message-menu:not([hidden])' : '#surface-menu:not([hidden])');
  await new Promise(r => setTimeout(r, 350));
  await p.screenshot({path: out});
  const items = await p.evaluate((k) => {
    const sel = k === 'message' ? '#message-menu [role="menuitem"]' : '#surface-menu [data-surface-action]';
    return [...document.querySelectorAll(sel)].map(el => el.textContent.trim());
  }, kind);
  console.log(JSON.stringify(items));
  await b.close();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
