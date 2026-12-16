const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage']});
  try {
    const page = await browser.newPage();
    await page.goto(process.argv[2], {waitUntil: 'networkidle2'});
    await page.evaluate(() => {
      const rawFetch = window.fetch;
      const nativeTimeout = window.setTimeout;
      const fixture = window.searchFixture = {delay: false, debounce: null, held: {}, replies: [], around: []};
      const oldHit = {peer_key: 'user:2', msg_id: 710, title: 'Synthetic old chat', text: 'Previous query result', media_kind: 'photo'};
      const newHit = {peer_key: 'user:1', msg_id: 820, title: 'Synthetic current chat', text: 'Current query result', media_kind: 'photo'};
      window.setTimeout = (callback, delay, ...args) => {
        if (fixture.delay && delay === 180) {
          fixture.debounce = () => callback(...args);
          return nativeTimeout(() => {}, 0);
        }
        return nativeTimeout(callback, delay, ...args);
      };
      window.fetch = (url, init) => {
        const u = new URL(url, location.href);
        if (u.pathname === '/api/search') {
          const q = u.searchParams.get('q');
          const result = (hits) => {
            fixture.replies.push(q);
            return Response.json({hits});
          };
          if (q.startsWith('held')) return new Promise(resolve => { fixture.held[q] = () => resolve(result([oldHit])); });
          return Promise.resolve(result(q === 'zero' ? [] : q === 'old' ? [oldHit] :
            q === 'wrongscope' ? [oldHit, newHit] : [newHit]));
        }
        if (u.pathname === '/api/messages' && u.searchParams.has('around')) {
          fixture.around.push([u.searchParams.get('peer'), Number(u.searchParams.get('around'))]);
          return Promise.resolve(Response.json({messages: [], peers: {}}));
        }
        return rawFetch(url, init);
      };
      fixture.type = (value, pause) => {
        fixture.delay = pause;
        const input = document.querySelector('#palette-input');
        input.focus();
        input.value = value;
        input.dispatchEvent(new Event('input', {bubbles: true}));
      };
      fixture.flush = () => {
        fixture.delay = false;
        const cb = fixture.debounce;
        fixture.debounce = null;
        cb?.();
      };
    });
    const problems = [];
    const check = (condition, message) => { if (!condition) problems.push(message); };
    const open = () => page.evaluate(() => { closeOverlays(); openSearch(); });
    const type = (query, pause = false) => page.evaluate((q, p) => window.searchFixture.type(q, p), query, pause);
    const resultID = () => page.$$eval('#palette-results .hit', rows => rows.map(r => Number(r.dataset.message)));
    const noNavigation = () => page.evaluate(() => !document.querySelector('#overlay').hidden && window.searchFixture.around.length === 0);
    const statusText = () => page.$eval('#palette-results', box => box.textContent.trim());

    for (const activation of ['click', 'Enter']) {
      await open();
      await type('old');
      await page.waitForSelector('#palette-results [data-message="710"]');
      await type('fresh', true); // hold the real debounce so the race is deterministic
      await page.click('#palette-filters [data-filter="photo"]');
      check((await resultID()).length === 0, `chip resurrected the previous query during the debounce (${activation})`);
      check(/Searching cached messages/.test(await statusText()), 'pending search did not say what is happening');
      check(await page.evaluate(() => document.activeElement.dataset.filter === 'photo'),
        'focus did not stay on the chip after its redraw');
      const stale = await page.$('#palette-results [data-message="710"]');
      if (stale && activation === 'click') await stale.click();
      if (stale && activation === 'Enter') {
        await stale.focus();
        await page.keyboard.press('Enter');
      }
      check(await noNavigation(), `a previous-query result opened the wrong chat via ${activation}`);
      await page.evaluate(() => { window.searchFixture.around = []; window.searchFixture.flush(); });
    }

    await open();
    await type('zero');
    await page.waitForFunction(() => window.searchFixture.replies.includes('zero'));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    check((await statusText()) === 'Nothing cached matches that.', 'a genuine zero-hit query left the result area blank');
    await page.click('#palette-filters [data-filter="photo"]');
    check((await statusText()) === 'Nothing cached matches that.', 'zero real matches were mistaken for a filter-only empty result');

    await open();
    await type('held-first');
    await page.waitForFunction(() => !!window.searchFixture.held['held-first']);
    await type('fresh');
    await page.waitForSelector('#palette-results [data-message="820"]');
    await page.evaluate(() => window.searchFixture.held['held-first']());
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    check(JSON.stringify(await resultID()) === '[820]', 'an out-of-order reply replaced the current query results');
    await page.focus('#palette-input');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.searchFixture.around.length === 1, {timeout: 3500});
    check(JSON.stringify(await page.evaluate(() => window.searchFixture.around)) === '[["user:1",820]]',
      'the current keyboard hit did not open its exact peer and message');

    await page.evaluate(() => {
      window.searchFixture.around = [];
      closeOverlays();
      openSearch('user:1');
    });
    await type('wrongscope');
    await page.waitForSelector('#palette-results [data-message="820"]');
    check(JSON.stringify(await resultID()) === '[820]', 'a scoped reply drew a different peer');
    await page.evaluate(() => {
      accountView.snapshot = {...accountView.snapshot, active: 'other-fixture', scope: 'z'.repeat(32)};
    });
    await page.focus('#palette-results [data-message="820"]');
    await page.keyboard.press('Enter');
    check(await noNavigation(), 'a focused result from a retired account scope still opened a chat');
    await type('held-account');
    await page.waitForFunction(() => !!window.searchFixture.held['held-account']);
    await page.evaluate(() => {
      accountView.snapshot = {...accountView.snapshot, active: 'third-fixture', scope: 'y'.repeat(32)};
      window.searchFixture.held['held-account']();
    });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    check((await resultID()).length === 0, 'a pending reply repainted after the account scope retired');

    assert.deepEqual(problems, []);
    console.log('PASS pending chips, zero hits, out-of-order replies, current keyboard navigation, peer isolation and retired account scope');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
