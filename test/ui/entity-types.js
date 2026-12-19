const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Every message entity the vendored package carries, one message each, and the
// exact span it must render as. A type the package knows but the page does not
// draw is a bug in this client, not a fallback: only a type newer than the
// build, which the API sends as "unknown", is allowed to render plain.
const EXPECTED = [
  [500, 'bold', 'b', 'bold'],
  [501, 'italic', 'i', 'italic'],
  [502, 'underline', 'u', 'underline'],
  [503, 'strike', 's', 'strike'],
  [504, 'code', 'code', 'code'],
  [505, 'pre', 'pre', 'pre'],
  [506, 'quote', '.qblock', 'quote'],
  [507, 'folded', '.qblock.collapsed', 'collapsed quote'],
  [508, 'spoiler', '.spoiler', 'spoiler'],
  [509, 'https://example.com/a', 'a[href="https://example.com/a"]', 'url'],
  [510, 'texturl', 'a[href="https://example.com/t"]', 'text url'],
  [511, 'someone@example.com', 'a[href^="mailto:"]', 'email'],
  [512, '+212637922733', 'a[href^="tel:"]', 'phone'],
  [513, '@bilal', '.mention', 'mention'],
  [514, 'Bilal', '.mention', 'mention by name'],
  [515, '#tag', '.mention', 'hashtag'],
  [516, '$USD', '.mention', 'cashtag'],
  [517, '/start', '.mention', 'bot command'],
  [518, '4111111111111111', 'code', 'bank card'],
  [519, 'UQBxyz', 'code', 'ton address'],
  [520, '16 Dec 2026', 'time', 'formatted date'],
  [521, '\u{1F600}', '.cemoji', 'custom emoji'],
  [522, 'added', 'ins.diff-add', 'diff insert'],
  [523, 'removed', 'del.diff-del', 'diff delete'],
  [524, 'changed', '.diff-replace', 'diff replace'],
  [525, 'future', null, 'a type newer than this build'],
];

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1040, height: 1400 });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto((process.argv[2] || 'http://127.0.0.1:8923/'), { waitUntil: 'networkidle2' });
    await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { visible: true });
    await page.click('#chatlist .row[data-peer="user:1"]');
    await page.waitForSelector('#messages .msg[data-id="500"]', { visible: true });
    // A row count first, so a page that stops drawing reads as that rather than
    // as a selector timeout on the first message.
    const rows = await page.$$eval('#messages .msg', els => els.length);
    assert.equal(rows, EXPECTED.length, `the list drew ${rows} rows, want ${EXPECTED.length}`);

    for (const [id, token, selector, what] of EXPECTED) {
      const found = await page.evaluate(({ id, selector, token }) => {
        const body = document.querySelector(`#messages .msg[data-id="${id}"] .body`);
        if (!body) return { body: false };
        if (!selector) {
          // Plain is only right when nothing wraps the text.
          return { body: true, wrapped: body.children.length, text: body.textContent };
        }
        const el = body.querySelector(selector);
        // A drawn custom emoji holds a canvas instead of the character, so the
        // span can be empty of text and still be right.
        const drawn = Boolean(el && el.querySelector('canvas, img'));
        return { body: true, found: Boolean(el), text: el ? el.textContent : '', drawn, bodyText: body.textContent };
      }, { id, selector, token });
      assert.ok(found.body, `${what} (${token}) drew no body at all`);
      if (!selector) {
        assert.equal(found.wrapped, 0, `${what} must render plain, but something wrapped it`);
        assert.match(found.text, new RegExp(token), `${what} must still show its text`);
        continue;
      }
      assert.ok(found.found, `${what} (${token}) did not render as ${selector}`);
      if (found.drawn && found.text === '') continue; // a drawn document, not a character
      assert.equal(found.text, token, `${what} rendered the wrong span: ${JSON.stringify(found.text)}`);
    }

    // The inert tap is a decision, not an omission: these are styled and go
    // nowhere until the tap behaviour is chosen.
    const navigations = [];
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations.push(frame.url()); });
    const before = navigations.length;
    await page.click('#messages .msg[data-id="513"] .mention');
    await page.click('#messages .msg[data-id="515"] .mention');
    await new Promise(r => setTimeout(r, 300));
    assert.equal(navigations.length, before, 'a mention or hashtag must not navigate while the tap behaviour is undecided');
    // The edit-diff spans must actually look different from plain text, not
    // just carry a class: an insert is tinted green and a delete is struck out.
    const diffStyle = await page.evaluate(() => {
      const read = (id, sel) => {
        const el = document.querySelector(`#messages .msg[data-id="${id}"] .body ${sel}`);
        if (!el) return null;
        const cs = getComputedStyle(el);
        return { color: cs.color, decoration: cs.textDecorationLine, background: cs.backgroundColor };
      };
      const plain = document.querySelector('#messages .msg[data-id="500"] .body');
      return {
        plain: plain ? getComputedStyle(plain).color : null,
        add: read(522, 'ins.diff-add'), del: read(523, 'del.diff-del'), replace: read(524, '.diff-replace'),
      };
    });
    assert.ok(diffStyle.add && diffStyle.del && diffStyle.replace, 'the diff spans are drawn');
    assert.notEqual(diffStyle.add.color, diffStyle.plain, 'an insert has its own colour');
    assert.match(diffStyle.del.decoration, /line-through/, 'a delete is struck out');
    assert.notEqual(diffStyle.del.color, diffStyle.plain, 'a delete has its own colour');
    assert.notEqual(diffStyle.replace.background, 'rgba(0, 0, 0, 0)', 'a replacement is tinted, not plain');

    assert.deepEqual(errors, [], 'no page errors');
    console.log(`Entity types: ${EXPECTED.length} types render their exact span, the diff spans are styled, and the inert tap stays inert.`);
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
