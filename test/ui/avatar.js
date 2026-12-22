const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

// Serve Uno's real UI and exercise its Windows window.ipc transport contract.
const assets = new Set(['index.html', 'app.js', 'app.css', 'updates.js']);
const server = http.createServer((req, res) => {
  const file = new URL(req.url, 'http://localhost').pathname.slice(1) || 'index.html';
  if (!assets.has(file)) { res.writeHead(404); return res.end(); }
  const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(file)];
  res.writeHead(200, { 'Content-Type': type });
  fs.createReadStream(path.join(__dirname, '../../web/static', file)).pipe(res);
});

(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'], defaultViewport: { width: 1040, height: 800 },
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (err) => errors.push(String(err)));
    await page.evaluateOnNewDocument(() => {
      const peers = {};
      const dialogs = Array.from({ length: 18 }, (_, i) => {
        const id = i + 100;
        const key = i % 2 ? 'channel:' + id : 'user:' + id;
        const peer = { key, title: 'Fixture ' + id, id, kind: i % 2 ? 'channel' : 'user' };
        peers[key] = peer;
        return { peer, dialog: { peer_key: key, order_ts: 200 - i, unread: 0 } };
      });
      const counters = window.avatarCounters = { active: 0, peak: 0, refused: 0, byPeer: {} };
      const canvas = document.createElement('canvas');
      canvas.width = 12;
      canvas.height = 8;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = 'orange';
      ctx.fillRect(0, 0, 12, 8);
      const image = canvas.toDataURL('image/png').split(',')[1];
      function reply(id, status, body) {
        window.__unoReply(id, status, body);
      }
      window.ipc = { postMessage(data) {
        const { id, path } = JSON.parse(data);
        const u = new URL(path, location.origin);
        if (u.pathname === '/api/avatar-b64') {
          const key = u.searchParams.get('peer');
          counters.byPeer[key] = (counters.byPeer[key] || 0) + 1;
          if (counters.active === 8) {
            counters.refused++;
            queueMicrotask(() => reply(id, 503, { error: 'Uno is busy' }));
            return;
          }
          counters.active++;
          counters.peak = Math.max(counters.peak, counters.active);
          setTimeout(() => {
            counters.active--;
            if (key === 'channel:103' && counters.byPeer[key] === 1) return reply(id, 503, { error: 'Uno is busy' });
            if (key === 'user:104') return reply(id, 404, { error: 'no profile photo' });
            reply(id, 200, { mime:'image/png', data: image });
          }, 35);
          return;
        }
        queueMicrotask(() => {
          if (u.pathname === '/api/state') return reply(id, 200, { state: 'ready', configured: true, self: { id: 99, first_name: 'Demo', last_name: 'Account' } });
          if (u.pathname === '/api/dialogs') return reply(id, 200, { dialogs });
          if (u.pathname === '/api/premium') return reply(id, 200, { enabled: true });
          if (u.pathname === '/api/messages') return reply(id, 200, { peers, messages: [] });
          return reply(id, 200, {});
        });
      } };
    });
    await page.goto('http://127.0.0.1:' + server.address().port + '/#peer=user:100', { waitUntil: 'domcontentloaded' });
    const rendered = await page.waitForFunction(() => {
      const rows = [...document.querySelectorAll('#chatlist .row')];
      const good = (el) => el instanceof HTMLImageElement && el.complete && el.naturalWidth > 0;
      // Eighteen chats, plus the Saved Messages row the list draws before that
      // chat exists (#418). That row asks for no photo: it is a bookmark.
      return rows.length === 19 &&
        rows.filter((row) => good(row.querySelector('.avatar img'))).length === 17 &&
        !!document.querySelector('#chatlist .row[data-peer="user:99"] [data-saved-avatar]') &&
        good(document.querySelector('#btn-me img')) && good(document.querySelector('#chat-avatar img'));
    }, { timeout: 10000 });
    assert.ok(rendered);
    const counts = await page.evaluate(() => window.avatarCounters);
    assert.equal(counts.peak, 4);
    assert.equal(counts.refused, 0);
    assert.equal(counts.byPeer['user:99'], 1, 'one real request for the account rail picture');
    assert.equal(counts.byPeer['user:100'], 1, 'list and chat header share one request');
    assert.equal(counts.byPeer['channel:103'], 2, 'retry a temporary busy response');
    assert.equal(counts.byPeer['user:104'], 1);
    const chip = await page.waitForSelector('#premium-chip:not([hidden])', { visible: true });
    assert.ok(chip, 'the local badge survives avatar rendering');
    async function checkRailAvatar() {
      // The account control is the sidebar's own row now, not the old round rail
      // button: a full-width row with a 30px circle inside it. In reading view
      // below 900 the sidebar is hidden with it, so go back to the list first.
      if (await page.evaluate(() => {
        const row = document.querySelector('#btn-me');
        return !!row && row.getBoundingClientRect().width === 0;
      })) {
        await page.click('#chat-back');
        await page.waitForFunction(() => !document.querySelector('#app').classList.contains('reading'));
      }
      const sizes = await page.evaluate(() => {
        const button = document.querySelector('#btn-me');
        const face = button.querySelector('.sidebar-avatar');
        const img = face.querySelector('img');
        const rect = (el) => {
          const {width, height} = el.getBoundingClientRect();
          return [width, height];
        };
        return {
          button: rect(button), face: rect(face), photo: rect(img),
          source: [img.naturalWidth, img.naturalHeight],
          radius: getComputedStyle(face).borderRadius,
          fit: getComputedStyle(img).objectFit,
        };
      });
      assert.ok(sizes.button[0] > sizes.button[1] * 1.5,
        `the account control is a full-width row, not a square button: ${JSON.stringify(sizes)}`);
      assert.deepEqual(sizes.face, [30, 30], `the avatar is the sidebar's 30px circle: ${JSON.stringify(sizes)}`);
      assert.equal(sizes.radius, '50%', 'and it is round');
      assert.deepEqual(sizes.photo, sizes.face, `the photo fills the circle: ${JSON.stringify(sizes)}`);
      assert.deepEqual(sizes.source, [12, 8], 'fixture photo is intentionally rectangular');
      assert.equal(sizes.fit, 'cover', 'crop the picture rather than stretching it');
    }
    await checkRailAvatar();
    // The row's centre is the avatar image itself, and Puppeteer refuses a point
    // covered by an <img>. Dispatch on the row: nothing outside it covers it.
    await page.$eval('#btn-me', el => el.click());
    await page.waitForFunction(() => {
      const avatar = document.querySelector('#account .avatar img');
      return avatar && avatar.complete && avatar.naturalWidth > 0;
    });
    const settingsPhoto = await page.$eval('#account .avatar img', (img) => [img.clientWidth, img.clientHeight, getComputedStyle(img).objectFit]);
    assert.equal(settingsPhoto[0], settingsPhoto[1], 'the Settings photo also uses a square crop');
    assert.equal(settingsPhoto[2], 'cover');
    await page.keyboard.press('Escape');
    await page.setViewport({ width: 560, height: 245 });
    await checkRailAvatar();
    assert.equal(await page.$eval('#premium-chip', (el) => el.hidden), false);
    await page.evaluate(() => renderDialogs());
    await page.waitForFunction(() => document.querySelectorAll('#chatlist .avatar img').length === 17);
    assert.equal(await page.$eval('[data-avatar="user:104"]', (el) => el.textContent), 'F1');
    assert.deepEqual(await page.evaluate(() => window.avatarCounters.byPeer), counts.byPeer, 'redraw should reuse both loaded and no-photo results');
    assert.deepEqual(errors, []);
    console.log('Account rail, Settings, chat-list and header avatars render through IPC; round crop, badge, retries and initials verified.');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
}).finally(() => server.close());
