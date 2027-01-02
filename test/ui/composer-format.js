const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// Formatting in the composer. The textarea the user types into keeps plain
// text; a mirror layer under it draws the spans, so what is on screen is what
// will arrive. Every offset here is UTF-16 code units, which is what Telegram
// counts: a bold Arabic line has to keep the same offsets the server reads.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const TARGET = process.argv[2] || 'http://127.0.0.1:8907/#peer=user:1';
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 820 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  try {
    await page.goto(TARGET, { waitUntil: 'networkidle2' });
    await page.waitForFunction(() => state.status?.state === 'ready');
    await page.waitForSelector('#composer', { visible: true });

    // Type the way a person does: the text lands in the textarea, then input.
    // Each step starts from a clean composer, the state after a send or a chat
    // switch, so one step's formatting cannot leak into the next.
    const put = async (text) => page.evaluate((t) => {
      const box = $('#composer');
      setComposerFormat([]);
      box.focus();
      box.value = t;
      box.setSelectionRange(t.length, t.length);
      box.dispatchEvent(new Event('input', { bubbles: true }));
    }, text);
    const select = async (a, b) => page.evaluate(([x, y]) => {
      const box = $('#composer');
      box.focus();
      box.setSelectionRange(x, y);
    }, [a, b]);
    const bold = async () => {
      await page.keyboard.down('Control');
      await page.keyboard.press('b');
      await page.keyboard.up('Control');
      await new Promise((r) => setTimeout(r, 60));
    };
    const mirror = () => page.evaluate(() => {
      const m = $('#composer-mirror');
      return {
        text: m.textContent,
        spans: [...m.querySelectorAll('span')].map((s) => ({ cls: s.className, text: s.textContent })),
      };
    });
    const formats = () => page.evaluate(() => composerFormat().map((e) => ({ t: e.t, o: e.o, l: e.l })));

    const formatKey = async (key, shift = false) => {
      await page.keyboard.down('Control');
      if (shift) await page.keyboard.down('Shift');
      await page.keyboard.press(key);
      if (shift) await page.keyboard.up('Shift');
      await page.keyboard.up('Control');
    };
    for (const [key, shift, type] of [['u', false, 'underline'], ['x', true, 'strike'],
      ['p', true, 'spoiler'], ['q', true, 'quote'], ['m', false, 'code'], ['b', true, 'pre']]) {
      await put('😀 نص');
      await select(3, 5);
      await formatKey(key, shift);
      assert.deepEqual(await formats(), [{ t: type, o: 3, l: 2 }]);
      await formatKey(key, shift);
      assert.deepEqual(await formats(), []);
    }
    await put('abcdef');
    await select(0, 6);
    await bold();
    await select(2, 4);
    await bold();
    assert.deepEqual(await formats(), [{t:'bold',o:0,l:2}, {t:'bold',o:4,l:2}]);
    await select(1, 5);
    await bold();
    assert.deepEqual(await formats(), [{t:'bold',o:0,l:6}], 'merge both unselected ends');
    await formatKey('i');
    await select(2, 4);
    await formatKey('n', true);
    assert.deepEqual(await formats(), [{t:'bold',o:0,l:2}, {t:'bold',o:4,l:2},
      {t:'italic',o:1,l:1}, {t:'italic',o:4,l:1}], 'clear only the selected interval');

    // 1. An Arabic line with one word bolded by the shortcut. "سعر الطلب " is
    // ten UTF-16 units, so the number sits at 10..14 and must stay there.
    const arabic = 'سعر الطلب 1200 درهم';
    await put(arabic);
    await select(10, 14);
    await bold();
    let m = await mirror();
    assert.deepEqual(m.spans, [{ cls: 'fmt-bold', text: '1200' }], `bold span over the number only: ${JSON.stringify(m.spans)}`);
    assert.equal(await page.$eval('#composer', (b) => b.value), arabic, 'the textarea still holds the plain text');
    assert.equal(m.text, arabic, 'the mirror shows exactly the textarea text');
    assert.deepEqual(await formats(), [{ t: 'bold', o: 10, l: 4 }], 'the entity carries UTF-16 offsets');

    // 1b. An emoji before the bold word. It is two UTF-16 units but one
    // character, so an offset counted in characters would land a unit short
    // and bold the space instead of the number.
    const withEmoji = 'سعر 🙂 1200 درهم';
    await put(withEmoji);
    await select(7, 11);
    await bold();
    m = await mirror();
    assert.deepEqual(m.spans, [{ cls: 'fmt-bold', text: '1200' }], `the bold word after an emoji: ${JSON.stringify(m.spans)}`);
    assert.deepEqual(await formats(), [{ t: 'bold', o: 7, l: 4 }], 'the offsets are UTF-16, not characters');

    // 2. Typing inside the bold range keeps the rest of the line bold.
    await put(arabic);
    await select(10, 14);
    await bold();
    await select(12, 12);
    await page.keyboard.type('9');
    await new Promise((r) => setTimeout(r, 60));
    m = await mirror();
    assert.deepEqual(m.spans, [{ cls: 'fmt-bold', text: '12900' }], `typing inside extends the bold word: ${JSON.stringify(m.spans)}`);
    assert.deepEqual(await formats(), [{ t: 'bold', o: 10, l: 5 }], 'the entity grew with the text');
    assert.equal(m.text, await page.$eval('#composer', (b) => b.value), 'mirror and textarea agree after typing');

    // 3. Deleting a selection that starts inside the bold word and runs past its
    // end trims it, instead of dragging the bold over text that was never bold.
    await select(13, 16);
    await page.keyboard.press('Backspace');
    await new Promise((r) => setTimeout(r, 60));
    m = await mirror();
    assert.deepEqual(m.spans, [{ cls: 'fmt-bold', text: '129' }], `deleting across the end trims the bold: ${JSON.stringify(m.spans)}`);
    assert.deepEqual(await formats(), [{ t: 'bold', o: 10, l: 3 }], 'the entity shrank with the text');

    // 3b. Deleting a character in front of the bold word moves the bold, it
    // does not drop it (#397). The textarea shortens before the spans are
    // remapped, so validating them against the shorter text threw away a span
    // the deletion had not touched: "abcde" with "de" bold lost its bold when
    // the leading "a" went.
    await put('abcde');
    await select(3, 5);
    await bold();
    assert.deepEqual(await formats(), [{ t: 'bold', o: 3, l: 2 }], 'the last two letters are bold');
    await select(0, 0);
    await page.keyboard.press('Delete');
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(await page.$eval('#composer', (b) => b.value), 'bcde', 'only the leading letter went');
    assert.deepEqual(await formats(), [{ t: 'bold', o: 2, l: 2 }],
      `the bold follows the deleted prefix: ${JSON.stringify(await formats())}`);
    m = await mirror();
    assert.deepEqual(m.spans, [{ cls: 'fmt-bold', text: 'de' }], `the bold is still drawn on "de": ${JSON.stringify(m.spans)}`);
    assert.equal(m.text, 'bcde', 'mirror and textarea agree after the deletion');

    // 3c. What goes out after that deletion carries the moved span, and it
    // arrives bold: the offset is the one the send actually used.
    const afterPrefix = await page.evaluate(async () => {
      const first = await (await fetch('/api/_stats')).json();
      const base = (first.sent_bodies || []).length;
      sendMessage();
      for (let i = 0; i < 60; i += 1) {
        const stats = await (await fetch('/api/_stats')).json();
        const bodies = stats.sent_bodies || [];
        if (bodies.length > base) return bodies[bodies.length - 1];
        await new Promise((r) => setTimeout(r, 100));
      }
      return null;
    });
    assert.ok(afterPrefix, 'the message after the deletion was sent');
    assert.equal(afterPrefix.text, 'bcde', `the text without the prefix went out: ${afterPrefix.text}`);
    assert.deepEqual(afterPrefix.entities, [{ t: 'bold', o: 2, l: 2 }],
      `the send carried the moved span: ${JSON.stringify(afterPrefix.entities)}`);
    const arrivedAfterPrefix = await page.evaluate(() => {
      const spans = [...document.querySelectorAll('.msg b')];
      const last = spans[spans.length - 1];
      return last ? { text: last.textContent, bubble: last.closest('.bubble')?.textContent || '' } : null;
    });
    assert.ok(arrivedAfterPrefix, 'the bubble with the moved bold is on screen');
    assert.equal(arrivedAfterPrefix.text, 'de', `the bold word arrived bold: ${JSON.stringify(arrivedAfterPrefix)}`);
    assert.ok(arrivedAfterPrefix.bubble.includes('bcde'), `the whole line arrived: ${arrivedAfterPrefix.bubble}`);

    // 4. Selecting all of a bold word and pressing the shortcut again clears it.
    await put('عادي كلمة عادي');
    await select(5, 9);
    await bold();
    assert.deepEqual(await formats(), [{ t: 'bold', o: 5, l: 4 }], 'the word is bold');
    await select(5, 9);
    await bold();
    assert.deepEqual(await formats(), [], 'the same selection toggles the formatting off');
    m = await mirror();
    assert.deepEqual(m.spans, [], `no span is left behind: ${JSON.stringify(m.spans)}`);

    // 5. Bold and italic over the same range are two entities, not nested markup.
    await put('word');
    await select(0, 4);
    await bold();
    await page.keyboard.down('Control');
    await page.keyboard.press('i');
    await page.keyboard.up('Control');
    await new Promise((r) => setTimeout(r, 60));
    assert.deepEqual((await formats()).sort((a, b) => a.t.localeCompare(b.t)),
      [{ t: 'bold', o: 0, l: 4 }, { t: 'italic', o: 0, l: 4 }], 'two entities on one range');

    // 6. Send it and look at what arrived, not at what was sent: the request
    // carries the entities and the delivered bubble draws the bold word. The
    // line keeps its emoji, so an offset counted in characters rather than
    // UTF-16 units would be visibly wrong on the way out.
    await put(withEmoji);
    await select(7, 11);
    await bold();
    const sent = await page.evaluate(async () => {
      // A body an earlier run of this harness left on the fixture is not this
      // run's send: count what is there, then wait for one more.
      const first = await (await fetch('/api/_stats')).json();
      const base = (first.sent_bodies || []).length;
      sendMessage();
      for (let i = 0; i < 60; i += 1) {
        const stats = await (await fetch('/api/_stats')).json();
        const bodies = stats.sent_bodies || [];
        if (bodies.length > base) return bodies[bodies.length - 1];
        await new Promise((r) => setTimeout(r, 100));
      }
      return null;
    });
    assert.ok(sent, 'the page sent the message');
    assert.equal(sent.text, withEmoji, `the Arabic text went out unchanged: ${sent.text}`);
    assert.deepEqual(sent.entities, [{ t: 'bold', o: 7, l: 4 }], `the send carried the bold span in UTF-16 units: ${JSON.stringify(sent.entities)}`);
    await page.waitForSelector('.msg b', { visible: true });
    const arrived = await page.evaluate(() => {
      const spans = [...document.querySelectorAll('.msg b')];
      const last = spans[spans.length - 1];
      return { text: last.textContent, bubble: last.closest('.bubble')?.textContent || '' };
    });
    assert.equal(arrived.text, '1200', `the bold word arrived bold: ${arrived.text}`);
    assert.ok(arrived.bubble.includes(withEmoji), `the whole line arrived: ${arrived.bubble}`);
    assert.deepEqual(await formats(), [], 'sending clears the formatting with the text');

    // 5b. Two styles over partially overlapping selections. "abcde" with
    // "abc" bold and "cde" italic has to draw as: ab bold, c bold and italic,
    // de italic. The spans cannot cross, so the mirror has to split them.
    await put('abcde');
    await select(0, 3);
    await bold();
    await select(2, 5);
    await page.keyboard.down('Control');
    await page.keyboard.press('i');
    await page.keyboard.up('Control');
    await new Promise((r) => setTimeout(r, 60));
    const segments = await page.evaluate(() => {
      const out = [];
      const walk = (node, styles) => {
        for (const child of node.childNodes) {
          if (child.nodeType === 3) {
            for (const ch of child.textContent) out.push({ ch, styles: [...styles].sort().join('+') });
          } else if (child.nodeType === 1) {
            const cls = [...child.classList].filter((c) => c.startsWith('fmt-')).map((c) => c.slice(4));
            walk(child, new Set([...styles, ...cls]));
          }
        }
      };
      walk($('#composer-mirror'), new Set());
      return out;
    });
    assert.deepEqual(segments, [
      { ch: 'a', styles: 'bold' }, { ch: 'b', styles: 'bold' },
      { ch: 'c', styles: 'bold+italic' },
      { ch: 'd', styles: 'italic' }, { ch: 'e', styles: 'italic' },
    ], `overlapping selections draw as three segments: ${JSON.stringify(segments)}`);
    assert.deepEqual((await formats()).sort((a, b) => a.t.localeCompare(b.t)),
      [{ t: 'bold', o: 0, l: 3 }, { t: 'italic', o: 2, l: 3 }], 'the two ranges are kept as they were');

    // 5c. A code block is one box, not one per styled piece inside it. A
    // multiline `pre` with a bold word in it used to draw a padded block per
    // segment, so the block arrived as three boxes with margins between them.
    // One container now holds the run, and the bold stays inline inside it.
    const code = 'const a = 1;\nconst b = 2;\nplain';
    await put(code);
    await page.evaluate(() => setComposerFormat([{ t: 'pre', o: 0, l: 26 }, { t: 'bold', o: 6, l: 1 }]));
    const block = await page.evaluate(() => {
      const boxes = [...document.querySelectorAll('#composer-mirror .fmt-pre')];
      const first = boxes[0];
      const style = first ? getComputedStyle(first) : null;
      return {
        boxes: boxes.length,
        text: boxes.map((b) => b.textContent),
        display: style ? style.display : '',
        lines: first ? Math.round(first.getBoundingClientRect().height /
          parseFloat(style.lineHeight || style.fontSize)) : 0,
        boldInside: first ? [...first.querySelectorAll('.fmt-bold')].map((b) => b.textContent) : [],
        boldOutside: [...document.querySelectorAll('#composer-mirror > .fmt-bold')].length,
        mirrorText: $('#composer-mirror').textContent,
        areaText: $('#composer').value,
      };
    });
    assert.equal(block.boxes, 1, `a code block is one box: ${JSON.stringify(block.text)}`);
    assert.equal(block.display, 'block', `the code block is drawn as a block, not inline: ${block.display}`);
    assert.equal(block.text[0], 'const a = 1;\nconst b = 2;\n', `the block holds both code lines: ${JSON.stringify(block.text[0])}`);
    assert.ok(block.lines >= 2, `the block is tall enough for both lines: ${block.lines} lines`);
    assert.deepEqual(block.boldInside, ['a'], `the bold word stays inside the block: ${JSON.stringify(block.boldInside)}`);
    assert.equal(block.boldOutside, 0, 'no part of the code block is drawn outside its box');
    assert.equal(block.mirrorText, block.areaText, 'mirror and textarea agree over a multiline code block');

    // 6b. The composer trims what it sends. A span measured against the
    // composer has to move onto the text that goes out, or a bold word after
    // leading spaces is refused by the server for not fitting.
    await page.evaluate(() => { $('#composer').value = ''; setComposerFormat([]); });
    await put('  hi  ');
    await select(2, 4);
    await bold();
    assert.deepEqual(await formats(), [{ t: 'bold', o: 2, l: 2 }], 'the span is measured against the composer text');
    const padded = await page.evaluate(async () => {
      const first = await (await fetch('/api/_stats')).json();
      const base = (first.sent_bodies || []).length;
      sendMessage();
      for (let i = 0; i < 60; i += 1) {
        const stats = await (await fetch('/api/_stats')).json();
        const bodies = stats.sent_bodies || [];
        if (bodies.length > base) return bodies[bodies.length - 1];
        await new Promise((r) => setTimeout(r, 100));
      }
      return null;
    });
    assert.ok(padded, 'the padded message was sent');
    assert.equal(padded.text, 'hi', `the trimmed text is what goes out: ${JSON.stringify(padded.text)}`);
    assert.deepEqual(padded.entities, [{ t: 'bold', o: 0, l: 2 }], `the span moved onto the sent text: ${JSON.stringify(padded.entities)}`);

    // 6c. The same with an emoji inside the trimmed text, where a character
    // count and a UTF-16 count disagree.
    await put('   🙂 hi ');
    // Three leading spaces, the emoji on 3..5, then "hi" on 6..8.
    await select(6, 8);
    await bold();
    const spaced = await page.evaluate(async () => {
      const first = await (await fetch('/api/_stats')).json();
      const base = (first.sent_bodies || []).length;
      sendMessage();
      for (let i = 0; i < 60; i += 1) {
        const stats = await (await fetch('/api/_stats')).json();
        const bodies = stats.sent_bodies || [];
        if (bodies.length > base) return bodies[bodies.length - 1];
        await new Promise((r) => setTimeout(r, 100));
      }
      return null;
    });
    assert.ok(spaced, 'the spaced emoji message was sent');
    assert.equal(spaced.text, '🙂 hi', `the trimmed text keeps the emoji: ${JSON.stringify(spaced.text)}`);
    assert.deepEqual(spaced.entities, [{ t: 'bold', o: 3, l: 2 }], `the span lands on "hi" after the emoji: ${JSON.stringify(spaced.entities)}`);

    // 6d. Formatting belongs to a profile as well as a peer: the same peer key
    // under another profile must not inherit this profile's bold.
    const profiles = await page.evaluate(() => {
      const saved = accountView.snapshot;
      draftFormats.clear();
      try {
        accountView.snapshot = { ...(saved || {}), active: 'primary' };
        draftFormats.set(draftFormatKey('user:1'), [{ t: 'bold', o: 0, l: 5 }]);
        const mine = draftFormatOf('user:1', 'aaaaa').length;
        accountView.snapshot = { ...(saved || {}), active: 'second' };
        const theirs = draftFormatOf('user:1', 'bbbbb').length;
        // Both profiles hold formatting for the same peer key; signing out of
        // one must drop that profile's entry and leave the other's alone.
        draftFormats.set(draftFormatKey('user:1'), [{ t: 'bold', o: 0, l: 5 }]);
        accountView.snapshot = { ...(saved || {}), active: 'primary' };
        clearProfileFormats();
        const primaryGone = draftFormats.has(draftFormatKey('user:1'));
        accountView.snapshot = { ...(saved || {}), active: 'second' };
        const secondKept = draftFormats.has(draftFormatKey('user:1'));
        return { mine, theirs, primaryGone, secondKept };
      } finally {
        accountView.snapshot = saved;
        draftFormats.clear();
      }
    });
    assert.equal(profiles.mine, 1, 'the profile that set the bold keeps it');
    assert.equal(profiles.theirs, 0, `another profile with the same peer key starts clean: ${profiles.theirs}`);
    assert.equal(profiles.primaryGone, false, 'signing out of the first profile drops its formatting');
    assert.equal(profiles.secondKept, true, "the other profile's formatting survives that sign-out");

    // 7. A save that waits in the queue carries the spans captured with its
    // text. Reading them from the composer when the queue drains would store
    // the wrong formatting on a draft the user expects back exactly as left.
    const draft = await page.evaluate(async () => {
      // A composer state that has moved on: different text, no formatting.
      const box = $('#composer');
      setComposerFormat([]);
      box.value = 'unrelated text now';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      const base = (await (await fetch('/api/_stats')).json()).drafts?.length || 0;
      // The save that was scheduled for the earlier text, with its own spans.
      const item = {
        peer: state.active, account: signedInAccount(), scope: chatMenuScope(),
        text: 'سعر 1200', entities: [{ t: 'bold', o: 5, l: 4 }],
      };
      await flushServerDraft(item);
      for (let i = 0; i < 40; i += 1) {
        const stats = await (await fetch('/api/_stats')).json();
        const list = stats.drafts || [];
        if (list.length > base) return list[list.length - 1];
        await new Promise((r) => setTimeout(r, 100));
      }
      return null;
    });
    assert.ok(draft, 'the queued save reached the server');
    assert.equal(draft.text, 'سعر 1200', `the save wrote its own text: ${draft.text}`);
    assert.deepEqual(draft.entities, [{ t: 'bold', o: 5, l: 4 }],
      `the save carried the spans that belonged to its text: ${JSON.stringify(draft.entities)}`);

    assert.deepEqual(errors, [], `no page errors: ${errors.join(' | ')}`);
    console.log('composer-format: ok');
  } finally {
    await page.close();
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
