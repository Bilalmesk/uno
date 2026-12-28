// The channels screen: every channel in the account, what its index holds, and
// whether a scan ever finished for it.
//
// Three things are asserted beyond "it renders". A channel with no scan says so
// in words rather than showing a zero date. A failed read is named as a failure
// and never falls back to the empty list, because "no channels" is a claim about
// the account and a failed fetch is not evidence for it. And in Arabic the
// sentences come from the table, so the panel is not half English.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const url = process.argv[2] || 'http://127.0.0.1:8908/#peer=user:1';

const channel = (over) => ({
  peer_key: 'channel:1', title: 'Cinema', username: 'cinema',
  indexed_posts: 12, indexed_variants: 18, known_bytes: 4 * 1024 ** 3,
  unknown_size_variants: 2, scan_completed: true, scanned_at: 1798460000, ...over,
});
const SCANNED = channel({});
const PARTIAL = channel({
  peer_key: 'channel:2', title: 'Half scanned', username: '', indexed_posts: 3,
  indexed_variants: 3, known_bytes: 2048, unknown_size_variants: 0, scan_completed: false, scanned_at: 0,
});
const NEVER = channel({
  peer_key: 'chat:3', title: 'Quiet group', username: '', indexed_posts: 0,
  indexed_variants: 0, known_bytes: 0, unknown_size_variants: 0, scan_completed: false, scanned_at: 0,
});

async function usePage(browser, lang, test) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  try {
    await page.setViewport({ width: lang === 'ar' ? 380 : 1120, height: 760 });
    await page.evaluateOnNewDocument((lang) => {
      localStorage.setItem('uno-lang', lang);
      const fetchOriginal = window.fetch.bind(window);
      const requests = window.fixtureChannels = [];
      window.vaultPeers = [];
      window.fetch = (input, options) => {
        const u = new URL(typeof input === 'string' ? input : input.url, location.origin);
        if (u.pathname === '/api/vault/channels') {
          return new Promise((resolve) => {
            requests.push({ finish: (body, status = 200) => resolve(Response.json(body, { status })) });
          });
        }
        if (u.pathname === '/api/vault') window.vaultPeers.push(u.searchParams.get('peer'));
        return fetchOriginal(input, options);
      };
    }, lang);
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');
    await test(page);
    assert.deepEqual(errors, [], 'no browser script errors');
  } finally {
    await page.close();
  }
}

const openList = async (page) => {
  await page.click('#btn-vault');
  await page.waitForSelector('#vault-channels-open', { visible: true });
  await page.click('#vault-channels-open');
  await page.waitForFunction(() => !document.querySelector('#vault-channels').hidden);
};
const requestCount = (page) => page.evaluate(() => window.fixtureChannels.length);
const waitRequest = (page, n) => page.waitForFunction((n) => window.fixtureChannels.length === n, {}, n);
const finish = (page, n, body, status) => page.evaluate(({ n, body, status }) => {
  window.fixtureChannels[n].finish(body, status);
}, { n, body, status });
const rows = (page) => page.$$eval('.vault-channel', (nodes) => nodes.map((node) => ({
  peer: node.dataset.peer,
  title: node.querySelector('.vault-channel-title').textContent,
  counts: node.querySelector('.vault-channel-counts').textContent,
  scan: node.querySelector('.vault-channel-scan').textContent,
})));
const text = (page, selector) => page.$eval(selector, (node) => node.textContent);
const waitText = (page, selector, expected) => page.waitForFunction(
  (selector, expected) => document.querySelector(selector).textContent === expected, {}, selector, expected);

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    args: ['--no-sandbox'], headless: true,
  });
  try {
    // ---- English: the list, the two scan states, and opening one channel
    await usePage(browser, 'en', async (page) => {
      await openList(page);
      await waitRequest(page, 1);
      assert.equal(await text(page, '#vault-channels-title'), 'All channels');
      assert.equal(await text(page, '#vault-channels-sub'), 'Reading the channel list…',
        'the list says it is reading before the answer arrives');
      assert.deepEqual(await rows(page), [], 'no row is drawn from a pending read');

      await finish(page, 0, { channels: [SCANNED, PARTIAL, NEVER] });
      await page.waitForFunction(() => document.querySelectorAll('.vault-channel').length === 3);
      const list = await rows(page);
      assert.deepEqual(list.map((row) => row.title), ['Cinema', 'Half scanned', 'Quiet group']);
      assert.deepEqual(list.map((row) => row.peer), ['channel:1', 'channel:2', 'chat:3']);

      assert.match(list[0].scan, /^Last scan finished /, 'a finished scan carries its date');
      assert.match(list[0].counts, /12/, 'the post count is on the row');
      assert.match(list[0].counts, /18/, 'the variant count is on the row');
      assert.match(list[0].counts, /GB/, 'the known size is on the row');

      assert.equal(list[1].scan, 'Showing indexed posts before a scan has finished.');
      assert.equal(list[2].scan, 'No scan has finished for this channel yet.',
        'a channel that was never scanned says so in words');
      assert.doesNotMatch(list[2].scan, /\d{4}/, 'and never prints a zero scan date');

      // Opening a row is the same series view the chat header opens.
      await page.click('.vault-channel[data-peer="chat:3"]');
      await page.waitForFunction(() => document.querySelector('#vault-channels').hidden);
      await page.waitForFunction(() => window.vaultPeers.includes('chat:3'));
    });

    // ---- English: a failed read is a failure, not an empty account
    await usePage(browser, 'en', async (page) => {
      await openList(page);
      await waitRequest(page, 1);
      await finish(page, 0, { error: 'no' }, 500);
      await waitText(page, '#vault-channels-sub', 'Uno could not read the Vault channels.');
      const body = await page.$eval('#vault-channels-body', (node) => node.textContent);
      assert.match(body, /not the same as an account with no channels/);
      assert.doesNotMatch(body, /No channels are in this account yet\./,
        'a failed read must never be shown as an account with no channels');
      assert.deepEqual(await rows(page), []);

      // Retry is the way back, and it asks again rather than reusing the failure.
      await page.click('#vault-channels-retry');
      await waitRequest(page, 2);
      assert.equal(await text(page, '#vault-channels-sub'), 'Reading the channel list…');
      await finish(page, 1, { channels: [] });
      await waitText(page, '#vault-channels-sub', 'Every channel in this account and what its index holds.');
      const empty = await page.$eval('#vault-channels-body', (node) => node.textContent);
      assert.match(empty, /No channels are in this account yet\./);
    });

    // ---- Arabic: the same screen, with no English sentence in it
    await usePage(browser, 'ar', async (page) => {
      await openList(page);
      await waitRequest(page, 1);
      await finish(page, 0, { channels: [SCANNED, NEVER] });
      await page.waitForFunction(() => document.querySelectorAll('.vault-channel').length === 2);
      const list = await rows(page);
      const arabic = /[\u0600-\u06FF]/;
      assert.match(await text(page, '#vault-channels-title'), arabic, 'the screen title is translated');
      for (const row of list) {
        assert.match(row.scan, arabic, `scan state for ${row.peer} is translated: ${row.scan}`);
        assert.match(row.counts, arabic, `counts line for ${row.peer} is translated: ${row.counts}`);
      }
      assert.doesNotMatch(list.map((row) => row.scan).join(' '), /No scan has finished|Last scan finished|Showing indexed posts/,
        'no English scan sentence survives in an Arabic window');
      const body = await page.$eval('#vault-channels-body', (node) => node.textContent);
      assert.doesNotMatch(body, /\b(channels|posts|variants|finished)\b/i,
        'no English word from the new strings survives in an Arabic window');
    });
  } finally {
    await browser.close();
  }
  console.log('vault channels: ok');
})().catch((err) => { console.error(err); process.exit(1); });
