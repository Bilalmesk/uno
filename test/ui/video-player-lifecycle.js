const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Real clicks on the app against a synthetic local bridge and real benign
// Chromium media. The PiP slot is only an OS-window stand-in; no native
// Windows floating window is needed to exercise the ownership/cleanup path.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    await page.setViewport({ width: 980, height: 740 });
    page.on('dialog', dialog => dialog.accept());
    const backup = 'b'.repeat(32);
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    await page.evaluateOnNewDocument(backup => {
      let pip;
      window.setTestPiP = el => { pip = el; };
      window.pipExits = 0;
      Object.defineProperty(document, 'pictureInPictureElement', { get: () => pip });
      document.exitPictureInPicture = async () => { window.pipExits++; pip = null; };
      const scope = 'a'.repeat(32);
      const peers = [1, 2].map(id => ({ key: 'user:' + id, kind: 'user', title: 'Fixture ' + id }));
      window.ipc = { postMessage(raw) {
        const req = JSON.parse(raw);
        const reply = body => queueMicrotask(() => window.__unoReply(req.id, 200, body, req.account_scope));
        const url = new URL(req.path, location.href);
        if (url.pathname === '/api/accounts/bootstrap') return reply({
          active: 'primary', scope, profiles: [{ id: 'primary', label: 'First' }, { id: backup, label: 'Second' }],
        });
        if (url.pathname === '/api/state') return reply({ state: 'ready', self: { id: 99 }, configured: true });
        if (url.pathname === '/api/dialogs') return reply({ dialogs: peers.map(peer => ({ peer, dialog: { peer_key: peer.key } })) });
        if (url.pathname === '/api/messages') {
          return reply({ messages: [{ peer_key: url.searchParams.get('peer'), sender_key: 'user:1',
            msg_id: 412, ts: 1700000000, media_kind: 'video', media_json: '{"duration":2}' }] });
        }
        if (url.pathname === '/api/play') return reply({ url: new URL('/clip.mp4', location.href).href });
        if (url.pathname === '/api/accounts/select') {
          // Leave the page mounted so a stale player cannot rely on a reload.
          window.testAccountChoice = req.body.id;
          return reply({ reload: false });
        }
        if (url.pathname === '/api/auth/logout') {
          window.testLogout = req.method;
          return reply({ state: 'need_phone', configured: true });
        }
        return reply({});
      } };
    }, backup);
    await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
    const play = '.msg[data-id="412"] .play.video';
    const open = async (peer, select = true) => {
      if (select) await page.click('#chatlist [data-peer="user:' + peer + '"]');
      await page.waitForSelector(play, { visible: true });
      await page.click(play);
      await page.waitForFunction(() => document.querySelector('video.player')?.readyState >= 2);
      await page.evaluate(async () => {
        const video = document.querySelector('video.player');
        window.oldVideo = video;
        window.setTestPiP(video);
        video.loop = true;
        video.muted = true;
        await video.play();
      });
    };
    const verifyStop = async count => {
      await page.waitForFunction(n => window.pipExits === n && !document.pictureInPictureElement && window.oldVideo.paused &&
        !window.oldVideo.hasAttribute('src') && !window.oldVideo.isConnected, {}, count).catch(async err => {
        const summary = await page.evaluate(() => ({ exits: window.pipExits, paused: window.oldVideo.paused,
          hasSource: window.oldVideo.hasAttribute('src'), attached: window.oldVideo.isConnected }));
        throw new Error('Expected stopped player on cleanup ' + count + ': ' + JSON.stringify(summary), { cause: err });
      });
    };

    await open(1);
    await page.evaluate(() => window.oldVideo.dispatchEvent(new Event('enterpictureinpicture')));
    assert.equal(await page.evaluate(() => window.pipExits), 1, 'reject unexpected detached mode without breaking the inline video');
    assert.equal(await page.evaluate(() => document.querySelector('video.player') === window.oldVideo && Boolean(window.oldVideo.src)), true);

    await page.evaluate(() => window.setTestPiP(window.oldVideo));
    await page.click('#chatlist [data-peer="user:2"]');
    await verifyStop(2);
    await open(2, false);
    await page.evaluate(() => window.__unoEvent('delete', { peer_key: 'user:2', ids: [412] }, 'a'.repeat(32)));
    await verifyStop(3);

    await open(1);
    await page.evaluate(() => window.oldVideo.dispatchEvent(new Event('error')));
    await verifyStop(4);
    await page.waitForSelector(play, { visible: true });

    await open(1, false);
    await page.click('#btn-me');
    const backupButton = '#account-switch-rows [data-profile="' + backup + '"]';
    await page.waitForSelector(backupButton, { visible: true });
    await page.click(backupButton);
    await verifyStop(5);
    assert.equal(await page.evaluate(() => window.testAccountChoice), backup);

    await open(1, false);
    await page.click('#btn-settings');
    await page.click('#settings-tab-account');
    await page.click('#btn-logout');
    await page.waitForFunction(() => document.querySelector('#app').hidden);
    await verifyStop(6);
    assert.equal(await page.evaluate(() => window.testLogout), 'POST');
    assert.deepEqual(errors, []);
    console.log('Uno keeps video inline and tears down the old player on chat changes, deletion, decode errors, account switch and logout.');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
