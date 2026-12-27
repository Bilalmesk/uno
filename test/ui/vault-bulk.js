const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A whole season at one quality: the picker offers the qualities the season
// has, the first press prices it and starts nothing, the second press queues,
// and the answer says what happened rather than what was planned.
(async () => {
  const url = process.argv[2] || 'http://127.0.0.1:8908/#peer=user:1';
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    args: ['--no-sandbox'], headless: true, defaultViewport: { width: 1200, height: 900 },
  });
  const errors = [];
  const previews = [];
  const queued = [];
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const u = new URL(req.url());
      const send = (value, status = 200) => req.respond({ status, contentType: 'application/json', body: JSON.stringify(value) });
      if (u.pathname === '/api/vault/bulk' && req.method() === 'GET') {
        const asked = Object.fromEntries(u.searchParams);
        previews.push(asked);
        // The price follows the quality, so a re-price is a different answer
        // rather than the same numbers under a new label.
        if (asked.quality === '720p') {
          return send({
            episodes: [{ msg_id: 12, episode: 2, quality: '720p', size: 900, title: 'The Gift' }],
            missing: [3], to_queue: 1, bytes: 900,
          });
        }
        return send({
          episodes: [
            { msg_id: 11, episode: 1, quality: '1080p', size: 1000, title: 'The Gift', saved: true },
            // Episode 2 is half here from an earlier attempt: it is queued
            // again, but it costs what is left, and the row says so before the
            // person commits.
            { msg_id: 12, episode: 2, quality: '1080p', size: 2000, title: 'The Gift', partial: true, done: 1500 },
            { msg_id: 13, episode: 4, quality: '1080p', size: 3000, title: 'The Gift', conflict: true },
            // Episode 6 has three different files behind it: the season leaves it
            // to the person rather than picking a copy for them. It is one
            // episode waiting for a choice, not three.
            { msg_id: 15, episode: 6, quality: '1080p', size: 1200, title: 'The Gift', choice: true },
            { msg_id: 16, episode: 6, quality: '1080p', size: 1300, title: 'The Gift', choice: true },
            { msg_id: 17, episode: 6, quality: '1080p', size: 1400, title: 'The Gift', choice: true },
            { msg_id: 18, episode: 7, quality: '1080p', size: 1500, title: 'The Gift', choice: true },
            // A range posted twice is still one entry in the list, and it says so.
            { msg_id: 19, episode: 8, episode_end: 9, quality: '1080p', size: 1600, title: 'The Gift', choice: true },
            { msg_id: 20, episode: 8, episode_end: 9, quality: '1080p', size: 1700, title: 'The Gift', choice: true },
            { msg_id: 14, episode: 5, quality: '1080p', size: 0, title: 'The Gift', unavailable: true },
          ],
          missing: [3], to_queue: 3, bytes: 3500, partial: 1, conflicts: 1, choices: 3,
        });
      }
      if (u.pathname === '/api/vault/bulk' && req.method() === 'POST') {
        queued.push(JSON.parse(req.postData()));
        return send({ episodes: [], missing: [3], queued: 1, bytes: 2000, failed: [13], unavailable: 1 });
      }
      if (u.pathname === '/api/vault') {
        return send({
          scan: { complete: true, watermark_id: 40 },
          series: [{
            key: 'the gift', title: 'The Gift', year: 2015,
            seasons: [{ season: 1, missing: [3], episodes: [
              { msg_id: 11, episode: 1, quality: '1080p', size: 1000, file_id: 1 },
              { msg_id: 12, episode: 2, quality: '1080p', size: 2000, file_id: 2 },
              { msg_id: 12, episode: 2, quality: '720p', size: 900, file_id: 3 },
            ] },
            // A film: season 0, episode 0. It must offer no season download,
            // because there is no season to take and the button could only fail.
            { season: 0, episodes: [{ msg_id: 20, episode: 0, quality: '1080p', size: 5000, file_id: 9 }] }],
          }],
        });
      }
      return req.continue();
    });
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');
    await page.click('#btn-vault');
    await page.waitForSelector('.vault-season');

    const filmControls = await page.$$eval('.vault-season', (sections) => sections.map((section) => ({
      season: section.dataset.season,
      controls: section.querySelectorAll('.vault-bulk').length,
    })));
    const film = filmControls.find((f) => f.season === '0');
    assert.ok(film, 'the film is drawn');
    assert.equal(film.controls, 0, 'a film offers no season download');

    const qualities = await page.$$eval('.vault-bulk-quality option', (els) => els.map((e) => e.value));
    assert.deepEqual(qualities, ['1080p', '720p'], 'the picker offers the qualities the season has');
    assert.equal(previews.length, 0, 'nothing is priced until the button is pressed');
    assert.equal(await page.$eval('.vault-bulk-panel', (el) => el.hidden), true, 'the panel starts hidden');

    await page.click('.vault-bulk');
    await page.waitForSelector('.vault-bulk-facts');
    assert.equal(previews.length, 1);
    assert.equal(previews[0].peer, 'user:1');
    assert.equal(previews[0].series, 'the gift');
    assert.equal(previews[0].season, '1');
    assert.equal(previews[0].quality, '1080p', 'the first quality is the one priced');
    const facts = await page.$eval('.vault-bulk-facts', (el) => el.textContent);
    assert.match(facts, /3 to download/);
    assert.match(facts, /1 already saved/);
    assert.match(facts, /1 part done/);
    assert.match(facts, /1 conflict/);
    assert.match(facts, /3 to choose: E6, E7, E8-9/, 'the count is episodes, and names them: ' + facts);
    // The total is an estimate from the checkpoint on disk, and it says so.
    assert.match(facts, /estimated from what is already here/);
    assert.match(facts, /1 not available/);
    assert.match(facts, /Missing: E3/);
    // 500 bytes left of the half-done episode plus 3000 for the untouched one:
    // the total is the rest, not the files added up.
    assert.match(facts, /3\.4 KB|3500|3,500/, `the total is what is left: ${facts}`);
    assert.equal(queued.length, 0, 'pricing queues nothing');

    // The same answer in Arabic: the counts are Arabic, and the episodes
    // waiting for a choice are named there too, not just counted.
    const arabic = await page.evaluate(() => {
      const lang = LANG;
      const dir = document.documentElement.dir;
      LANG = 'ar';
      document.documentElement.dir = 'rtl';
      document.querySelector('.vault-bulk-cancel').click();
      document.querySelector('.vault-bulk').click();
      return new Promise((resolve) => setTimeout(() => {
        const text = document.querySelector('.vault-bulk-facts')?.textContent || '';
        LANG = lang;
        document.documentElement.dir = dir;
        resolve(text);
      }, 400));
    });
    assert.match(arabic, /بانتظار اختيارك: E6, E7, E8-9/, 'the Arabic answer names the episodes too: ' + arabic);
    assert.match(arabic, /3 للتنزيل/, 'the Arabic total is a count in Arabic: ' + arabic);

    await page.click('.vault-bulk-cancel');
    assert.equal(await page.$eval('.vault-bulk-panel', (el) => el.hidden), true, 'cancel closes it and queues nothing');
    assert.equal(queued.length, 0);

    await page.click('.vault-bulk');
    await page.waitForSelector('.vault-bulk-confirm');

    // Switch the quality after the price was shown: the queue must not use a
    // set nobody priced, so the confirm re-prices instead of queueing.
    await page.select('.vault-bulk-quality', '720p');
    await page.click('.vault-bulk-confirm');
    await page.waitForFunction(() => /1 to download/.test(document.querySelector('.vault-bulk-facts')?.textContent || ''));
    assert.equal(queued.length, 0, 'a changed quality re-prices rather than queues');
    assert.equal(previews[previews.length - 1].quality, '720p', 'the re-price asks for the quality now picked');

    await page.select('.vault-bulk-quality', '1080p');
    await page.click('.vault-bulk');
    await page.waitForSelector('.vault-bulk-confirm');
    await page.click('.vault-bulk-confirm');
    await page.waitForFunction(() => /queued/.test(document.querySelector('.vault-bulk-panel').textContent));
    assert.equal(queued.length, 1);
    assert.deepEqual(queued[0], { peer: 'user:1', series: 'the gift', season: 1, quality: '1080p' });
    const said = await page.$eval('.vault-bulk-panel', (el) => el.textContent);
    assert.match(said, /^1 queued/, 'the answer says one queued, not two: ' + said);
    assert.match(said, /1 could not be queued/, 'and it names that one failed');
    assert.deepEqual(errors, []);
    console.log('Whole-season download: qualities, priced preview, cancel, queue, and an honest count.');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exit(1); });
