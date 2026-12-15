const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required'],
  });
  try {
    for (const [id, kind, tag] of [[412, 'video', 'video'], [413, 'voice', 'audio']]) {
      const page = await browser.newPage();
      try {
        const errors = [];
        page.on('pageerror', error => errors.push(String(error)));
        await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
        const card = `.play[data-kind="${kind}"][data-id="${id}"]`;
        const player = `.msg[data-id="${id}"] ${tag}.player`;
        await page.waitForSelector(card, { visible: true });
        await page.click(card);
        await page.waitForFunction(selector => {
          const el = document.querySelector(selector);
          return el && el.readyState >= 2 && !el.paused;
        }, { timeout: 8000 }, player);
        await page.$eval(player, el => {
          // The fixture is only two seconds; loop it to avoid timing out
          // naturally while checking whether the same player keeps running.
          el.loop = true;
          el.tabIndex = 0;
          el.focus({ preventScroll: true });
          window.testPlayer = el;
        });
        assert.equal(await page.evaluate(() => document.activeElement === window.testPlayer), true,
          `${kind}: establish real player focus before editing an older message`);
        const edit = 'Edited while a different message is playing';
        await page.evaluate(text => {
          const older = state.messages.find(m => m.msg_id === 404);
          window.__unoEvent('message', { peer_key: state.active,
            message: { ...older, text, edit_ts: older.ts + 1 } });
        }, edit);
        assert.equal(await page.$eval('.msg[data-id="404"] .body', el => el.textContent.trim()), edit);
        assert.equal(await page.$eval('.msg[data-id="407"] .quote-text', el => el.textContent), edit,
          'the dependent quote must not keep the old text');
        assert.deepEqual(await page.evaluate(selector => {
          const current = document.querySelector(selector);
          return { same: current === window.testPlayer, connected: window.testPlayer.isConnected,
            playing: current?.paused === false, focused: document.activeElement === current };
        }, player), { same: true, connected: true, playing: true, focused: true },
        `${kind}: an unrelated message edit must not destroy or refocus the player`);

        if (kind === 'video') {
          // The explicit edit response uses the same row update as a live
          // notification, even when the test core omits an updated snapshot.
          await page.evaluate(() => startEdit(406));
          await page.keyboard.down('Control');
          await page.keyboard.press('KeyA');
          await page.keyboard.up('Control');
          await page.keyboard.type('Locally edited while playing');
          await page.keyboard.press('Enter');
          await page.waitForFunction(() => !state.editing &&
            document.querySelector('.msg[data-id="406"] .body').textContent === 'Locally edited while playing');
          assert.equal(await page.evaluate(selector => {
            const el = document.querySelector(selector);
            return el === window.testPlayer && !el.paused;
          }, player), true, 'the local edit response also preserves unrelated playback');
        }

        await page.evaluate(id => {
          const media = state.messages.find(m => m.msg_id === id);
          window.__unoEvent('message', { peer_key: state.active,
            message: { ...media, text: 'Attachment replaced', media_kind: '', media_json: '' } });
        }, id);
        assert.equal(await page.evaluate(() => window.testPlayer.isConnected), false,
          `${kind}: don't keep an old player if the same message loses its attachment`);
        assert.equal(await page.$(`.msg[data-id="${id}"] .player`), null);
        assert.equal(await page.$eval(`.msg[data-id="${id}"] .body`, el => el.textContent), 'Attachment replaced');

        await page.evaluate(() => {
          const previous = state.messages.find(m => m.msg_id === 405);
          const following = state.messages.find(m => m.msg_id === 406);
          window.__unoEvent('message', { peer_key: state.active,
            message: { ...following, sender_key: previous.sender_key } });
        });
        assert.equal(await page.$eval('.msg[data-id="406"]', el => el.classList.contains('grouped')), true,
          'a sender change can require a controlled topology redraw');
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    }
    console.log('An older edit updates its bubble and quote without replacing or unfocusing playing video/audio; changed media and grouping still redraw safely.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
