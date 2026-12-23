const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

const assets = new Set(['index.html', 'app.js', 'app.css', 'updates.js', 'window-close.js']);
const site = http.createServer((req, res) => {
  const file = new URL(req.url, 'http://localhost').pathname.slice(1) || 'index.html';
  if (!assets.has(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': { '.html':'text/html', '.js':'text/javascript', '.css':'text/css' }[path.extname(file)] });
  fs.createReadStream(path.join(__dirname, '../../web/static', file)).pipe(res);
});
const slug = 'SampleFolder';
(async () => {
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'], defaultViewport: { width:380, height:720 },
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.evaluateOnNewDocument((slug) => {
      const scene = window.folderProof = { mode:'empty', writes:[], reads:0, dialogs:0, outcome:1 };
      const source = { key:'channel:31', id:31, title:'Example messages', kind:'channel' };
      const linkText = 'Open a shared folder';
      const folder = { title:'Example notes', slug, filter_id:7, already:true };
      const chats = [
        { peer:'channel:51', title:'New example channel', kind:'channel', subscribers:42 },
        { peer:'channel:52', title:'Already included example', kind:'group', joined:true },
        { peer:'channel:53', title:'Unavailable example', kind:'group' },
      ];
      window.ipc = { postMessage(raw) {
        const {id, path, body} = JSON.parse(raw);
        const route = new URL(path, location.origin).pathname;
        const reply = (data, status = 200) => window.__unoReply(id, status, data);
        queueMicrotask(() => {
          if (route === '/api/state') return reply({state:'ready',configured:true,self:{id:9,first_name:'Example'}});
          if (route === '/api/dialogs') {
            scene.dialogs++;
            return reply({dialogs:[{peer:source,dialog:{peer_key:source.key,order_ts:1,unread:0}}]});
          }
          if (route === '/api/messages') {
            return reply({peers:{[source.key]:source},messages:[{
              peer_key:source.key, sender_key:source.key, msg_id:10, ts:1700000001, text:linkText,
              entities:JSON.stringify([{t:'texturl',o:0,l:linkText.length,u:'https://t.me/addlist/'+slug}]),
            }]});
          }
          if (route === '/api/avatar-b64' || route === '/api/avatar') return reply({error:'fixture no photo'},404);
          if (route === '/api/open-link') {
            scene.reads++;
            if (scene.mode === 'expired') return reply({error:'This folder link is not available any more.'},502);
            const updated = scene.mode === 'updated';
            const fresh = scene.mode === 'fresh' || scene.mode === 'deadadd';
            return reply({kind:'confirm',action:'add_folder',folder:{
              ...folder, already: fresh ? false : folder.already,
              chats:updated || fresh ? chats : [], eligible:updated || fresh ? ['channel:51'] : [],
            }});
          }
          if (route === '/api/folder/add') {
            scene.writes.push(body);
            if (scene.mode === 'deadadd') return reply({error:'This folder link is not available any more.'},502);
            const answer = () => reply({ok:true, joined:scene.outcome});
            if (scene.hold) scene.release = answer;
            else answer();
            return;
          }
          return reply({});
        });
      } };
    }, slug);
    await page.goto('http://127.0.0.1:' + site.address().port + '/#peer=channel:31');
    const anchor = '.msg[data-id="10"] a';
    const modal = '#folder-add[open]';
    await page.waitForSelector(anchor);
    await page.evaluate(() => {
      applyChatFolders({filters:[{id:0},{id:7,title:'Example notes'}]});
      renderDialogs();
    });

    await page.click(anchor);
    await page.waitForSelector(modal, {timeout:5000});
    assert.equal(await page.$eval('#folder-add-submit', e => e.textContent), 'Open folder');
    assert.match(await page.$eval('#folder-add-description', e => e.textContent), /already.*Example notes/i);
    await page.click('#folder-add-submit');
    await page.waitForSelector(modal, {hidden:true});
    assert.equal(await page.evaluate(() => state.folder), 'telegram:7');
    assert.deepEqual(await page.evaluate(() => folderProof.writes), [], 'opening synced folder does not join');

    await page.evaluate(() => { LANG = 'ar'; applyLocale(); window.folderProof.mode = 'updated'; });
    await page.click(anchor);
    await page.waitForSelector(modal);
    assert.deepEqual(await page.$$eval('#folder-add input', inputs => inputs.map(e => ({checked:e.checked,disabled:e.disabled}))),
      [{checked:true,disabled:false},{checked:true,disabled:true},{checked:false,disabled:true}]);
    assert.equal(await page.$eval('#folder-add', e => getComputedStyle(e).direction), 'rtl');
    assert.equal(await page.$eval('#folder-add', e => e.scrollWidth <= e.clientWidth), true);
    assert.notEqual(await page.$eval('#folder-add-submit', e => e.textContent), 'Add chats');
    await page.click('#folder-add-toggle');
    assert.equal(await page.$eval('#folder-add-submit', e => e.disabled), true);
    assert.equal(await page.$eval('#folder-add-channel-52', e => e.checked), true, 'already added row is unaffected by select all');
    await page.click('#folder-add-toggle');
    await page.$eval('#folder-add-submit', e => e.click());
    assert.deepEqual(await page.evaluate(() => folderProof.writes), [], 'script clicks do not submit');
    await page.keyboard.press('Escape');
    await page.waitForSelector(modal, {hidden:true});
    assert.deepEqual(await page.evaluate(() => folderProof.writes), [], 'Escape does not submit');

    await page.evaluate(() => { LANG = 'en'; applyLocale(); folderProof.outcome = 0; });
    await page.click(anchor);
    await page.waitForSelector(modal);
    await page.focus('#folder-add-submit');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#folder-add-status').textContent.startsWith('No selected chats'));
    assert.equal(await page.$eval('#folder-add-submit', e => e.disabled), true);
    await page.keyboard.press('Enter');
    assert.deepEqual(await page.evaluate(() => folderProof.writes), [{slug,peers:['channel:51']}]);
    await page.click('#folder-add-cancel');

    await page.evaluate(() => { folderProof.hold = true; folderProof.outcome = 1; });
    await page.click(anchor);
    await page.waitForSelector(modal);
    await page.click('#folder-add-submit');
    await page.waitForFunction(() => typeof folderProof.release === 'function');
    await page.evaluate(() => setAccountSwitchBusy(true));
    await page.waitForSelector(modal, {hidden:true});
    const dialogReads = await page.evaluate(() => folderProof.dialogs);
    await page.evaluate(() => { folderProof.release(); setAccountSwitchBusy(false); });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(() => folderProof.dialogs), dialogReads, 'retired confirmation does not refresh another account');
    assert.equal(await page.$(modal), null);
    assert.doesNotMatch(await page.$eval('#toasts', e => e.textContent), /Chats added/);

    await page.evaluate(() => { folderProof.mode = 'expired'; });
    await page.click(anchor);
    await page.waitForFunction(() => document.querySelector('#toasts').textContent.includes('not available any more'));
    assert.equal(await page.$(modal), null, 'expired invite opens no join controls');
    assert.equal(await page.evaluate(() => folderProof.writes.length), 2);

    // The link dies between the preview and the add. The reason belongs in the
    // dialog, and nothing may still be offered to add: the old shape put the
    // sentence in a toast that vanished and left "Add channel 99" standing with
    // every row ticked.
    await page.evaluate(() => { folderProof.mode = 'fresh'; });
    // The earlier expiry left its own toast on screen; this case is about what
    // the dialog says, so the corner starts empty.
    await page.evaluate(() => document.querySelector('#toasts').replaceChildren());
    await page.click(anchor);
    await page.waitForSelector(modal);
    await page.evaluate(() => { folderProof.mode = 'deadadd'; });
    await page.click('#folder-add-submit');
    await page.waitForFunction(() => document.querySelector('#folder-add-status').textContent.includes('not available any more'));
    assert.equal(await page.$eval('#folder-add', e => e.open), true, 'a dead link keeps its reason in the dialog');
    assert.equal(await page.$$eval('#folder-add input', rows => rows.length), 0, 'a dead link offers nothing to add');
    assert.equal(await page.$eval('#folder-add-submit', e => e.hidden), true, 'and no button to add it with');
    assert.doesNotMatch(await page.$eval('#toasts', e => e.textContent), /not available any more/,
      'the reason is on screen, not in a toast that vanishes');
    assert.deepEqual(errors, []);
    console.log('Shared-folder links open existing folders without writes and submit only the new current selection. Expiry, RTL and account retirement passed.');
  } finally { await browser.close(); }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => site.close());
