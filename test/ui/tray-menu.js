// The tray menu is our own window, so its behaviour is testable without a
// Windows runner: order, keyboard, the state the shell hands it, and both
// languages. The native popup it replaces could only be looked at.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Self-contained like chat-typeahead.js: it serves web/static itself, so the
// interface runner needs no stub and no fixed port for it.
function serveStatic() {
  const http = require('http');
  const fs = require('fs');
  const path = require('path');
  const root = path.resolve(__dirname, '..', '..', 'web', 'static');
  const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml' };
  const server = http.createServer((request, response) => {
    const name = decodeURIComponent((request.url || '/').split('?')[0]);
    const file = path.join(root, name === '/' ? 'index.html' : name);
    if (!file.startsWith(root)) { response.writeHead(403).end(); return; }
    fs.readFile(file, (error, body) => {
      if (error) { response.writeHead(404).end(); return; }
      response.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
      response.end(body);
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function run() {
  let server = null;
  let base = process.argv[2];
  if (!base) {
    server = await serveStatic();
    base = `http://127.0.0.1:${server.address().port}/`;
  }
  const token = 'ab'.repeat(16);
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server'],
  });
  try {
    const page = await browser.newPage();
    const issues = [];
    page.on('pageerror', e => issues.push(String(e)));
    await page.setViewport({ width: 320, height: 420 });
    await page.evaluateOnNewDocument(() => {
      window.trayRecords = [];
      window.ipc = { postMessage: raw => window.trayRecords.push(JSON.parse(raw)) };
    });
    await page.goto(new URL('/tray-menu.html?t=' + token, base).toString(), { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.__unoTrayMenu);

    // The page also tells the host that it is ready and when it is on screen,
    // which is how the show path is measured. Neither is a choice, so both are
    // dropped here and the assertions stay about what the menu decided.
    const read = () => page
      .evaluate(() => window.trayRecords.splice(0))
      .then(rows => rows.filter(r => r.body?.kind !== 'shown' && r.body?.kind !== 'ready'));
    const ids = await page.evaluate(() => [...document.querySelectorAll('[data-action]')].map(el => el.dataset.action));
    assert.deepEqual(ids, ['open', 'ask', 'tray', 'quit-on-close', 'streamer', 'quit'], 'the menu items are in the order the native one had');

    // The shell owns the close behaviour and hands it in when it shows the menu.
    await page.evaluate(() => window.__unoTrayMenu.open({ action: 'tray' }));
    const state = await page.evaluate(() => ({
      checked: [...document.querySelectorAll('[aria-checked="true"]')].map(el => el.dataset.action),
      header: document.getElementById('tray-header').textContent,
      focus: document.activeElement?.dataset?.action,
    }));
    assert.deepEqual(state.checked, ['tray'], 'the current close behaviour is the checked radio');
    assert.equal(state.header, 'Keep running in the tray', 'the header names the current behaviour');
    assert.equal(state.focus, 'open', 'the first item takes focus when the menu opens');

    // Keyboard: arrows move, Enter chooses what is focused.
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset?.action), 'ask');
    await page.keyboard.press('End');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset?.action), 'quit');
    await page.keyboard.press('Enter');
    assert.deepEqual((await read()).map(r => r.body), [{ kind: 'choose', id: 'quit' }],
      'Enter chooses the focused item');

    await page.keyboard.press('Escape');
    assert.deepEqual((await read()).map(r => r.body), [{ kind: 'close' }], 'Escape closes without choosing');

    // A click chooses its own item, not the focused one.
    await page.evaluate(() => window.__unoTrayMenu.open({ action: 'ask' }));
    await page.click('#tray-open');
    assert.deepEqual((await read()).map(r => r.body), [{ kind: 'choose', id: 'open' }]);

    // Streamer mode is an action, not a radio: the page owns the setting, so the
    // menu asks for the switch and never claims a state it cannot read.
    await page.evaluate(() => window.__unoTrayMenu.open({ action: 'ask' }));
    await page.click('#tray-streamer');
    assert.deepEqual((await read()).map(r => r.body), [{ kind: 'choose', id: 'streamer' }]);
    assert.equal(await page.evaluate(() => document.getElementById('tray-streamer').getAttribute('aria-checked')), null,
      'the streamer item claims no state of its own');

    // Arabic: labels, direction, and it fits the narrowest window the shell can
    // make, which is where a menu of Arabic labels breaks first.
    await page.evaluate(() => {
      document.documentElement.lang = 'ar';
      document.documentElement.dir = 'rtl';
      document.documentElement.dataset.theme = 'telegram-dark';
    });
    await page.evaluate(() => window.__unoTrayMenu.open({ action: 'quit-on-close' }));
    const ar = await page.evaluate(() => {
      const menu = document.getElementById('tray-menu');
      const box = menu.getBoundingClientRect();
      return {
        rtl: getComputedStyle(menu).direction === 'rtl',
        arabic: /[\u0600-\u06ff]/.test(menu.textContent),
        header: document.getElementById('tray-header').textContent,
        checked: [...document.querySelectorAll('[aria-checked="true"]')].map(el => el.dataset.action),
        fits: box.left >= 0 && box.right <= innerWidth && menu.scrollWidth <= Math.ceil(box.width),
      };
    });
    assert.deepEqual(ar, { rtl: true, arabic: true, header: 'الخروج عند إغلاق النافذة', checked: ['quit-on-close'], fits: true });
    assert.equal(await page.evaluate(() => document.getElementById('tray-streamer').textContent), 'وضع البثّ',
      'the streamer item is labelled in Arabic');

    assert.deepEqual(issues, []);
    console.log('Tray menu: order, the shell-supplied state, arrows/Home/End/Enter, Escape, click, Arabic labels and a 320px fit');
  } finally {
    await browser.close();
    if (server) await new Promise(resolve => server.close(resolve));
  }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
