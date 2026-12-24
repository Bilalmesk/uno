const puppeteer = require('puppeteer-core');
const DEADLINE_MS = 1200;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function pipe(deadline, png, mode) {
  globalThis.__unoMediaDeadlineMs = deadline;
  globalThis.__ipcLog = [];
  window.ipc = { postMessage(raw) {
    const req = JSON.parse(raw);
    const path = String(req.path || '');
    globalThis.__ipcLog.push(path);
    if (path.startsWith('/api/media-b64')) {
      if (mode === 'hang') return;
      setTimeout(() => window.__unoReply(req.id, 200, { mime: 'image/png', data: png }, req.account_scope), 300);
      return;
    }
    fetch(path, { method: req.method || 'GET' })
      .then((r) => r.json().catch(() => ({})).then((body) => window.__unoReply(req.id, r.status, body, req.account_scope)))
      .catch(() => window.__unoReply(req.id, 500, {}, req.account_scope));
  } };
}

(async () => {
  const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
  const page = await b.newPage();
  const logs = [];
  page.on('console', m => logs.push(m.type() + ': ' + m.text().slice(0, 200)));
  page.on('pageerror', e => logs.push('PAGEERROR: ' + String(e).slice(0, 300)));
  await page.evaluateOnNewDocument(pipe, DEADLINE_MS, PNG, 'hang');
  await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg .inline-preview');
  const t0 = Date.now();
  for (const wait of [1500, 3000, 5000]) {
    await new Promise(r => setTimeout(r, wait - (Date.now() - t0)));
    const st = await page.evaluate(() => ({
      cards: [...document.querySelectorAll('.msg .inline-preview')].map(e => e.getAttribute('data-state') + '|' + (e.className || '')),
      ipc: (globalThis.__ipcLog || []).filter(p => p.startsWith('/api/media')).length,
      deadline: globalThis.__unoMediaDeadlineMs,
      msgs: document.querySelectorAll('.msg').length,
    }));
    console.log(wait + 'ms', JSON.stringify(st));
  }
  console.log('logs:', JSON.stringify(logs.filter(l => /media|preview|did not answer|PAGEERROR/i.test(l)).slice(0, 8)));
  await b.close();
})();
