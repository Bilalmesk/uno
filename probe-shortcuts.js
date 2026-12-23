const puppeteer = require('puppeteer-core');
(async () => {
  const b = await puppeteer.launch({executablePath:'/usr/bin/google-chrome', headless:'new', args:['--no-sandbox']});
  const p = await b.newPage();
  await p.setViewport({width:1100,height:760});
  await p.goto('http://127.0.0.1:8901/#peer=user:1', {waitUntil:'networkidle2'});
  await p.waitForSelector('#messages .msg', {visible:true, timeout:15000});
  const out = {};
  // Ctrl+F with no chat open
  await p.evaluate(() => { resetConversation(); renderDialogs(); });
  await p.keyboard.down('Control'); await p.keyboard.press('f'); await p.keyboard.up('Control');
  await new Promise(r=>setTimeout(r,300));
  out.searchNoChat = await p.evaluate(() => ({ open: !document.querySelector('#overlay').hidden, peer: state.searchPeer }));
  await p.keyboard.press('Escape');
  await new Promise(r=>setTimeout(r,200));
  // Ctrl+9 archive
  await p.keyboard.down('Control'); await p.keyboard.press('9'); await p.keyboard.up('Control');
  await new Promise(r=>setTimeout(r,300));
  out.archive = await p.evaluate(() => state.folder);
  await p.evaluate(() => { state.folder = 'all'; renderDialogs(); });
  await new Promise(r=>setTimeout(r,300));
  // Alt+Down selects the first chat
  await p.keyboard.down('Alt'); await p.keyboard.press('ArrowDown'); await p.keyboard.up('Alt');
  await new Promise(r=>setTimeout(r,400));
  out.afterAltDown = await p.evaluate(() => state.active);
  // Ctrl+W closes it
  await p.keyboard.down('Control'); await p.keyboard.press('w'); await p.keyboard.up('Control');
  await new Promise(r=>setTimeout(r,300));
  out.afterCtrlW = await p.evaluate(() => state.active);
  console.log(JSON.stringify(out));
  await b.close();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
