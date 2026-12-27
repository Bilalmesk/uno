const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// What a bot message arrives with, as the page has to render it: styled spans
// from Telegram's entities, a keyboard whose buttons open a web page or call
// back, and a link preview that must not turn a text message into a media one.
(async () => {
  const url = process.argv[2] || 'http://127.0.0.1:8902/#peer=user:1';
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForSelector('#composer', { visible: true });

    await page.evaluate(() => {
      const base = { peer_key: 'user:1', media_kind: '', media_json: '', reply_to: 0, edit_ts: 0, out: false };
      const now = Math.floor(Date.now() / 1000);
      const text = 'Tap the TV button above, then send /claim 735526';
      window.__unoEvent('message', {
        peer_key: 'user:1',
        message: {
          ...base, msg_id: 7701, sender_key: 'user:1', ts: now, text,
          entities: JSON.stringify([
            { t: 'texturl', o: 4, l: 14, u: 'https://example.com/device?step=2' },
            { t: 'command', o: 35, l: 6 },
          ]),
          inline_buttons: JSON.stringify([
            [{ text: 'Connect PC / Browser', url: 'https://example.com/login?device=pc' }],
            [{ text: 'Copy cookie', row: 1, col: 0, proof: 'a'.repeat(64) }],
          ]),
        },
      });
      window.__unoEvent('message', {
        peer_key: 'user:1',
        message: {
          ...base, msg_id: 7702, sender_key: 'user:1', ts: now + 1,
          text: 'Login links are ready, one-time and quick to expire.',
          media_kind: 'page',
          media_json: JSON.stringify({ kind: 'page', name: 'FlixPrime', mime: 'flixprime.example' }),
        },
      });
      // A photo Telegram named but did not send, and a gift service message.
      window.__unoEvent('message', {
        peer_key: 'user:1',
        message: {
          ...base, msg_id: 7703, sender_key: 'user:1', ts: now + 2,
          media_kind: 'photo',
          media_json: JSON.stringify({ kind: 'photo', missing: true }),
        },
      });
      window.__unoEvent('message', {
        peer_key: 'user:1',
        message: {
          ...base, msg_id: 7704, sender_key: 'user:1', ts: now + 3,
          media_kind: 'service',
          media_json: JSON.stringify({ kind: 'service', name: 'gift' }),
        },
      });
      // A preview Telegram is still generating: a loading state, not a loss.
      window.__unoEvent('message', {
        peer_key: 'user:1',
        message: {
          ...base, msg_id: 7705, sender_key: 'user:1', ts: now + 4,
          text: 'A link with a preview still being made.',
          media_kind: 'page',
          media_json: JSON.stringify({ kind: 'page', pending: true }),
        },
      });
    });
    await page.waitForSelector('.msg[data-id="7702"]');

    const link = await page.$eval('.msg[data-id="7701"] .body a', (a) => ({ href: a.getAttribute('href'), text: a.textContent }));
    assert.equal(link.href, 'https://example.com/device?step=2', 'a text link keeps its destination');
    assert.equal(link.text.trim(), 'the TV button', 'the link covers exactly its span');

    const command = await page.$eval('.msg[data-id="7701"] .body .mention', (el) => el.textContent);
    assert.equal(command, '/claim', 'a bot command keeps its styling');

    const keys = await page.$$eval('.msg[data-id="7701"] .inline-key', (els) => els.map((b) => ({
      label: b.textContent.trim(),
      url: b.getAttribute('data-inline-url'),
      proof: Boolean(b.getAttribute('data-inline-proof')),
    })));
    assert.deepEqual(keys, [
      { label: 'Connect PC / Browser', url: 'https://example.com/login?device=pc', proof: false },
      { label: 'Copy cookie', url: null, proof: true },
    ], 'a web button opens a page and a callback button keeps its proof');

    const preview = await page.$eval('.msg[data-id="7702"]', (row) => {
      const bubble = row.querySelector('.bubble');
      const body = row.querySelector('.body');
      const card = row.querySelector('.page-preview');
      return {
        mediaClass: bubble.classList.contains('media'),
        actions: Boolean(row.querySelector('.msg-actions')),
        bodyBeforeCard: Boolean(body && card && (body.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING)),
        site: card?.querySelector('.page-site')?.textContent || '',
        title: card?.querySelector('.page-title')?.textContent || '',
      };
    });
    assert.equal(preview.mediaClass, false, 'a link preview does not make the message a media message');
    assert.equal(preview.actions, true, 'a link preview keeps the message actions');
    assert.equal(preview.bodyBeforeCard, true, 'the preview is drawn under the text, as Telegram does');
    assert.equal(preview.site, 'flixprime.example');
    assert.equal(preview.title, 'FlixPrime');

    // A photo Telegram withheld keeps the photo's shape: the box is still there,
    // it says in words why it is empty, and it offers the retry. The card it used
    // to be was a different size from the photo it stood in for, which moved the
    // list under the reader when a file turned out to be gone.
    const missing = await page.$eval('.msg[data-id="7703"]', (row) => {
      const card = row.querySelector('.inline-preview');
      const box = row.querySelector('.shot');
      return {
        state: card?.dataset.state || '',
        box: Boolean(box),
        shaped: Boolean(box && card?.classList.contains('shaped')),
        text: card?.textContent || '',
        retry: Boolean(row.querySelector('[data-retry-media]') && !row.querySelector('[data-retry-media]').hidden),
        cardLabel: row.querySelector('.missing-label')?.textContent || '',
      };
    });
    assert.equal(missing.state, 'missing', 'a withheld photo says its state: ' + JSON.stringify(missing));
    assert.equal(missing.box, true, 'a withheld photo is still a photo\'s box, not a card: ' + JSON.stringify(missing));
    // Its shape comes from the dimensions the message carries; this synthetic
    // row has none, so the shaped case is held in media-shape.js, where the
    // fixture declares a real size. What matters here is that the box exists and
    // says why it is empty, on every path that draws a row.

    assert.match(missing.text, /not on this device/i, 'a withheld photo names why it is empty: ' + missing.text);
    assert.equal(missing.retry, true, 'a withheld photo offers the retry: ' + JSON.stringify(missing));
    assert.equal(missing.cardLabel, '', 'a withheld photo is not the card it used to be');
    assert.equal(await page.$eval('.msg[data-id="7703"] .body.missing-text', () => false).catch(() => true), true,
      'a withheld photo is not the old dead line either');

    const service = await page.$eval('.msg[data-id="7704"] .service-line', (el) => el.textContent);
    assert.equal(service, 'A gift was sent here.', 'a gift service message says a gift was sent');

    const pending = await page.$eval('.msg[data-id="7705"]', (row) => ({
      loading: row.querySelector('.page-pending')?.textContent.trim() || '',
      shape: Boolean(row.querySelector('.page-pending .waiting-shape')),
      label: row.querySelector('.page-pending .waiting-shape')?.getAttribute('aria-label') || '',
      withheld: Boolean(row.querySelector('.missing-media')),
      text: row.querySelector('.body')?.textContent || '',
    }));
    assert.equal(pending.shape, true, 'a preview still being made is a waiting shape, not a sentence');
    assert.equal(pending.loading, '', 'and no words are drawn in the card');
    assert.equal(pending.label, 'Loading preview…', 'the words stay for a screen reader');
    assert.equal(pending.withheld, false, 'a pending preview is not a message Telegram withheld');
    assert.match(pending.text, /still being made/, 'the text still renders beside a pending preview');

    console.log('Markup: text links, bot commands, web and callback buttons, a link preview inside a text bubble, a withheld photo, a gift card and a pending preview passed.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
