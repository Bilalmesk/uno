// The connection proxy: a switch, a kind and a form in Advanced. This checks
// the three things a settings row has to do - start at the documented default,
// repaint what it changes, and refuse what the core refuses instead of leaving
// a tick that lies about the next connection.
//
//   node test/ui/proxy-settings.js http://127.0.0.1:8909/#peer=user:1
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: { width: 1280, height: 800 },
  });
  const page = await browser.newPage();
  const url = process.argv[2];
  try {
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.click('#btn-settings');
    await page.waitForSelector('#settings[open]');
    await page.click('#settings-tab-advanced');
    await page.waitForSelector('#settings-panel-advanced:not([hidden])');
    await page.waitForFunction(() => document.querySelector('#proxy-state')?.textContent.trim() !== '…');

    const read = () => page.evaluate(() => ({
      enabled: !!document.querySelector('#proxy-enabled')?.checked,
      state: (document.querySelector('#proxy-state')?.textContent || '').trim(),
      status: (document.querySelector('#proxy-status')?.textContent || '').trim(),
      secretRow: !document.querySelector('#proxy-secret-row')?.hidden,
      userRow: !document.querySelector('#proxy-username-row')?.hidden,
      passRow: !document.querySelector('#proxy-password-row')?.hidden,
    }));

    // The untouched state: no proxy, and the readout says so.
    let v = await read();
    assert.equal(v.enabled, false, 'the switch starts off');
    assert.equal(v.state, 'Direct', 'an untouched install connects directly');
    assert.equal(v.secretRow, true, 'MTProxy fields show first');
    assert.equal(v.userRow, false, 'SOCKS5 fields are hidden until chosen');

    // A refusal puts the switch back: an address with no port cannot be saved,
    // and a tick left on would claim a route that is not there.
    await page.type('#proxy-address', 'nohost');
    await page.click('#proxy-enabled');
    await page.waitForFunction(() => (document.querySelector('#proxy-status')?.textContent || '').includes('host:port'));
    v = await read();
    assert.equal(v.enabled, false, 'a refused save leaves the switch off');
    assert.equal(v.state, 'Direct', 'a refused save leaves the readout on Direct');

    // A usable one saves, and the readout names it.
    await page.evaluate(() => { document.querySelector('#proxy-address').value = ''; });
    await page.type('#proxy-address', 'proxy.example:443');
    await page.type('#proxy-secret', 'AQIDBAUGBwgJCgsMDQ4PEA');
    await page.click('#proxy-save');
    await page.waitForFunction(() => (document.querySelector('#proxy-status')?.textContent || '').includes('Applies'));
    await page.click('#proxy-enabled');
    await page.waitForFunction(() => (document.querySelector('#proxy-state')?.textContent || '').includes('MTProxy at proxy.example:443'));
    v = await read();
    assert.equal(v.enabled, true);
    assert.equal(v.state, 'MTProxy at proxy.example:443', 'the readout names the proxy the next connection will use');

    // The kind changes which fields are on screen, at once.
    await page.select('#proxy-kind', 'socks5');
    await page.waitForFunction(() => document.querySelector('#proxy-secret-row').hidden &&
      document.querySelector('#proxy-state').textContent === 'SOCKS5 at proxy.example:443');
    v = await read();
    assert.equal(v.secretRow, false, 'a SOCKS5 proxy hides the MTProxy secret');
    assert.equal(v.userRow, true, 'a SOCKS5 proxy shows its credentials');
    assert.equal(v.passRow, true);
    assert.equal(v.state, 'SOCKS5 at proxy.example:443', 'the readout names the SOCKS5 proxy');
    // A status event cannot supply credentials. A late scoped read loses
    // its authority when the user leaves the panel.
    const stale = await page.evaluate(async () => {
      const real = api;
      let release;
      api = path => path === '/api/proxy' ? new Promise(resolve => { release = resolve; }) : real(path);
      const loading = loadProxy();
      selectSettingsTab('settings-tab-appearance');
      release({ enabled: true, kind: 'socks5', address: 'old.example:80', password: 'old' });
      await loading;
      api = real;
      handleEvent('proxy', { enabled: true, kind: 'socks5', password: 'event' });
      return document.querySelector('#proxy-password').value;
    });
    assert.equal(stale, '', 'a closed panel retained credentials');
    await page.evaluate(() => document.querySelector('#settings').close());
    await page.setViewport({ width: 390, height: 680 });
    const posts = [];
    page.on('request', request => {
      if (request.method() === 'POST') posts.push(new URL(request.url()).pathname);
    });
    await page.evaluate(() => {
      const status = { state: 'error', error: 'unavailable', proxy_repair: true };
      state.status = status;
      renderLogin(status);
    });
    await page.waitForSelector('#proxy-repair #proxy-enabled', { visible: true });
    assert.equal(await page.$eval('#form-api', f => f.hidden), true);
    assert.equal(await page.$eval('#proxy-enabled', f => f.checked), true);
    assert.equal(await page.$eval('#proxy-test', f => f.hidden), true);
    assert.equal(await page.$eval('#login', f => f.scrollWidth <= f.clientWidth), true);
    await page.click('#proxy-enabled');
    page.once('dialog', d => d.dismiss());
    await page.click('#proxy-save');
    await page.waitForFunction(() => document.querySelector('#proxy-enabled').checked);
    assert.deepEqual(posts, [], 'cancelled repair sent a request');
    await page.select('#proxy-kind', 'socks5');
    await page.type('#proxy-address', 'replacement.example:1080');
    assert.deepEqual(posts, [], 'editing offline must not save a draft or test an address');
    await page.click('#proxy-save');
    await page.waitForFunction(() => document.querySelector('#proxy-status').textContent.includes('Restart Uno'));
    assert.deepEqual(posts, ['/api/proxy']);
    assert.equal(await page.$eval('#proxy-save', b => b.disabled), true);
    await page.evaluate(() => {
      renderLogin({ state: 'need_phone' });
      renderLogin({ state: 'error', error: 'unavailable', proxy_repair: true });
    });
    await page.click('#proxy-enabled');
    page.once('dialog', d => d.accept());
    await page.click('#proxy-save');
    await page.waitForFunction(() => document.querySelector('#proxy-state').textContent === 'Direct');
    assert.deepEqual(posts, ['/api/proxy', '/api/proxy']);
    // A held save cannot fill another profile's recovery form.
    const moved = await page.evaluate(async () => {
      const real = api;
      const status = { state: 'error', error: 'unavailable', proxy_repair: true };
      accountView.snapshot = { active: 'a', scope: 'one' };
      renderLogin(status);
      let release;
      api = () => new Promise(resolve => { release = resolve; });
      const saving = saveProxy();
      accountView.snapshot = { active: 'b', scope: 'two' };
      renderLogin(status);
      release({ enabled: true, address: 'old.example:80', secret: 'old' });
      await saving;
      api = real;
      return [document.querySelector('#proxy-address').value, document.querySelector('#proxy-secret').value,
        document.querySelector('#proxy-save').disabled, document.querySelector('#proxy-status').textContent];
    });
    assert.deepEqual(moved, ['', '', false, '']);
    console.log('ok proxy-settings');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
