// "Show peer ID in profile": a local Appearance setting, off by default, that
// adds a `Peer ID` row with the chat's numeric Telegram id at the bottom of
// the profile dialog. Only the id (exact as a decimal string for 64-bit ids),
// never an access hash; hidden when the setting is off; survives reload.
//
//   node test/ui/peer-id.js
//
// Self-contained: serves web/static itself with an IPC fixture like peer-profile.js.
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const BIG_ID = '987654321012345678';

function serve() {
  const json = (res, obj) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  return http.createServer((req, res) => {
    const p = new URL(req.url, 'http://127.0.0.1').pathname;
    if (p === '/api/state') return json(res, { state: 'ready', self: { id: 90, first_name: 'Fixture Owner' }, configured: true });
    if (p === '/api/dialogs') return json(res, { dialogs: [
      { peer: { key: 'user:17', kind: 'user', title: 'Fixture User' }, dialog: { peer_key: 'user:17', unread: 0, order_ts: 2 } },
      { peer: { key: 'user:' + BIG_ID, kind: 'user', title: 'Big Id User' }, dialog: { peer_key: 'user:' + BIG_ID, unread: 0, order_ts: 1 } },
    ], chat_folders: { filters: [] } });
    if (p === '/api/messages') return json(res, { messages: [{ peer_key: 'user:17', msg_id: 10, ts: 10, out: true, text: 'hello' }], read_inbox: 20 });
    if (p === '/api/avatar-b64') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(': open\n\n'); return; }
    if (p === '/api/peer-profile') {
      const peer = new URL(req.url, 'http://127.0.0.1').searchParams.get('peer') || '';
      const id = peer.split(':')[1] || '';
      return json(res, { peer, kind: 'user', name: id === BIG_ID ? 'Big Id User' : 'Fixture User', live: true,
        peer_id: id, contact: false, blocked: false, username: 'fixtureuser' });
    }
    if (p === '/api/peer-profile/gifts') return json(res, { peer: '', gifts: [] });
    if (req.method === 'POST') { req.on('data', () => {}); req.on('end', () => json(res, { ok: true })); return; }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.html') ? 'text/html' : 'application/octet-stream';
    res.writeHead(200, { 'content-type': type });
    fs.createReadStream(file).pipe(res);
  });
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new', args: ['--no-sandbox', '--disable-gpu'], defaultViewport: { width: 1200, height: 800 } });
  const server = serve();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const page = await browser.newPage();
    await page.evaluateOnNewDocument(() => {
      window.copiedIds = [];
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async id => window.copiedIds.push(id) } });
    });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const rows = () => page.evaluate(() => [...document.querySelectorAll('#peer-profile-rows > div')].map((r) => ({
      label: r.querySelector('dt')?.textContent || '', value: r.querySelector('dd')?.textContent || '', dir: r.querySelector('dd')?.dir || '',
    })));
    const openProfile = async (peer) => {
      await page.evaluate((k) => openPeer(k), peer);
      await page.waitForFunction((k) => document.querySelector('#btn-peer-profile').dataset.peer === k, {}, peer);
      await page.click('#btn-peer-profile');
      await page.waitForSelector('#peer-profile[open]');
      await page.waitForFunction(() => document.querySelector('#peer-profile-status')?.textContent === '' && document.querySelector('#peer-profile-rows')?.childElementCount > 0);
    };
    const closeProfile = async () => { await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('#peer-profile').open); };
    const toggle = async (on) => {
      await page.click('#btn-settings');
      await page.waitForSelector('#settings[open]');
      const checked = await page.$eval('#show-peer-id', (el) => el.checked);
      if (checked !== on) await page.click('#show-peer-id');
      await page.click('#settings-close');
      await page.waitForFunction(() => !document.querySelector('#settings').open);
    };

    await page.goto(base + '/', { waitUntil: 'networkidle2' });
    await page.waitForSelector('#chatlist [data-peer="user:17"]');
    assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-show-peer-id')), false, 'off by default');
    assert.equal(await page.$eval('#show-peer-id', (el) => el.checked), false);
    assert.equal(await page.evaluate(() => localStorage.getItem('uno-show-peer-id')), null);

    // Off: profile has no Peer ID row.
    await openProfile('user:17');
    let profileRows = await rows();
    assert.ok(profileRows.some((r) => r.label === 'Username' && r.value === '@fixtureuser'), 'profile loaded');
    assert.ok(!profileRows.some((r) => r.label === 'Peer ID'), 'no Peer ID row while off: ' + JSON.stringify(profileRows));
    assert.doesNotMatch(await page.$eval('#peer-profile', (el) => el.textContent), /987654321012345678|555/);
    await closeProfile();

    // On: the row shows the exact numeric id, left to right.
    await toggle(true);
    assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-show-peer-id')), true);
    await openProfile('user:17');
    profileRows = await rows();
    assert.ok(profileRows.some((r) => r.label === 'Peer ID' && r.value === '17' && r.dir === 'ltr'), 'Peer ID row shown: ' + JSON.stringify(profileRows));
    await closeProfile();

    // A 64-bit id stays exact: the row is the decimal string, not a rounded number.
    await page.evaluate((peer) => { state.peers[peer] = { key: peer, kind: 'user', id: 0, title: 'Big Id User' }; }, 'user:' + BIG_ID);
    await openProfile('user:' + BIG_ID);
    profileRows = await rows();
    const big = profileRows.find((r) => r.label === 'Peer ID');
    assert.ok(big && big.value === BIG_ID, '64-bit Peer ID stays exact: ' + JSON.stringify(profileRows));
    await page.click('#peer-profile .copy-id');
    assert.deepEqual(await page.evaluate(() => window.copiedIds), [BIG_ID], 'copy keeps the exact decimal text');
    await closeProfile();

    // Survives reload; Arabic shows the translated label and keeps LTR digits.
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('#chatlist [data-peer="user:17"]');
    assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-show-peer-id')), true, 'on survives reload');
    await page.evaluate(() => { LANG = 'ar'; applyLocale(); });
    await page.evaluate(() => openPeer('user:17'));
    await page.waitForFunction(() => document.querySelector('#btn-peer-profile').dataset.peer === 'user:17');
    await page.click('#btn-peer-profile');
    await page.waitForSelector('#peer-profile[open]');
    await page.waitForFunction(() => [...document.querySelectorAll('#peer-profile-rows dt')].some((dt) => dt.textContent === 'معرّف المحادثة'));
    profileRows = await rows();
    assert.ok(profileRows.some((r) => r.label === 'معرّف المحادثة' && r.value === '17' && r.dir === 'ltr'), 'Arabic Peer ID row: ' + JSON.stringify(profileRows));
    await closeProfile();

    // Streamer mode + Show peer ID together: the ID row is a .peer-profile-rows
    // dd, so the existing streamer rule blurs it along with the other live
    // profile values instead of leaving the id as the one readable fact.
    await page.evaluate(() => { LANG = 'en'; applyLocale(); });
    await page.click('#btn-settings');
    await page.waitForSelector('#settings[open]');
    if (!(await page.$eval('#streamer-mode', (el) => el.checked))) await page.click('#streamer-mode');
    await page.click('#settings-close');
    await page.waitForFunction(() => !document.querySelector('#settings').open);
    await openProfile('user:17');
    const blurred = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#peer-profile-rows > div')];
      const idRow = rows.find((r) => r.querySelector('dt')?.textContent === 'Peer ID');
      const dd = idRow?.querySelector('dd');
      const other = rows.find((r) => r.querySelector('dt')?.textContent === 'Username')?.querySelector('dd');
      return { streamer: document.documentElement.hasAttribute('data-streamer'),
        id: dd ? getComputedStyle(dd).filter : null, other: other ? getComputedStyle(other).filter : null,
        idText: dd?.textContent || '' };
    });
    assert.equal(blurred.streamer, true, 'streamer mode is on');
    assert.match(blurred.id || '', /\d+(\.\d+)?px/, 'the Peer ID value is blurred with streamer mode on: ' + JSON.stringify(blurred));
    assert.match(blurred.other || '', /\d+(\.\d+)?px/, 'the other profile values are blurred too');
    assert.equal(blurred.idText, '17', 'the id text is still in the DOM (paint only)');
    await closeProfile();
    await page.click('#btn-settings');
    await page.waitForSelector('#settings[open]');
    await page.click('#streamer-mode');
    await page.click('#settings-close');
    await page.waitForFunction(() => !document.querySelector('#settings').open);

    // Off again: row gone, setting saved.
    await toggle(false);
    await openProfile('user:17');
    profileRows = await rows();
    assert.ok(!profileRows.some((r) => r.label === 'Peer ID' || r.label === 'معرّف المحادثة'), 'row gone when turned off: ' + JSON.stringify(profileRows));
    assert.equal(await page.evaluate(() => localStorage.getItem('uno-show-peer-id')), '0');
    await closeProfile();

    assert.deepEqual(errors, [], 'no page errors');
    console.log('Peer ID in profile: off by default, local toggle shows the exact numeric peer ID (64-bit safe, LTR), Arabic label, survives reload, blurred by streamer mode, never an access hash.');
  } finally {
    await browser.close();
    server.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
