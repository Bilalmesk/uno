// The build a person is running has to name itself. The shell compiles a commit
// and a build date into the binary and hands them to the page on its URL, and
// the About box shows them; the core's own commit is only the fallback for a
// page that is not inside the shell.
//
// This drives the real page and reads the line the reader sees, so a stamp that
// is plumbed but never rendered fails here. It covers the stamped page, a page
// with no stamp at all, a stamp of "unknown" (a build that could determine
// neither), and a stamp with a commit but no date.
//
//   node test/ui/build-stamp.js
//
// Self-contained: it serves web/static itself and launches its own browser.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..', '..', 'web', 'static');
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOW = Math.floor(Date.now() / 1000);
const SELF = 5012345678;

const PEER = {
  key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Karim El Yaagoubi',
  username: '', photo_id: 0, photo_dc: 0, bot: false, self: false,
  verified: false, updated_at: NOW, status: 'online', status_at: NOW,
};

const LAST = {
  peer_key: PEER.key, msg_id: 901, sender_key: PEER.key, ts: NOW - 600,
  text: 'plain incoming text', media_kind: '', media_json: '', entities: '',
  out: false, reply_to: 0, edit_ts: 0, reactions: '',
};

const DIALOG = {
  peer_key: PEER.key, pinned: false, unread: 0, top_message: LAST.msg_id,
  read_outbox: LAST.msg_id, read_inbox: LAST.msg_id, folder: 0,
  order_ts: LAST.ts, mute_until: 0,
};

function serve() {
  const streams = [];
  const json = (res, obj) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (p === '/api/state') {
      return json(res, {
        state: 'ready', has_api_id: true, configured: true, device_name: 'Uno Desktop',
        self: { id: SELF, first_name: 'Bilal', last_name: 'Meskine', username: 'bilalmesk', phone: '', photo_id: 0 },
      });
    }
    if (p === '/api/dialogs') {
      return json(res, { dialogs: [{ peer: PEER, dialog: DIALOG, last: LAST }], chat_folders: { filters: [], mute_default: { group: 0 } }, senders: {} });
    }
    if (p === '/api/messages') {
      return json(res, { messages: [LAST], peers: { [PEER.key]: PEER }, read_outbox: 999, read_inbox: 999 });
    }
    // The core says "dev", which is exactly the case the shell's stamp exists to
    // improve on: a build that only knows its core's commit.
    if (p === '/api/about') {
      return json(res, { name: 'Uno', version: '0.1.76', commit: 'dev', author: 'Bilal', license: 'GPL-3.0', telegram: 'This app uses the Telegram API.' });
    }
    if (p === '/api/avatar') { res.writeHead(404); return res.end(); }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': open\n\n');
      streams.push(res);
      return;
    }
    if (req.method === 'POST') { req.on('data', () => {}); req.on('end', () => json(res, { ok: true })); return; }
    const file = path.join(ROOT, p === '/' ? 'index.html' : p.replace(/^\//, ''));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
  server.on('close', () => streams.forEach((s) => s.end()));
  return { server };
}

// The About line as the reader sees it: the version, then the stamp span.
async function aboutLine(page) {
  await page.evaluate(() => {
    document.querySelector('#btn-settings').click();
  });
  await page.waitForFunction(() => document.querySelector('#settings') && document.querySelector('#settings').open, { timeout: 6000 });
  await page.evaluate(() => {
    const tab = document.querySelector('#settings-tab-updates');
    if (tab) tab.click();
  });
  await page.waitForFunction(() => {
    const node = document.querySelector('#about');
    return node && node.textContent.trim().length > 0;
  }, { timeout: 8000 });
  await sleep(200);
  return page.evaluate(() => {
    const node = document.querySelector('#about');
    const stamp = node ? node.querySelector('.soon') : null;
    // The stamp is wrapped in isolate marks so it cannot reorder inside an
    // Arabic sentence; they are direction marks, not part of what it says.
    const plain = (text) => String(text).replace(/[\u2066\u2067\u2068\u2069]/g, '');
    return {
      whole: node ? plain(node.textContent).replace(/\s+/g, ' ').trim() : '',
      stamp: stamp ? plain(stamp.textContent).trim() : '',
    };
  });
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--window-size=1440,900'],
    defaultViewport: { width: 1440, height: 900 },
  });
  const app = serve();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  const errors = [];
  try {
    // The shell hands the stamp to the page as an initialization script, before
    // any of the page's own script runs. The harness does the same, so the page
    // reads it exactly the way it does in the app.
    const open = async (stamp) => {
      const page = await browser.newPage();
      page.on('pageerror', (e) => errors.push(String(e)));
      if (stamp) {
        await page.evaluateOnNewDocument((value) => { window.__unoBuild = value; }, stamp);
      }
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded', timeout: 20000 });
      await page.waitForSelector('#btn-settings', { timeout: 8000 });
      await sleep(300);
      return page;
    };

    // 1. The shell's stamp is what the reader sees, not the core's "dev".
    const stamped = await open('abc123def456@2026-12-22');
    const stampedLine = await aboutLine(stamped);
    check('the About line shows the shell\'s commit and build date',
      stampedLine.stamp === 'abc123def456 · 2026-12-22', stampedLine.stamp);
    check('the shell\'s stamp replaces the core\'s dev build',
      !/dev build/.test(stampedLine.whole), stampedLine.whole);
    check('the About line still names the product and version',
      /Uno 0\.1\.76/.test(stampedLine.whole), stampedLine.whole);
    await stamped.close();

    // 2. No stamp at all: the page falls back to the core, which is a dev build.
    const bare = await open('');
    const bareLine = await aboutLine(bare);
    check('a page with no stamp falls back to the core\'s commit',
      bareLine.stamp === 'dev build', bareLine.stamp);
    await bare.close();

    // 3. A build that could determine neither says nothing rather than guessing.
    const unknown = await open('unknown@unknown');
    const unknownLine = await aboutLine(unknown);
    check('a stamp of unknown is not shown as if it were a commit',
      unknownLine.stamp === 'dev build', unknownLine.stamp);
    await unknown.close();

    // 4. A commit with no date still names the commit.
    const undated = await open('abc123def456@unknown');
    const undatedLine = await aboutLine(undated);
    check('a stamp with no date shows the commit alone',
      undatedLine.stamp === 'abc123def456', undatedLine.stamp);
    await undated.close();

    check('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
    app.server.close();
  }
  const failed = results.filter((r) => !r.ok);
  results.forEach((r) => console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ' :: ' + r.detail : ''}`));
  console.log(`${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})();
