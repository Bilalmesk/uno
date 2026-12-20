const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Download rows must draw a real progress bar from the queue snapshot, clamp
// out-of-range byte counts, and update live from the core's "download" events
// without losing keyboard focus on the Pause/Resume button.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1120, height: 780 });
    await page.goto(process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1', { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg[data-id="401"]', { visible: true });
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));

    await page.evaluate(() => {
      state.dialogs = [];
      state.messages = [];
      window.downloadPosts = [];
      window.downloadStore = [
        { id: 7, media_id: 'chat:3|501', variant: '1080p', file_name: 'Episode 1', state: 'running', offset: 55, size: 100 },
        // A resumed file once reported past 100%; the bar must clamp.
        { id: 8, media_id: 'chat:3|502', variant: '', file_name: 'Episode 2', state: 'running', offset: 140, size: 100 },
        { id: 9, media_id: 'chat:3|503', variant: '576p', file_name: 'Avatar Aang The Last Airbender ATV Avatar Aang S01E02', state: 'queued', offset: 0, size: 925 * 1024 * 1024 },
        { id: 10, media_id: 'chat:3|504', variant: '', file_name: 'Episode 4', state: 'failed', offset: 10, size: 100, last_error: 'rate limited' },
      ];
      const original = window.fetch;
      window.fetch = (url, init) => {
        const target = new URL(url, location.href);
        if (target.pathname === '/api/vault') return Promise.resolve(Response.json({ scan: {}, series: [
          { key: 'original-avatar-key', title: 'Avatar Aang The Last Airbender ATV Avatar Aang', seasons: [
            { season: 1, episodes: [
              { msg_id: 503, episode: 2, quality: '576p', size: 925 * 1024 * 1024 },
              { msg_id: 504, episode: 2, quality: '720p', size: 1024 * 1024 * 1024 },
            ] },
          ] },
        ] }));
        if (target.pathname === '/api/downloads') return Promise.resolve(Response.json({ downloads: window.downloadStore || [] }));
        if (target.pathname === '/api/downloads/action') {
          const body = JSON.parse(init.body);
          window.downloadPosts.push(body);
          return Promise.resolve(Response.json({ download: { id: body.id, state: 'paused' } }));
        }
        return original(url, init);
      };
    });

    await page.evaluate(() => openVault('chat:3'));
    await page.waitForSelector('.download-row[data-id="7"]', { visible: true });

    const rows = await page.$$eval('.download-row', (els) => els.map((row) => ({
      id: row.dataset.id,
      state: row.dataset.state,
      now: row.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow'),
      text: row.querySelector('[role="progressbar"]')?.getAttribute('aria-valuetext'),
      fill: row.querySelector('.download-fill')?.style.getPropertyValue('--download-pct'),
      label: row.querySelector('.download-state')?.textContent,
      pause: !row.querySelector('[data-act="pause"]')?.hidden,
      resume: !row.querySelector('[data-act="resume"]')?.hidden,
      remove: !row.querySelector('[data-act="remove"]')?.disabled,
    })));
    assert.equal(rows.length, 4);
    assert.deepEqual(rows[0], { id: '7', state: 'running', now: '55', text: '55 B / 100 B', fill: '55%', label: rows[0].label, pause: true, resume: false, remove: false });
    assert.match(rows[0].label, /55%/);
    assert.equal(rows[1].now, '100', 'a byte count past the file size is clamped to 100%');
    assert.equal(rows[2].now, '0');
    assert.equal(rows[2].fill, '0%');
    assert.equal(rows[2].text, '0 B / 925 MB');
    const titleFacts = await page.evaluate(() => {
      const section = document.querySelector('.vault-series');
      const group = section.querySelector('.vault-episode-group');
      return {
        key: section.dataset.key,
        short: section.querySelector('.vault-series-title').textContent,
        original: section.querySelector('.vault-original bdi').textContent,
        sourceTitle: group.querySelector('.vault-ep').dataset.title,
        groups: section.querySelectorAll('.vault-episode-group').length,
        qualities: [...group.querySelectorAll('.vault-ep-quality')].map(el => el.textContent),
        size: group.querySelector('.vault-ep-size').textContent,
        download: document.querySelector('[data-id="9"] .download-title').textContent,
        downloadOriginal: document.querySelector('[data-id="9"] .download-name').title,
        repeated: vaultDisplayTitle('Go Go Squid'),
      };
    });
    const originalAvatar = 'Avatar Aang The Last Airbender ATV Avatar Aang';
    assert.deepEqual(titleFacts, {
      key: 'original-avatar-key', short: 'Avatar Aang The Last Airbender',
      original: originalAvatar, sourceTitle: originalAvatar, groups: 1,
      qualities: ['576p', '720p'], size: '925 MB',
      download: 'Avatar Aang The Last Airbender S01E02',
      downloadOriginal: originalAvatar + ' S01E02', repeated: 'Go Go Squid',
    });
    assert.equal(rows[3]['state'], 'failed');
    assert.match(rows[3].label, /rate limited/);
    assert.ok(rows.every((r, i) => i === 2 || r.pause));
    assert.equal(rows[2].pause, true);

    // Live progress event updates bar, bytes, label and keeps focus.
    await page.focus('.download-row[data-id="7"] [data-act="pause"]');
    await page.evaluate(() => handleEvent('download', { id: 7, state: 'running', done: 75, total: 100 }));
    const live = await page.$eval('.download-row[data-id="7"]', (row) => ({
      now: row.querySelector('[role="progressbar"]').getAttribute('aria-valuenow'),
      text: row.querySelector('[role="progressbar"]').getAttribute('aria-valuetext'),
      fill: row.querySelector('.download-fill').style.getPropertyValue('--download-pct'),
      label: row.querySelector('.download-state').textContent,
      focused: document.activeElement === row.querySelector('[data-act="pause"]'),
    }));
    assert.equal(live.now, '75');
    assert.equal(live.text, '75 B / 100 B');
    assert.equal(live.fill, '75%');
    assert.match(live.label, /75%/);
    assert.equal(live.focused, true, 'a live update does not throw focus off Pause');
    await page.evaluate(async () => {
      window.focusBeforeSnapshot = document.activeElement;
      window.downloadStore[0].offset = 80;
      await refreshDownloads();
    });
    assert.equal(await page.evaluate(() => document.activeElement === window.focusBeforeSnapshot), true,
      'a snapshot keeps the same focused button rather than replacing it');
    assert.equal(await page.$eval('.download-row[data-id="7"] [role="progressbar"]',
      el => el.getAttribute('aria-valuetext')), '80 B / 100 B');

    await page.setViewport({ width: 360, height: 760 });
    await page.evaluate(() => { document.documentElement.dir = 'rtl'; });
    assert.equal(await page.$eval('#vault', el => el.scrollWidth <= el.clientWidth + 1), true,
      'Studio title and metadata stay inside a compact RTL panel');
    await page.evaluate(() => { document.documentElement.dir = 'ltr'; });
    await page.setViewport({ width: 1120, height: 780 });

    // An out-of-range live duration is clamped, not drawn past 100%.
    await page.evaluate(() => handleEvent('download', { id: 7, state: 'running', done: 250, total: 100 }));
    assert.equal(await page.$eval('.download-row[data-id="7"] [role="progressbar"]', el => el.getAttribute('aria-valuenow')), '100');

    // Done event marks it complete and hides Pause/Resume.
    await page.evaluate(() => handleEvent('download', { id: 7, state: 'done', done: 100, total: 100 }));
    const done = await page.$eval('.download-row[data-id="7"]', (row) => ({
      state: row.dataset.state,
      now: row.querySelector('[role="progressbar"]').getAttribute('aria-valuenow'),
      pause: !row.querySelector('[data-act="pause"]').hidden,
      remove: !row.querySelector('[data-act="remove"]').disabled,
    }));
    assert.deepEqual(done, { state: 'done', now: '100', pause: false, remove: true });

    // Pause posts the action for the exact row and repaints from the snapshot.
    page.once('dialog', d => d.accept());
    await page.click('.download-row[data-id="7"] [data-act="remove"]');
    await page.waitForFunction(() => window.downloadPosts.length === 1);
    assert.deepEqual(await page.evaluate(() => window.downloadPosts), [{ id: 7, action: 'remove' }]);

    // A new download event for a row not yet in the panel refreshes the list.
    await page.evaluate(() => {
      window.downloadStore = [];
      handleEvent('download', { id: 99, state: 'running', done: 1, total: 2 });
    });
    await page.waitForFunction(() => document.querySelector('#vault-downloads').textContent.includes('Nothing queued') ||
      document.querySelector('.download-row[data-id="99"]'));
    assert.deepEqual(errors, []);
    console.log('Download progress: clamped bars, live byte updates, completion, focused buttons and remove action passed.');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
