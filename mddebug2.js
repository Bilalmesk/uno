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
  page.on('pageerror', e => logs.push('PAGEERROR: ' + String(e).slice(0, 200)));
  await page.evaluateOnNewDocument(pipe, DEADLINE_MS, PNG, 'hang');
  await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
  await page.waitForSelector('.msg .inline-preview');
  const info = await page.evaluate(() => ({
    view: innerHeight,
    cards: [...document.querySelectorAll('.msg .inline-preview')].map(e => {
      const r = e.getBoundingClientRect();
      return { state: e.getAttribute('data-state'), top: Math.round(r.top), h: Math.round(r.height), w: Math.round(r.width) };
    }),
    msgs: document.querySelectorAll('.msg').length,
    scrollTop: document.querySelector('#messages') ? document.querySelector('#messages').scrollTop : null,
    listH: document.querySelector('#messages') ? document.querySelector('#messages').scrollHeight : null,
  }));
  console.log('initial', JSON.stringify(info));
  await new Promise(r => setTimeout(r, 2000));
  const after = await page.evaluate(() => ({
    states: [...document.querySelectorAll('.msg .inline-preview')].map(e => e.getAttribute('data-state')),
    ipc: (globalThis.__ipcLog || []).filter(p => p.startsWith('/api/media')).length,
  }));
  console.log('after2s', JSON.stringify(after));
  // scroll the first card into view and see whether it ever loads
  await page.evaluate(() => { const c = document.querySelector('.msg .inline-preview'); if (c) c.scrollIntoView({ block: 'center' }); });
  await new Promise(r => setTimeout(r, 2500));
  const scrolled = await page.evaluate(() => ({
    states: [...document.querySelectorAll('.msg .inline-preview')].map(e => e.getAttribute('data-state')),
    ipc: (globalThis.__ipcLog || []).filter(p => p.startsWith('/api/media')).length,
  }));
  console.log('afterScroll', JSON.stringify(scrolled));
  console.log('errors', JSON.stringify(logs));
  await b.close();
})();
