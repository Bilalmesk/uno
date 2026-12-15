const puppeteer = require('puppeteer-core');
(async () => {
  const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
  for (const lang of ['en','ar']) {
    const p = await b.newPage();
    await p.setViewport({ width: 1100, height: 900 });
    await p.evaluateOnNewDocument(l => localStorage.setItem('uno-lang', l), lang);
    await p.goto(process.argv[2], { waitUntil: 'networkidle2' });
    await p.waitForFunction(() => state.status?.state === 'ready');
    await p.evaluate(() => renderLogin({ state: 'need_phone', configured: true, logout_cleanup_pending: true, logout_session_cleanup_pending: true, sign_out_unconfirmed: true }));
    await new Promise(r => setTimeout(r, 300));
    const el = await p.$('#login');
    if (el) await el.screenshot({ path: `/tmp/shots/login98-${lang}.png` });
    else await p.screenshot({ path: `/tmp/shots/login98-${lang}.png` });
    await p.close();
  }
  await b.close();
})();
