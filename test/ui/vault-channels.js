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
// A scan that started and stopped: it has a watermark and no completion, which
// is a different state from a channel nobody ever scanned (NEVER, below). The
// totals line counts both as "without a finished scan" and must never call the
// mid-scan one never scanned.
const PARTIAL = channel({
  peer_key: 'channel:2', title: 'Half scanned', username: '', indexed_posts: 3,
  indexed_variants: 3, known_bytes: 2048, unknown_size_variants: 0, scan_completed: false, scanned_at: 1798300000,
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

      // The list in one line: the same rows added up, in the same units. 12 + 3
      // + 0 posts, 18 + 3 + 0 variants, 4 GB + 2 kB of known size, and two of the
      // three channels never scanned. It is arithmetic over the rows on screen,
      // so it cannot say anything they do not.
      // Three scan states in the fixture: one finished (SCANNED), one started
      // and stopped (PARTIAL), one never scanned (NEVER). The total counts the
      // two without a finished scan and says exactly that; the rows below tell
      // the two apart in their own words. Asserting the aggregate alone would
      // let the label drift from the predicate, so the two unfinished states are
      // asserted separately as well.
      assert.equal(await text(page, '#vault-channels-total'),
        'Total: 15 indexed posts, 21 variants, 4 GB of known size. 2 of 3 without a finished scan.',
        'the totals add up the rows and say what they count');
      assert.equal(list[1].scan, 'Showing indexed posts before a scan has finished.',
        'a scan that started and stopped is not called never scanned');
      assert.equal(list[2].scan, 'No scan has finished for this channel yet.',
        'and the channel nobody scanned says its own thing');
      assert.equal(list[2].counts, 'Indexed: 0 posts, 0 variants, 0 bytes.',
        'a channel holding nothing is counted in bytes, not "0 byte"');

      assert.equal(list[1].scan, 'Showing indexed posts before a scan has finished.');
      assert.equal(list[2].scan, 'No scan has finished for this channel yet.',
        'a channel that was never scanned says so in words');
      assert.doesNotMatch(list[2].scan, /\d{4}/, 'and never prints a zero scan date');

      // Opening a row is the same series view the chat header opens.
      await page.click('.vault-channel[data-peer="chat:3"]');
      await page.waitForFunction(() => document.querySelector('#vault-channels').hidden);
      await page.waitForFunction(() => window.vaultPeers.includes('chat:3'));
    });

    // ---- English: a partial answer says what its total covers
    // One row in the answer is not the shape the route promises. It is dropped
    // rather than drawn, and the total must then say that it covers the rows on
    // screen instead of claiming to total the account. A total computed over a
    // wider set than the rows beside it is the one thing this screen cannot do:
    // the reader has no way to tell which of the two is lying.
    await usePage(browser, 'en', async (page) => {
      await openList(page);
      await waitRequest(page, 1);
      const malformed = { peer_key: 'channel:9', title: 'Broken', indexed_posts: 'many' };
      await finish(page, 0, { channels: [SCANNED, malformed, PARTIAL] });
      await page.waitForFunction(() => document.querySelectorAll('.vault-channel').length === 2);
      const list = await rows(page);
      assert.deepEqual(list.map((row) => row.peer), ['channel:1', 'channel:2'],
        'the unreadable row is not drawn');
      const total = await text(page, '#vault-channels-total');
      assert.match(total, /^Total: 15 indexed posts, 21 variants, 4 GB of known size\./,
        'the total is the sum of the rows that were drawn, not of the answer');
      assert.match(total, /This total covers the rows shown; 1 could not be read\./,
        'and it says which rows it covers');
      assert.doesNotMatch(total, /Every channel has been scanned/,
        'a partial list cannot claim every channel was scanned');
    });

    // ---- English: a failed read is a failure, not an empty account
    await usePage(browser, 'en', async (page) => {
      await openList(page);
      await waitRequest(page, 1);
      await finish(page, 0, { error: 'no' }, 500);
      await page.waitForSelector('#vault-channels-retry', { visible: true });
      assert.equal(await text(page, '#vault-channels-sub'), 'The channel list is not available right now.',
        'an unreadable list is named as a state, not as Uno failing at a read');
      const body = await page.$eval('#vault-channels-body', (node) => node.textContent);
      assert.match(body, /Try again in a moment/);
      assert.doesNotMatch(body, /No channels are in your chat list or the Vault index yet\./,
        'a failed read must never be shown as an account with no channels');
      assert.deepEqual(await rows(page), []);
      assert.equal(await page.$eval('#vault-channels-total', (node) => node.hidden), true,
        'and a list that was never read has no totals to show');

      // Retry is the way back, and it asks again rather than reusing the failure.
      await page.click('#vault-channels-retry');
      await waitRequest(page, 2);
      assert.equal(await text(page, '#vault-channels-sub'), 'Reading the channel list…');
      await finish(page, 1, { channels: [] });
      await waitText(page, '#vault-channels-sub', 'Every channel in your chat list, plus channels the Vault has already indexed.');
      const empty = await page.$eval('#vault-channels-body', (node) => node.textContent);
      assert.match(empty, /No channels are in your chat list or the Vault index yet\./);
    });

    // ---- English: the four things this screen was held on
    await usePage(browser, 'en', async (page) => {
      // The overlay belongs to the series view: closing that retires this too,
      // so a list cannot outlive the screen it was opened from.
      await openList(page);
      await waitRequest(page, 1);
      await finish(page, 0, { channels: [SCANNED] });
      await page.waitForFunction(() => document.querySelectorAll('.vault-channel').length === 1);
      assert.equal(await text(page, '#vault-channels-sub'),
        'Every channel in your chat list, plus channels the Vault has already indexed.',
        'the subtitle says what the query actually returns');
      // The list sits over the series view, so the gesture that retires the view
      // from underneath it is opening another chat: closeVault() runs while the
      // list is still up, and the list has to go with it.
      await page.click('.row[data-peer]:not([data-peer="user:1"])');
      await page.waitForFunction(() => document.querySelector('#vault').hidden);
      assert.equal(await page.$eval('#vault-channels', (node) => node.hidden), true,
        'opening another chat retires the channel list with the series view');
      assert.deepEqual(await rows(page), [],
        'and the previous account\'s rows are gone from the document, not merely hidden');
      assert.equal(await text(page, '#vault-channels-total'), '',
        'and the totals leave with them, for the same reason');

      // A reply held across a close belongs to no screen: it paints nothing, and
      // the read that replaced it is the only one that draws.
      await openList(page);
      await waitRequest(page, 2);
      await page.click('#vault-channels-close');
      await page.waitForFunction(() => document.querySelector('#vault-channels').hidden);
      await page.click('#vault-channels-open');
      await waitRequest(page, 3);
      await finish(page, 1, { channels: [SCANNED, PARTIAL, NEVER] });
      await waitText(page, '#vault-channels-sub', 'Reading the channel list…');
      assert.deepEqual(await rows(page), [], 'a reply from before the reopen paints nothing');
      await finish(page, 2, { channels: [SCANNED] });
      await page.waitForFunction(() => document.querySelectorAll('.vault-channel').length === 1);

      // A row is a fact about the list it was drawn from: once that list is
      // retired, a click on it opens nothing.
      const row = await page.$('.vault-channel');
      await page.click('#vault-channels-close');
      await page.waitForFunction(() => document.querySelector('#vault-channels').hidden);
      const opened = await page.evaluate(() => window.vaultPeers.length);
      await page.evaluate((node) => node.click(), row);
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.equal(await page.evaluate(() => window.vaultPeers.length), opened,
        'a row click after the list was retired opens no channel');

      // A malformed row is a broken reply, not a channel with a strange date:
      // it must never render NaN or 1970, and it fails the read instead. The
      // series view is still open underneath, so this is its own button.
      await page.click('#vault-channels-open');
      await waitRequest(page, 4);
      // One unreadable row among readable ones is a shape the page and the core
      // disagree about, which is ours and not something he did: the row is not
      // drawn and the rest of the list stays usable. What the reader is told is
      // that the total covers the rows he can see, because a total computed over
      // the answer and drawn beside the rows is a disagreement he cannot
      // resolve. A row drawn from it would say "Invalid Date" or print 1970.
      const logs = [];
      page.on('console', (message) => logs.push(message.text()));
      await finish(page, 3, { channels: [SCANNED, { ...SCANNED, peer_key: 'channel:9', scanned_at: 'yesterday' }] });
      // Wait for the reply to have been applied - the subtitle only appears once
      // the list exists - rather than for the row count this test expects: a
      // wait on the expected count turns a wrong answer into a timeout, and a
      // timeout says nothing about which row was drawn.
      await waitText(page, '#vault-channels-sub', 'Every channel in your chat list, plus channels the Vault has already indexed.');
      const broken = await page.$eval('#vault-channels-body', (node) => node.textContent);
      assert.doesNotMatch(broken, /NaN|1970|Invalid Date/, 'a malformed row is not formatted');
      assert.deepEqual((await rows(page)).map((row) => row.peer), ['channel:1'],
        'the readable row is drawn and the unreadable one is not');
      // The decision, asserted in the positive direction: the totals line says
      // which rows it covers, so it cannot read as a total of the account, and
      // the drop is logged so it stays diagnosable.
      const panel = await page.$eval('#vault-channels', (node) => node.textContent);
      assert.match(panel, /This total covers the rows shown; 1 could not be read\./,
        'the total says it covers the rows on screen');
      assert.doesNotMatch(panel, /\d+ channels shown/,
        'the sentence never puts a plural next to a count, which is how "1 channels" gets written');
      assert.doesNotMatch(panel, /Every channel has been scanned/,
        'a partial list never claims every channel was scanned');
      assert.ok(logs.some((line) => /dropped unreadable rows/.test(line)),
        'and the drop is logged rather than silent');

      // The malformed shapes found in review, each of which used to render as a
      // fact or take the screen down: an out-of-range scan date threw a
      // RangeError from the formatter and left a heading over an empty body with
      // no Retry; a count past the safe-integer range was drawn as a count; and
      // a peer key that is not a kind and a whole decimal id was drawn in a list
      // that claims to be channels and groups.
      //
      // The peer keys are the whole shape, not one example: the kind must be
      // channel or chat, the id must be digits, and the key must end after them.
      // A validator that only rejected a `user:` kind and an empty suffix
      // accepted every form below.
      for (const [name, bad] of [
        ['out-of-range scan date', { ...SCANNED, peer_key: 'channel:8', scanned_at: 8640000000001 }],
        ['unsafe count', { ...SCANNED, peer_key: 'channel:7', indexed_posts: 9007199254740992 }],
        ['user peer in a channel list', { ...SCANNED, peer_key: 'user:7' }],
        ['empty suffix', { ...SCANNED, peer_key: 'channel:' }],
        ['channel id that is not a number', { ...SCANNED, peer_key: 'channel:not-a-number' }],
        ['chat id that is not a number', { ...SCANNED, peer_key: 'chat:abc' }],
        ['two ids in one key', { ...SCANNED, peer_key: 'channel:12:34' }],
        ['trailing space after the id', { ...SCANNED, peer_key: 'channel:1 ' }],
      ]) {
        const before = await requestCount(page);
        await page.click('#vault-channels-close');
        await page.click('#vault-channels-open');
        await waitRequest(page, before + 1);
        await finish(page, before, { channels: [SCANNED, bad] });
        await waitText(page, '#vault-channels-sub', 'Every channel in your chat list, plus channels the Vault has already indexed.');
        assert.deepEqual((await rows(page)).map((row) => row.peer), ['channel:1'],
          `${name}: the readable row is drawn and the malformed one is not`);
        const shown = await page.$eval('#vault-channels-body', (node) => node.textContent);
        assert.doesNotMatch(shown, /NaN|1970|Invalid Date/, `${name}: nothing is formatted from it`);
      }

      // A reply where nothing at all can be read is the case worth telling him
      // about, and a finished scan dated zero is one of the shapes that gets
      // there: it is refused rather than printed as 1970.
      const beforeZero = await requestCount(page);
      await page.click('#vault-channels-close');
      await page.click('#vault-channels-open');
      await waitRequest(page, beforeZero + 1);
      await finish(page, beforeZero, { channels: [{ ...SCANNED, scan_completed: true, scanned_at: 0 }] });
      await page.waitForSelector('#vault-channels-retry', { visible: true });
      assert.equal(await text(page, '#vault-channels-sub'), 'The channel list is not available right now.');
      const zeroed = await page.$eval('#vault-channels-body', (node) => node.textContent);
      assert.doesNotMatch(zeroed, /1970/, 'a finished scan dated zero is never printed');
    });

    // ---- English: a core failure takes the overlay with it
    await usePage(browser, 'en', async (page) => {
      await openList(page);
      await waitRequest(page, 1);
      await finish(page, 0, { channels: [SCANNED, PARTIAL] });
      await page.waitForFunction(() => document.querySelectorAll('.vault-channel').length === 2);
      // The overlay lives outside #app, so hiding the app does not hide it: the
      // boot-failure path has to retire it, or the previous account's channel
      // list sits over the boot error.
      await page.evaluate(() => bootFailed(new Error('the core stopped')));
      assert.equal(await page.$eval('#vault-channels', (node) => node.hidden), true,
        'a core failure retires the channel list');
      assert.deepEqual(await rows(page), [],
        'and takes the account\'s rows out of the document with it');
      assert.equal(await page.$eval('#app', (node) => node.hidden), true, 'and the app is hidden');
      assert.equal(await page.$eval('#boot', (node) => node.hidden), false, 'and the boot error shows');
    });

    // ---- English: a render that throws still leaves a way out
    await usePage(browser, 'en', async (page) => {
      await openList(page);
      await waitRequest(page, 1);
      // A row that passes validation and then throws while being drawn: the
      // formatter is the real one this happened to, so this proves the guard
      // around the paint rather than around the filter.
      await page.evaluate(() => {
        // The formatter is what really threw when the scan time was out of range,
        // so this makes the same function throw rather than inventing a fault.
        window.vaultChannelDate = () => { throw new RangeError('Invalid time value'); };
      });
      await finish(page, 0, { channels: [SCANNED] });
      await page.waitForSelector('#vault-channels-retry', { visible: true });
      assert.equal(await text(page, '#vault-channels-sub'), 'The channel list is not available right now.',
        'a render that throws lands on the state that has a way out');
      assert.deepEqual(await rows(page), [], 'and draws nothing from the row it could not paint');
    });

    // ---- English: offline is a state, not a failure of ours
    await usePage(browser, 'en', async (page) => {
      await page.evaluateOnNewDocument(() => {
        Object.defineProperty(navigator, 'onLine', { get: () => false, configurable: true });
      });
      await page.reload({ waitUntil: 'networkidle2' });
      await page.waitForSelector('.msg');
      await openList(page);
      await waitRequest(page, 1);
      await finish(page, 0, { error: 'no' }, 500);
      await page.waitForSelector('#vault-channels-retry', { visible: true });
      assert.equal(await text(page, '#vault-channels-sub'), 'You are not connected.',
        'offline says it is offline rather than reporting a failed read');
      const body = await page.$eval('#vault-channels-body', (node) => node.textContent);
      assert.match(body, /read when the connection returns/,
        'offline says when the list will be read, not that Uno failed');
      assert.doesNotMatch(body, /not available right now|could not read/,
        'offline does not borrow the unavailable-read sentence');

      // The offline sentence promises the list will be read when the connection
      // returns, so the connection returning has to do exactly that.
      await page.evaluate(() => {
        Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true });
        window.dispatchEvent(new Event('online'));
      });
      // Bounded, then asserted: waiting on the count alone would turn "it never
      // read again" into a timeout instead of a sentence that says what broke.
      await page.waitForFunction(() => window.fixtureChannels.length === 2, { timeout: 3000 }).catch(() => {});
      assert.equal(await requestCount(page), 2, 'coming back online reads the list again without a tap');
      await finish(page, 1, { channels: [SCANNED] });
      await page.waitForFunction(() => document.querySelectorAll('.vault-channel').length === 1);
      assert.equal(await text(page, '#vault-channels-sub'),
        'Every channel in your chat list, plus channels the Vault has already indexed.',
        'coming back online reads the list again without a tap');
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
      assert.match(await text(page, '#vault-channels-total'), arabic,
        'the totals line is translated');
      const body = await page.$eval('#vault-channels-body', (node) => node.textContent);
      assert.doesNotMatch(body, /\b(channels|posts|variants|finished)\b/i,
        'no English word from the new strings survives in an Arabic window');
    });
    // ---- Arabic: the partial coverage sentence is translated, and it carries
    // the dropped count and nothing else
    // The English partial case proves the sentence exists; it cannot prove the
    // new string is in the table. Two rows shown and one dropped means the line
    // interpolates exactly one number, so this asserts that number is the
    // dropped one and that the count of shown rows never appears - which is the
    // directional check, and the reason the sentence was written with one count
    // instead of two.
    await usePage(browser, 'ar', async (page) => {
      await openList(page);
      await waitRequest(page, 1);
      const malformed = { peer_key: 'channel:9', title: 'Broken', indexed_posts: 'many' };
      await finish(page, 0, { channels: [SCANNED, malformed, PARTIAL] });
      await page.waitForFunction(() => document.querySelectorAll('.vault-channel').length === 2);
      const total = await text(page, '#vault-channels-total');
      const arabic = /[\u0600-\u06FF]/;
      assert.match(total, arabic, 'the partial coverage sentence is translated');
      assert.match(total, /تعذّرت قراءة/, 'and it is the new sentence, not the complete-list one');
      const digits = await page.evaluate(() => ({
        dropped: new Intl.NumberFormat(document.documentElement.lang || 'ar').format(1),
        shown: new Intl.NumberFormat(document.documentElement.lang || 'ar').format(2),
      }));
      // The scan sentence on the same line legitimately carries both counts, so
      // the coverage sentence is cut out of it before the direction is checked:
      // what must be there is the dropped count, and what must not is the count
      // of rows shown.
      const coverage = total.slice(total.indexOf('تعذّرت قراءة'));
      assert.ok(coverage.includes(digits.dropped), `the coverage sentence carries the dropped count: ${total}`);
      // The count is isolated the way the neighbouring totals strings isolate
      // theirs, and that is asserted rather than assumed: a numeral that is
      // present but unisolated renders in the wrong order for an Arabic reader,
      // which is the failure the isolate exists to prevent.
      assert.ok(coverage.includes('\u2066' + digits.dropped + '\u2069'),
        `the dropped count is bidi-isolated: ${JSON.stringify(coverage)}`);
      assert.ok(!coverage.includes(digits.shown),
        `and never the count of rows shown, which would be the other direction: ${total}`);
    });
  } finally {
    await browser.close();
  }
  console.log('vault channels: ok');
})().catch((err) => { console.error(err); process.exit(1); });
