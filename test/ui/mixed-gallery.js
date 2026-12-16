const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Exercise the actual chat, modal and loopback player. No Telegram account,
// generated click events or substitutions for HTMLMediaElement.play().
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    for (const [lang, width, height] of [['en', 1080, 730], ['ar', 350, 560]]) {
      const page = await browser.newPage();
      page.setDefaultTimeout(8000);
      await page.setViewport({ width, height });
      await page.evaluateOnNewDocument(lang => localStorage.setItem('uno-lang', lang), lang);
      const errors = [], requests = [];
      page.on('pageerror', err => errors.push(err.message));
      let hold, attempts = 0;
      await page.setRequestInterception(true);
      page.on('request', request => {
        const url = new URL(request.url());
        if (url.pathname === '/api/play') {
          attempts++;
          if (attempts === 1) { hold = request; return; }
          if (attempts === 2) return request.respond({status:503, contentType:'application/json', body:'{}'});
        }
        if (url.pathname === '/api/media-b64' && !url.searchParams.has('thumb')) requests.push(url.searchParams.get('id'));
        return request.continue();
      });
      await page.goto(process.argv[2], {waitUntil:'networkidle2'});
      await page.waitForSelector('.msg[data-id="412"]');
      const start = '.msg[data-id="411"] [data-view-image]';
      const expand = '.msg[data-id="412"] [data-view-video]';
      const play = '#viewer-video .play';
      const player = '#viewer-video video';
      const next = lang === 'ar' ? 'ArrowLeft' : 'ArrowRight';
      const prev = lang === 'ar' ? 'ArrowRight' : 'ArrowLeft';
      const count = () => page.$eval('#viewer-count', el => el.textContent);
      await page.evaluate(() => {
        const photo = state.messages.find(m => m.msg_id === 411);
        const video = state.messages.find(m => m.msg_id === 412);
        const group = {grouped_id:'9007199254740993'};
        state.messages = [
          {...photo, media_json: JSON.stringify({...group, w:320, h:200}), text:'Sunday afternoon'},
          {...video, media_json: JSON.stringify({...group, ...mediaInfoOf(video)}), text:'One more lap'},
          {...photo, msg_id:413, ttl:20}, {...photo, msg_id:414, deleted:true},
          {...video, msg_id:415, media_json:'{"missing":true}'},
          {...video, msg_id:416, media_json:'{"noforwards":true}'},
          {...video, msg_id:417, media_json:'{"spoiler":true}'},
          {...video, msg_id:418, media_kind:'round'},
          {...photo, msg_id:422, media_json:'{"ephemeral":true}'},
          {...video, msg_id:423, media_kind:'paid'},
          {...photo, msg_id:424, peer_key:'user:2'},
          {...photo, msg_id:419, text:'The finish', media_json:'{"w":180,"h":300,"grouped_id":"9007199254740992"}'},
        ];
        state.hasMore = false;
        state.pinBottom = false;
        renderMessages();
        document.querySelector('.msg[data-id="411"]').scrollIntoView({block:'center'});
      });
      await page.waitForSelector(start, {visible:true});
      assert.ok(await page.$eval('.msg[data-id="412"] .video-surface', el => {
        const boxes = ['.poster-dur', '.play-ico', '.video-expand'].map(s => el.querySelector(s).getBoundingClientRect());
        const inside = r => r.left >= 0 && r.right <= innerWidth;
        const apart = (a, b) => a.right <= b.left || a.left >= b.right || a.top >= b.bottom || a.bottom <= b.top;
        return boxes.every(inside) && boxes.every((a, i) => boxes.slice(i + 1).every(b => apart(a,b)));
      }), 'duration, Play and gallery must not obscure one another');
      await page.click(start);
      await page.waitForSelector('#viewer-img', {visible:true});
      assert.equal(await count(), '1 / 3');
      assert.deepEqual(await page.$$eval('#viewer-strip button', buttons => buttons.map(b => b.dataset.mediaId)), ['411','412','419']);
      assert.equal(await page.$eval('#viewer-strip [aria-current]', el => el.dataset.mediaId), '411');
      assert.deepEqual(requests, ['411'], 'do not fetch other originals');
      assert.equal(await page.$eval('#viewer-prev', el => el.disabled), true);
      await page.keyboard.press(prev);
      assert.equal(await count(), '1 / 3');
      await page.keyboard.press(next);
      await page.waitForSelector(play, {visible:true});
      assert.equal(await count(), '2 / 3');
      assert.match(await page.$eval('#viewer-kind', el => el.textContent), /2 \/ 2/);
      assert.equal(attempts, 0, 'browsing to a poster is not a Play gesture');
      assert.equal(await page.$eval('#viewer-img', el => el.hasAttribute('src')), false);
      assert.equal(await page.$('#viewer [data-video-save]'), null);
      await page.click(play);
      await page.waitForSelector('#viewer-video .video-wait-cancel', {visible:true});
      await page.click('#viewer-strip [data-media-id="419"]');
      await page.waitForSelector('#viewer-img', {visible:true});
      assert.equal(await count(), '3 / 3');
      assert.equal(await page.$eval('#viewer-next', el => el.disabled), true);
      await hold.continue();
      await page.waitForFunction(() => videoRequests.size === 0);
      assert.equal(await page.$(player), null, 'late Play reply cannot start behind a photo');
      assert.deepEqual(requests, ['411', '419']);
      await page.keyboard.press(prev);
      await page.click(play);
      await page.waitForFunction(() => !videoIntent && document.querySelector('#viewer-video .video-status').textContent);
      await page.click(play);
      await page.waitForSelector('#viewer-video .viewer-transport', {visible:true});
      await page.waitForFunction(() => document.querySelector('#viewer-video video').seekable.length > 0);
      await page.$eval(player, el => { window.testPlayer = el; el.pause(); });
      assert.equal(await page.$eval(player, el => el.controlsList.contains('nodownload') && el.disablePictureInPicture), true);
      await page.select('#viewer-video select', '1.5');
      assert.equal(await page.$eval(player, el => el.playbackRate), 1.5);
      await page.click('#viewer-video [data-jump="10"]');
      await page.waitForFunction(() => testPlayer.currentTime > 0);
      await page.click('#viewer-video [data-jump="-10"]');
      await page.waitForFunction(() => testPlayer.currentTime === 0);
      await page.focus(player);
      await page.keyboard.press(next);
      assert.equal(await count(), '2 / 3', 'native media controls own their arrow keys');
      await page.evaluate(() => appendMessage({...state.messages[1], text:'Edited caption'}));
      assert.equal(await page.$eval(player, el => el === window.testPlayer && el.controls && el.duration > 0), true);
      assert.equal(await page.$eval('#viewer-name', el => el.textContent), 'Edited caption');
      assert.ok(await page.evaluate(() => {
        const rect = sel => document.querySelector(sel).getBoundingClientRect();
        const stage = rect('#viewer-stage'), a = rect('#viewer-prev'), b = rect('#viewer-next');
        const inside = r => r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
        const away = r => r.bottom <= stage.top || r.right <= stage.left || r.left >= stage.right;
        return [a, b, stage, rect('#viewer-video select'), rect('#viewer-name')].every(inside) &&
          [a,b].every(away) && ((a.left > b.left) === (document.documentElement.dir === 'rtl'));
      }), lang + ' arrows and playback controls must fit without overlap');
      await page.click('#viewer-prev');
      assert.equal(await page.evaluate(() => !testPlayer.isConnected && !testPlayer.hasAttribute('src') && testPlayer.paused), true);
      await page.keyboard.press('Escape');
      assert.equal(await page.$eval(start, el => el === document.activeElement), true);
      await page.focus(expand);
      await page.keyboard.press('Enter');
      await page.waitForSelector(play, {visible:true});
      assert.equal(attempts, 3);
      await page.keyboard.press(next);
      await page.keyboard.press('Escape');
      assert.equal(await page.$eval(expand, el => el === document.activeElement), true);
      await page.click(expand);
      await page.evaluate(() => appendMessage({...state.messages[1], media_json:'{"name":"replacement.mp4"}'}));
      await page.waitForFunction(() => !document.querySelector('#viewer').open);
      await page.click(expand);
      await page.click('#viewer-next');
      // One more photo is loaded in memory but not mounted in the scrolling window.
      await page.evaluate(() => state.messages.push({...state.messages[0], msg_id:426, media_json:'{}', text:'Beyond the viewport'}));
      await page.keyboard.press(next);
      await page.waitForSelector('#viewer-img', {visible:true});
      assert.equal(await page.$('.msg[data-id="426"]'), null);
      assert.equal(await count(), '4 / 4');
      assert.equal(await page.$eval('#viewer-name', el => el.textContent), 'Beyond the viewport');
      assert.doesNotMatch(await page.$eval('#viewer-kind', el => el.textContent), /[0-9]/);
      await page.evaluate(() => handleEvent('state', {...state.status, self:{id:999}}));
      await page.waitForFunction(() => !document.querySelector('#viewer').open);
      assert.equal(await page.$eval('#viewer-strip', el => el.childElementCount), 0);
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log('Mixed gallery, album IDs, RTL, scoped navigation, late replies, real seek, speed, retry and focus passed.');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
