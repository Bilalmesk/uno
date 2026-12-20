const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Preview text is shortened in four places, and every one of them used to cut
// at a UTF-16 index. That splits an emoji at the boundary into a lone surrogate,
// which draws as a broken glyph, and it counts a family emoji as seven
// characters. clipText clips on grapheme boundaries instead; this harness holds
// all four call sites to it, and to each other.
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const FAMILY = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}';
const EMOJI = '\u{1F642}';

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const TARGET = process.argv[2] || 'http://127.0.0.1:8907/#peer=user:1';
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 820 });
  try {
    await page.goto(TARGET, { waitUntil: 'networkidle2' });
    await page.waitForFunction(() => state.status?.state === 'ready');
    await page.waitForSelector('#composer', { visible: true });

    // The four call sites, driven through the app's own functions with one
    // synthetic message, so the comparison is between the real code paths.
    const through = (text) => page.evaluate((value) => {
      const m = { text: value, media_kind: '', peer_key: state.active, msg_id: 1, out: false, ts: 1 };
      const pin = pinnedPreview(m);
      const quote = quoteText(m);
      renderReplyText(m);
      const reply = $('#reply-text').textContent;
      const check = selectionCheckHTML(m);
      const label = /aria-label="([^"]*)"/.exec(check);
      const select = label ? label[1] : '';
      return { pin, quote, reply, select };
    }, text);

    // 1. Two hundred emoji: every preview is clipped, ends with the ellipsis,
    //    and no preview holds half a character.
    const long = EMOJI.repeat(200);
    const out = await through(long);
    for (const [site, value] of Object.entries(out)) {
      const body = site === 'reply' ? value.replace(/^.*?: /, '') : value;
      const text = site === 'select' ? body.replace(/^.*?: /, '') : body;
      assert.ok(text.endsWith('\u2026'), `${site}: the clipped preview ends with an ellipsis: ${JSON.stringify(text.slice(-4))}`);
      assert.ok(!LONE.test(text), `${site}: no lone surrogate in the preview`);
      assert.ok(!LONE.test(value), `${site}: no lone surrogate in the whole line`);
    }

    // 2. The four agree: each clip is a prefix of the next longer one, so the
    //    call sites cannot drift apart in how they cut.
    const strip = (s, prefix) => (prefix ? s.replace(new RegExp('^' + prefix), '') : s).replace(/\u2026$/, '');
    const replyBody = strip(out.reply, 'Replying to .*?: ');
    const selectBody = strip(out.select, 'Select message: ');
    const quoteBody = strip(out.quote);
    const pinBody = strip(out.pin);
    assert.ok(replyBody.length > 0 && selectBody.startsWith(replyBody), 'the reply clip is a prefix of the select clip');
    assert.ok(quoteBody.startsWith(selectBody), 'the select clip is a prefix of the quote clip');
    assert.ok(pinBody.startsWith(quoteBody), 'the quote clip is a prefix of the pinned clip');

    // 3. Exactly 120 graphemes keeps the family whole, with no ellipsis.
    // An extra grapheme is omitted and replaced by an ellipsis.
    const boundary = 'a'.repeat(119) + FAMILY;
    const exact = await through(boundary);
    assert.equal(exact.pin, boundary, 'an exact-length family preview is not clipped');
    const fam = await through(boundary + 'b');
    assert.equal(fam.pin, boundary + '\u2026', 'clipping omits only the extra grapheme');
    assert.ok(!LONE.test(fam.pin), 'no lone surrogate at the family boundary');

    const shortEmoji = EMOJI.repeat(61);
    const shortArabic = 'مَ'.repeat(50);
    assert.equal((await through(shortEmoji)).pin, shortEmoji, 'short emoji preview has no ellipsis');
    assert.equal((await through(shortArabic)).quote, shortArabic, 'short Arabic preview has no ellipsis');

    // 4. Short text is returned untouched, with no ellipsis.
    const short = 'a'.repeat(119);
    const kept = await through(short);
    assert.equal(kept.pin, short, 'a 119-character message is not clipped');
    assert.equal(kept.quote, short, 'a 119-character message is not clipped in a quote');

    // 5. The fallback path, with no Intl.Segmenter, still never splits a
    //    surrogate pair. It may split a ZWJ sequence - the note says so - so
    //    this asserts only the surrogate rule.
    const fallback = await page.evaluate((value) => {
      const saved = Intl.Segmenter;
      try {
        Intl.Segmenter = undefined;
        return { pin: clipText(value, 120), raw: clipText(value, 60) };
      } finally {
        Intl.Segmenter = saved;
      }
    }, long);
    assert.ok(!LONE.test(fallback.pin) && !LONE.test(fallback.raw), 'the Array.from fallback never splits a surrogate pair');
    assert.ok(fallback.raw.endsWith('\u2026'), 'the fallback still clips');

    // 6. The helper itself: a limit of zero or a missing value is not a crash.
    const edge = await page.evaluate(() => ({
      none: clipText(null, 10),
      zero: clipText('abcdef', 0),
      exact: clipText('abcde', 5),
    }));
    assert.deepEqual(edge, { none: '', zero: 'abcdef', exact: 'abcde' }, 'edge cases keep the old text');

    console.log('clip-text: ok');
  } finally {
    await page.close();
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
