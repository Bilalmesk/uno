// The local search asks the core once, and asks a second time only when the
// failure was the server's own - a 5xx or a network error. A 4xx is the
// question being wrong and is not asked again. After the last failure the
// panel says where it stands and no toast is raised.
//
// The three cases are counted at the network, not read off the code: the page's
// own fetch is replaced with one that answers /api/search as the case needs and
// records every ask.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const url = process.argv[2] || 'http://127.0.0.1:8907/#peer=user:1';
const QUIET = 'The local search could not answer.';

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'], defaultViewport: { width: 1280, height: 800 },
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForFunction(() => state.status?.state === 'ready');
    await page.waitForSelector('#messages .msg[data-id="405"] .body');

    // answer is a list of replies for /api/search, used in order; anything past
    // the end answers with a hit, so a case that asks one time too many is
    // visible as an extra entry in asks rather than as a hang.
    const search = async (query, answer) => {
      await page.evaluate((replies) => {
        window.__asks = [];
        window.__toasts = [];
        if (!window.__realFetch) {
          window.__realFetch = window.fetch;
          window.__realToast = window.toast;
        }
        window.toast = (text, bad) => { window.__toasts.push({ text, bad: !!bad }); };
        let index = 0;
        window.fetch = (target, init) => {
          const at = new URL(target, location.href);
          if (at.pathname !== '/api/search') return window.__realFetch(target, init);
          window.__asks.push({ q: at.searchParams.get('q'), peer: at.searchParams.get('peer') });
          const reply = replies[Math.min(index++, replies.length - 1)];
          return Promise.resolve(Response.json(reply.body, { status: reply.status }));
        };
      }, answer);
      await page.evaluate(() => { if (document.querySelector('#overlay').hidden) openSearch(); });
      await page.click('#palette-input', { clickCount: 3 });
      await page.keyboard.press('Backspace');
      await page.type('#palette-input', query);
      // The panel is debounced, so the ask comes after the typing stops. Wait
      // for the ask itself rather than for anything in the box: an empty-state
      // child is drawn before the query is even sent.
      await page.waitForFunction(() => window.__asks.length > 0, { timeout: 8000 });
      // Then let a retry, and the paint that follows it, land.
      await new Promise((r) => setTimeout(r, 500));
      return page.evaluate(() => ({
        asks: window.__asks,
        toasts: window.__toasts,
        text: (document.querySelector('#palette-results')?.textContent || '').trim(),
        hits: [...document.querySelectorAll('#palette-results .hit')].map((el) => el.dataset.message),
      }));
    };

    // 1. The store fails twice: asked twice, and the panel says so quietly.
    const failed = await search('login', [
      { status: 500, body: { error: 'could not read the message store' } },
      { status: 500, body: { error: 'could not read the message store' } },
    ]);
    assert.equal(failed.asks.length, 2, `a store failure is asked exactly twice: ${JSON.stringify(failed.asks)}`);
    assert.equal(failed.text, QUIET, `the panel says the search did not answer: ${JSON.stringify(failed.text)}`);
    assert.deepEqual(failed.toasts, [], 'a store failure raises no toast');
    assert.deepEqual(failed.hits, [], 'a failed search draws no hits');

    // 2. The question is wrong: asked once, never repeated.
    const rejected = await search('old', [{ status: 400, body: { error: 'bad query' } }]);
    assert.equal(rejected.asks.length, 1, `a 4xx is asked once and not repeated: ${JSON.stringify(rejected.asks)}`);
    assert.equal(rejected.text, QUIET, 'the panel says the search did not answer');
    assert.deepEqual(rejected.toasts, [], 'a 4xx raises no toast either');

    // 3. The store was busy for a moment: the retry answers, and the reader
    //    gets the hits with no line about a failure they never saw.
    const recovered = await search('login', [
      { status: 500, body: { error: 'could not read the message store' } },
      { status: 200, body: { hits: [{ peer_key: 'user:1', msg_id: 404, text: 'loads 50 at a time when I scroll up' }] } },
    ]);
    assert.equal(recovered.asks.length, 2, `the retry is what answered: ${JSON.stringify(recovered.asks)}`);
    assert.deepEqual(recovered.hits, ['404'], `the hit is drawn: ${JSON.stringify(recovered.hits)}`);
    assert.ok(!recovered.text.includes(QUIET), `no failure line after a recovered retry: ${JSON.stringify(recovered.text)}`);
    assert.deepEqual(recovered.toasts, [], 'a recovered retry raises no toast');

    // 4. A search that found nothing keeps its own sentence: it is a statement
    //    about the query, and there is something the reader can do about it.
    const empty = await search('nothingmatches', [{ status: 200, body: { hits: [] } }]);
    assert.equal(empty.asks.length, 1, 'a successful search is asked once');
    assert.equal(empty.text, 'Nothing cached matches that.', `the empty result keeps its sentence: ${JSON.stringify(empty.text)}`);
    assert.deepEqual(empty.toasts, [], 'an empty result raises no toast');

    await page.evaluate(() => { window.fetch = window.__realFetch; window.toast = window.__realToast; });
    assert.deepEqual(errors, [], `the page ran without errors: ${JSON.stringify(errors)}`);
    console.log('search store failure: a 5xx is asked twice, a 4xx once, the quiet line appears only when the search did not answer, and a recovered retry shows its hits');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
