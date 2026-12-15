const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const url = process.argv[2] || 'http://127.0.0.1:8908/#peer=user:1';
(async () => {
  const b = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    args: ['--no-sandbox'], headless: true, defaultViewport: { width: 1200, height: 900 },
  });
  const errors = [];
  let search = [], saved = [], configured = false, match = null;
  try {
    const p = await b.newPage();
    p.on('pageerror', e => errors.push(e.message));
    await p.setRequestInterception(true);
    p.on('request', async req => {
      const u = new URL(req.url());
      const send = (value, status = 200) => req.respond({status, contentType: 'application/json', body: JSON.stringify(value)});
      if (u.pathname === '/api/vault/tmdb') {
        if (req.method() === 'PUT') { configured = true; saved.push(JSON.parse(req.postData())); }
        if (req.method() === 'DELETE') configured = false;
        return send({ configured });
      }
      if (u.pathname === '/api/vault/tmdb/search') {
        if (!configured) return send({ error:'Add an optional TMDB credential in Settings first.' }, 409);
        search.push(JSON.parse(req.postData()));
        return send({ results:[{id:234,title:'The Sniffer',year:2013,overview:'<b>Text only</b>'}] });
      }
      if (u.pathname === '/api/vault/match') {
        match = { ...JSON.parse(req.postData()), confirmed:true };
        return send({match});
      }
      if (u.pathname === '/api/vault' && match) {
        return send({ series:[{key:match.series_key,title:match.title,match,seasons:[{season:1}]}] });
      }
      return req.continue();
    });
    await p.goto(url, {waitUntil:'networkidle2'});
    await p.waitForSelector('.msg');
    await p.click('#btn-settings');
    await p.click('#settings-tab-vault');
    await p.waitForFunction(() => document.querySelector('#tmdb-settings-status').textContent.includes('No credential'));
    await p.type('#tmdb-credential', 'header.payload.signature');
    await p.click('#tmdb-save');
    await p.waitForFunction(() => document.querySelector('#tmdb-settings-status').textContent.includes('saved on this device'));
    assert.equal(await p.$eval('#tmdb-credential', el => el.value), '');
    assert.deepEqual(saved, [{ credential:'header.payload.signature' }]);
    await p.click('#settings-close');
    await p.click('#btn-vault');
    await p.waitForSelector('.vault-tmdb-open');
    await p.click('.vault-tmdb-open');
    assert.equal(search.length, 0);
    await p.click('.tmdb-submit');
    await p.waitForSelector('.tmdb-matches button');
    assert.equal(search.length, 1);
    assert.deepEqual(Object.keys(search[0]).sort(), ['kind', 'language', 'query']);
    assert.equal(search[0].kind, 'tv');
    assert.equal(await p.$eval('.tmdb-matches p', el => el.textContent), '<b>Text only</b>');
    assert.equal(await p.$('.tmdb-matches b'), null);
    assert.equal(match, null);
    await p.click('.tmdb-matches button');
    await p.waitForSelector('.vault-match');
    assert.equal(match.tmdb_id, 234);
    await p.evaluate(() => closeVault());
    await p.click('#btn-settings');
    await p.click('#settings-tab-vault');
    await p.waitForFunction(() => !document.querySelector('#tmdb-remove').disabled);
    await p.click('#tmdb-remove');
    await p.waitForFunction(() => document.querySelector('#tmdb-settings-status').textContent.includes('No credential'));
    assert.equal(configured, false);
    assert.deepEqual(errors, []);
    console.log('TMDB settings, explicit search and match confirmation passed');
  } finally { await b.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
