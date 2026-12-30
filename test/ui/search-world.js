const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// The public half of the search. Three things have to hold and none of them can
// be seen from the markup: the directory is a scope a person chooses and never a
// keystroke by itself, the groups stay apart so an empty one means "nothing
// matched that name", and a username that has been reassigned is refused rather
// than opened as whatever it is now.
//
// The answers are served by this harness, not by the stub core, so each case is
// the one being tested rather than whatever the fixture happened to return.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const TARGET = process.argv[2] || 'http://127.0.0.1:8912/#peer=user:1';
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 820 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  // What /api/search/public answers, switched per case.
  let answer = { status: 200, body: { query: '', results: [] } };
  const worldQueries = [];
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.pathname === '/api/search/public') {
      worldQueries.push(url.searchParams.get('q'));
      const held = answer;
      const send = () => req.respond({
        status: held.status,
        contentType: 'application/json',
        body: JSON.stringify(held.body),
      });
      // A late answer is a case of its own: the palette can close and a forward
      // can start while this is still in flight.
      if (held.delay) setTimeout(send, held.delay); else send();
      return;
    }
    if (url.pathname === '/api/open-link') {
      req.respond({
        status: 200, contentType: 'application/json',
        body: JSON.stringify(answer.open || { kind: 'telegram', peer: 'channel:900', post: 0 }),
      });
      return;
    }
    req.continue();
  });

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    await page.goto(TARGET, { waitUntil: 'networkidle2' });
    await page.waitForFunction(() => state.status?.state === 'ready');

    // 1. Typing in the default scope never asks Telegram anything. This is the
    // rule the whole design rests on: the directory is a request to the
    // reader's account, so it cannot be a side effect of typing.
    await page.evaluate(() => openSearch());
    await page.waitForSelector('#palette-input', { visible: true });
    const scope = await page.evaluate(() => ({
      local: document.querySelector('#palette-scopes .palette-scope[data-scope="local"]')?.getAttribute('aria-pressed'),
      isPublic: state.searchScope,
      noteHidden: document.querySelector('#palette-note')?.hidden,
    }));
    assert.equal(scope.isPublic, 'local', `the palette opens in the local scope: ${JSON.stringify(scope)}`);
    assert.equal(scope.local, 'true', 'the local scope is the pressed one');
    assert.equal(scope.noteHidden, true, 'the public note is hidden until the scope is chosen');
    await page.type('#palette-input', 'durov');
    await wait(700);
    assert.deepEqual(worldQueries, [], `typing in the local scope asked the directory: ${JSON.stringify(worldQueries)}`);

    // 2. Choosing Public Telegram switches scope, says what the directory is,
    // and asks once for the query already typed.
    answer = {
      status: 200,
      body: {
        query: 'durov',
        exact: { kind: 'channel', id: 900, title: 'Theirs', username: 'theirs_news', joinable: true, members: 1234 },
        results: [
          { kind: 'channel', id: 700, title: 'Mine', username: 'mine_news', in_chats: true },
          { kind: 'user', id: 42, title: 'Ann', username: 'ann' },
          { kind: 'group', id: 55, title: 'A Group', username: 'agroup', joinable: true, members: 12 },
        ],
        hidden: 2,
      },
    };
    await page.click('#palette-scopes .palette-scope[data-scope="public"]');
    await page.waitForFunction(() => document.querySelectorAll('#palette-results .palette-row').length > 0);
    const world = await page.evaluate(() => ({
      note: document.querySelector('#palette-note')?.textContent || '',
      pressed: document.querySelector('#palette-scopes .palette-scope[data-scope="public"]')?.getAttribute('aria-pressed'),
      groups: [...document.querySelectorAll('#palette-results .palette-group-title')].map((n) => n.textContent),
      rows: [...document.querySelectorAll('#palette-results .palette-row')].map((n) => n.textContent),
      hidden: document.querySelector('#palette-results .palette-note')?.textContent || '',
    }));
    assert.match(world.note, /names and usernames, not the text of posts/, `the directory says what it matches: ${world.note}`);
    assert.equal(world.pressed, 'true', 'the public scope is the pressed one');
    assert.deepEqual(world.groups, ['Exact username', 'Channels and groups', 'People'],
      `the three groups stay apart: ${JSON.stringify(world.groups)}`);
    assert.equal(world.rows.length, 4, `every result is drawn once: ${JSON.stringify(world.rows)}`);
    assert.match(world.rows[0], /Theirs/, 'the exact username comes first');
    assert.match(world.hidden, /2 more matched but has no public username/,
      `the matches that cannot be opened are counted: ${world.hidden}`);

    // 2b. A page that filled is a page that was cut. The directory cannot say
    // how many matches exist, so a count printed as if it were the total is a
    // wrong answer that looks right - it has to say which part it is showing.
    answer = {
      status: 200,
      body: {
        query: 'big', truncated: true,
        results: [
          { kind: 'channel', id: 901, title: 'One', username: 'one' },
          { kind: 'channel', id: 902, title: 'Two', username: 'two' },
        ],
      },
    };
    await page.evaluate(() => { $('#palette-input').value = ''; });
    await page.type('#palette-input', 'big');
    await page.waitForFunction(() => /first/.test($('#palette-count').textContent));
    const cutCount = await page.$eval('#palette-count', (n) => n.textContent);
    assert.match(cutCount, /Showing the first 2/, `a cut list says so: ${cutCount}`);
    answer = { status: 200, body: { query: 'big', results: [
      { kind: 'channel', id: 901, title: 'One', username: 'one' },
    ] } };
    await page.evaluate(() => { $('#palette-input').value = ''; });
    await page.type('#palette-input', 'one');
    await page.waitForFunction(() => /1 in the public directory/.test($('#palette-count').textContent));
    const wholeCount = await page.$eval('#palette-count', (n) => n.textContent);
    assert.doesNotMatch(wholeCount, /first/, `a complete list is not hedged: ${wholeCount}`);

    // 2e. The directory is walkable from the keyboard, the same way the local
    // results are: ArrowDown from the field enters the first row, ArrowDown
    // moves on, ArrowUp from the first returns to the field.
    answer = { status: 200, body: { query: 'walk', results: [
      { kind: 'channel', id: 911, title: 'One', username: 'one' },
      { kind: 'channel', id: 912, title: 'Two', username: 'two' },
    ] } };
    await page.evaluate(() => { $('#palette-input').value = ''; });
    await page.type('#palette-input', 'walk');
    await page.waitForFunction(() => document.querySelectorAll('#palette-results .palette-row').length === 2);
    await page.focus('#palette-input');
    await page.keyboard.press('ArrowDown');
    const firstRow = await page.evaluate(() => document.activeElement.textContent);
    assert.match(firstRow, /One/, `ArrowDown from the field enters the first directory row: ${firstRow}`);
    await page.keyboard.press('ArrowDown');
    const secondRow = await page.evaluate(() => document.activeElement.textContent);
    assert.match(secondRow, /Two/, `ArrowDown moves to the next directory row: ${secondRow}`);
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'palette-input',
      'ArrowUp from the first row returns to the field');

    // 2f. A directory row carries Telegram's own marks. These are strangers'
    // channels, and an impersonation of a real one looks identical without them.
    answer = { status: 200, body: { query: 'marked', results: [
      { kind: 'channel', id: 921, title: 'Real News', username: 'realnews' },
      { kind: 'channel', id: 922, title: 'Real News', username: 'realnews_free', scam: true },
      { kind: 'channel', id: 923, title: 'Fake News', username: 'fakenews', fake: true, restricted: true },
    ] } };
    await page.evaluate(() => { $('#palette-input').value = ''; });
    await page.type('#palette-input', 'marked');
    await page.waitForFunction(() => document.querySelectorAll('#palette-results .palette-row').length === 3);
    const marked = await page.evaluate(() => [...document.querySelectorAll('#palette-results .palette-row')]
      .map((n) => n.querySelector('.palette-row-warning')?.textContent || ''));
    assert.deepEqual(marked, ['', 'Scam', 'Fake · Restricted'],
      `the marks follow the row they belong to: ${JSON.stringify(marked)}`);

    // 2f-ter. Restricted is its own element, because it is not the same kind of
    // fact as Scam and Fake: the stylesheet colours it as the reader's ordinary
    // muted text, and a selector for an element nobody makes is not a rule.
    const restricted = await page.evaluate(() => {
      const row = [...document.querySelectorAll('#palette-results .palette-row')]
        .find((n) => /Restricted/.test(n.textContent));
      const warn = row && row.querySelector('.palette-row-warning');
      const limited = row && row.querySelector('.palette-row-warning .palette-row-restricted');
      if (!warn || !limited) return { found: false };
      return { found: true, sameColour: getComputedStyle(limited).color === getComputedStyle(warn).color };
    });
    assert.equal(restricted.found, true, 'Restricted is drawn in its own element');
    assert.equal(restricted.sameColour, false, 'Restricted does not wear the dishonesty colour');

    // 2f-bis. The mark has to be readable, not just present. It is small text on
    // the row's own surface, and the stylesheet records that the danger colour
    // is 4.2:1 on the light palette's white - below the 4.5:1 the rest of the
    // palette holds itself to. Measured on the two palettes that differ most.
    const markContrast = await page.evaluate(() => {
      const parse = (c) => {
        const m = /rgba?\(([^)]+)\)/.exec(c || '');
        if (!m) return null;
        const p = m[1].split(',').map((x) => parseFloat(x));
        return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
      };
      const lum = ({ r, g, b }) => {
        const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const blend = (top, bottom) => ({
        r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a),
        b: top.b * top.a + bottom.b * (1 - top.a), a: 1,
      });
      const surface = (el) => {
        const stack = [];
        for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
          const bg = parse(getComputedStyle(node).backgroundColor);
          if (!bg || bg.a === 0) continue;
          stack.push(bg);
          if (bg.a === 1) break;
        }
        let base = { r: 255, g: 255, b: 255, a: 1 };
        for (let i = stack.length - 1; i >= 0; i--) base = stack[i].a === 1 ? stack[i] : blend(stack[i], base);
        return base;
      };
      const el = document.querySelector('#palette-results .palette-row-warning');
      if (!el) return { error: 'no marked row on screen' };
      const before = document.documentElement.dataset.theme;
      const out = {};
      for (const theme of ['telegram-light', 'telegram-dark']) {
        document.documentElement.dataset.theme = theme;
        const bg = surface(el);
        const fg = blend(parse(getComputedStyle(el).color), bg);
        const l1 = lum(fg), l2 = lum(bg);
        const row = el.closest('.palette-row');
        const title = row && row.querySelector('.palette-row-title');
        out[theme] = {
          ratio: Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 100) / 100,
          mark: getComputedStyle(el).color,
          title: title ? getComputedStyle(title).color : '',
        };
      }
      document.documentElement.dataset.theme = before;
      return out;
    });
    assert.ok(!markContrast.error, markContrast.error || '');
    for (const [theme, seen] of Object.entries(markContrast)) {
      assert.ok(seen.ratio >= 4.5, `the mark clears 4.5:1 in ${theme}: ${seen.ratio}`);
      // Legible is not the same as a warning. A chip that inherits the row's own
      // text colour clears any contrast floor and says nothing, which is what a
      // colour variable defined in one palette only does in the other six.
      assert.notEqual(seen.mark, seen.title,
        `the mark is its own colour, not the title's, in ${theme}: ${seen.mark}`);
    }

    // 2g. A row with no username is disabled, and the walk has to step over it:
    // focus() on a disabled button does nothing, so walking onto one would leave
    // focus where it was and every later ArrowDown would compute the same target.
    answer = { status: 200, body: { query: 'skip', results: [
      { kind: 'channel', id: 931, title: 'First', username: 'first' },
      { kind: 'group', id: 932, title: 'Private Group' },
      { kind: 'channel', id: 933, title: 'Third', username: 'third' },
    ] } };
    await page.evaluate(() => { $('#palette-input').value = ''; });
    await page.type('#palette-input', 'skip');
    await page.waitForFunction(() => document.querySelectorAll('#palette-results .palette-row').length === 3);
    await page.focus('#palette-input');
    await page.keyboard.press('ArrowDown');
    const walkFirst = await page.evaluate(() => document.activeElement.textContent);
    await page.keyboard.press('ArrowDown');
    const walkSecond = await page.evaluate(() => document.activeElement.textContent);
    assert.match(walkFirst, /First/, `the walk starts on the first row: ${walkFirst}`);
    assert.match(walkSecond, /Third/, `the walk steps over the disabled row: ${walkSecond}`);

    // 2h. A late directory answer must not draw over a forward picker. The
    // palette closes, a forward starts, and the answer arrives afterwards.
    answer = { delay: 400, status: 200, body: { query: 'late', results: [
      { kind: 'channel', id: 941, title: 'Late', username: 'late' },
    ] } };
    await page.evaluate(() => { $('#palette-input').value = ''; });
    await page.type('#palette-input', 'late');
    // worldQueries lives in this process, not in the page: poll it here.
    for (let i = 0; i < 40 && !worldQueries.includes('late'); i++) await new Promise((r) => setTimeout(r, 25));
    assert.ok(worldQueries.includes('late'), 'the late query was never sent');
    const lateAnswer = await page.evaluate(async () => {
      closeOverlays();
      startForward(222);
      await new Promise((r) => setTimeout(r, 600));
      return {
        rows: [...document.querySelectorAll('#palette-results .palette-row')].length,
        hits: [...document.querySelectorAll('#palette-results .hit')].length,
      };
    });
    assert.equal(lateAnswer.rows, 0, `a late directory answer drew over the picker: ${JSON.stringify(lateAnswer)}`);
    assert.ok(lateAnswer.hits > 0, `the picker lost its destinations: ${JSON.stringify(lateAnswer)}`);
    await page.evaluate(() => { openSearch(); setSearchScope('public'); });
    await page.waitForFunction(() => state.searchScope === 'public');

    // 2c. The field says what it searches. In the public scope that is the
    // directory, not the cache and not this chat - the directory searches
    // neither of those.
    const publicLabel = await page.evaluate(() => ({
      placeholder: $('#palette-input').placeholder,
      aria: $('#palette-input').getAttribute('aria-label'),
    }));
    assert.match(publicLabel.placeholder, /public directory/, `the field says it searches the directory: ${publicLabel.placeholder}`);
    assert.equal(publicLabel.aria, publicLabel.placeholder, 'the accessible name matches the visible one');
    await page.click('#palette-scopes .palette-scope[data-scope="local"]');
    const localLabel = await page.$eval('#palette-input', (n) => n.placeholder);
    assert.match(localLabel, /cached/, `switching back restores the cache wording: ${localLabel}`);
    // Back to the directory: everything after this case is about its answers.
    await page.click('#palette-scopes .palette-scope[data-scope="public"]');
    await page.waitForFunction(() => document.querySelector('#palette-scopes .palette-scope[data-scope="public"]').getAttribute('aria-pressed') === 'true');

    // 2d. The forward picker reuses this overlay and has no scope: choosing one
    // there would replace the destinations with directory rows that open a peer
    // instead of forwarding to it.
    const forward = await page.evaluate(() => {
      setSearchScope('local');
      startForward(222);
      const scopes = document.querySelector('#palette-scopes');
      const hidden = scopes ? scopes.hidden : null;
      setSearchScope('public');
      const scope = state.searchScope;
      const rows = [...document.querySelectorAll('#palette-results .hit')].length;
      closeOverlays();
      return { hidden, scope, rows };
    });
    assert.equal(forward.hidden, true, 'the scope row is not offered in the forward picker');
    assert.equal(forward.scope, 'local', 'a scope change while forwarding was ignored');
    assert.ok(forward.rows > 0, `the picker kept its destinations: ${forward.rows}`);
    // Back to a directory search: the cases after this one are about its answers.
    await page.evaluate(() => { openSearch(); setSearchScope('public'); });
    await page.waitForFunction(() => state.searchScope === 'public' &&
      document.querySelector('#palette-scopes .palette-scope[data-scope="public"]').getAttribute('aria-pressed') === 'true');

    // 3. An empty answer reads as "nothing matched that name", not as a broken
    // search.
    answer = { status: 200, body: { query: 'zzz', results: [] } };
    await page.evaluate(() => { $('#palette-input').value = ''; });
    await page.type('#palette-input', 'zzz');
    await page.waitForFunction(() => /Nothing matched that name/.test($('#palette-results').textContent));
    const empty = await page.$eval('#palette-results', (n) => n.textContent);
    assert.match(empty, /Nothing matched that name/, `an empty directory answer: ${empty}`);

    // 3b. The shape the API actually sends for "nothing openable": an empty
    // list with a hidden count. That is not "nothing matched", and a null from
    // an older build is an empty list too rather than a failed search.
    answer = { status: 200, body: { query: 'hid', results: [], hidden: 3 } };
    await page.evaluate(() => { $('#palette-input').value = ''; });
    await page.type('#palette-input', 'hid');
    await page.waitForFunction(() => /no public username/.test($('#palette-results').textContent));
    const hiddenOnly = await page.$eval('#palette-results', (n) => n.textContent);
    assert.match(hiddenOnly, /3 matched but has no public username/,
      `only-unopenable matches are explained: ${hiddenOnly}`);
    assert.doesNotMatch(hiddenOnly, /Nothing matched that name/,
      'a name that matched only unopenable chats must not say nothing matched');

    answer = { status: 200, body: { query: 'nul', results: null } };
    await page.evaluate(() => { $('#palette-input').value = ''; });
    await page.type('#palette-input', 'nul');
    await page.waitForFunction(() => /Nothing matched that name/.test($('#palette-results').textContent));
    const nullShape = await page.$eval('#palette-results', (n) => n.textContent);
    assert.match(nullShape, /Nothing matched that name/,
      `a null result list is an empty answer, not a failure: ${nullShape}`);

    // 4. A rate limit is a wait with Telegram's own number, not a retry loop.
    const before = worldQueries.length;
    answer = { status: 429, body: { error: 'too many attempts', retry_after: 7 } };
    await page.evaluate(() => { $('#palette-input').value = ''; });
    await page.type('#palette-input', 'slow');
    await page.waitForFunction(() => /wait 7s/.test($('#palette-results').textContent));
    const waitLine = await page.$eval('#palette-results', (n) => n.textContent);
    assert.match(waitLine, /wait 7s/, `the countdown carries the number: ${waitLine}`);
    await wait(600);
    assert.equal(worldQueries.length, before + 1,
      `a rate limit was retried instead of shown: ${JSON.stringify(worldQueries.slice(before))}`);

    // 4b. The wait survives a keystroke. The snapshot is replaced on every
    // character, so a wait kept on the snapshot was gone by the next one and
    // the query it was meant to stop went out anyway.
    await page.type('#palette-input', 'x');
    await wait(800);
    assert.equal(worldQueries.length, before + 1,
      `a keystroke during the wait asked Telegram again: ${JSON.stringify(worldQueries.slice(before))}`);
    assert.match(await page.$eval('#palette-results', (n) => n.textContent), /wait [0-9]+s/,
      'the wait is still shown after a keystroke');

    // 4c. A failure says which failure it was, in words the page owns. The
    // server sends a code and never its raw error, so a deadline or a data
    // centre address cannot reach the results box, and Arabic is not shown an
    // English sentence the table has never seen.
    answer = { status: 502, body: { code: 'search_offline' } };
    await page.evaluate(() => { $('#palette-input').value = ''; });
    await page.type('#palette-input', 'offline');
    await page.waitForFunction(() => /not connected yet/.test($('#palette-results').textContent));
    answer = { status: 502, body: { code: 'search_timeout' } };
    await page.evaluate(() => { $('#palette-input').value = ''; });
    await page.type('#palette-input', 'timedout');
    await page.waitForFunction(() => /took too long/.test($('#palette-results').textContent));
    // Each state the core can name gets its own sentence, and the short
    // technical token rides along in brackets so a screenshot names the cause.
    // One line for all of them is what he photographed and could not act on.
    answer = { status: 502, body: { code: 'search_no_answer', detail: 'RPC -503' } };
    await page.evaluate(() => { $('#palette-input').value = ''; });
    await page.type('#palette-input', 'noanswer');
    await page.waitForFunction(() => /did not answer the directory request/.test($('#palette-results').textContent));
    const noAnswerText = await page.$eval('#palette-results', (n) => n.textContent);
    // The code goes to the log, not the line. A raw token in brackets on screen
    // is what he photographed and could not act on; the sentence has to be the
    // whole thing a person reads.
    assert.doesNotMatch(noAnswerText, /\(RPC -503\)|search_no_answer/,
      `the line is words, not a token: ${noAnswerText}`);
    answer = { status: 502, body: { code: 'search_refused', detail: 'RPC CHANNEL_PRIVATE' } };
    await page.evaluate(() => { $('#palette-input').value = ''; });
    await page.type('#palette-input', 'refused');
    await page.waitForFunction(() => /refused the directory search/.test($('#palette-results').textContent));
    answer = { status: 502, body: { code: 'search_username', detail: 'RPC USERNAME_INVALID' } };
    await page.evaluate(() => { $('#palette-input').value = ''; });
    await page.type('#palette-input', 'badname');
    await page.waitForFunction(() => /could not look up that username/.test($('#palette-results').textContent));
    // A detail that is not a short token is not a code, and never reaches the
    // reader: the raw error can carry a deadline or a path.
    answer = { status: 502, body: { code: 'something_new', detail: 'context deadline exceeded /home/bilal' } };
    await page.evaluate(() => { $('#palette-input').value = ''; });
    await page.type('#palette-input', 'unknown');
    await page.waitForFunction(() => /The directory search failed/.test($('#palette-results').textContent));
    const failedText = await page.$eval('#palette-results', (n) => n.textContent);
    assert.doesNotMatch(failedText, /deadline exceeded|\/home\//,
      `the raw error never reaches the reader: ${failedText}`);

    // 5. A username that now belongs to another chat is refused, and nothing is
    // opened: the list's identity is not transferred onto a stranger.
    answer = {
      status: 200,
      body: {
        query: 'durov',
        results: [{ kind: 'channel', id: 900, title: 'Theirs', username: 'theirs_news', joinable: true }],
      },
    };
    await page.evaluate(() => { $('#palette-input').value = ''; });
    await page.type('#palette-input', 'durov');
    await page.waitForFunction(() => document.querySelectorAll('#palette-results .palette-row').length === 1);
    // The link flow resolves that username to a different channel now.
    answer.open = { kind: 'telegram', peer: 'channel:777', post: 0 };
    await page.click('#palette-results .palette-row');
    await page.waitForFunction(() => /different chat/.test($('#toasts').textContent));
    const refused = await page.evaluate(() => ({
      toast: $('#toasts').textContent,
      active: state.active,
      overlayHidden: $('#overlay').hidden,
    }));
    assert.match(refused.toast, /That username now belongs to a different chat/,
      `a reassigned username is refused: ${refused.toast}`);
    assert.notEqual(refused.active, 'channel:777', 'the reassigned chat was opened anyway');
    assert.equal(refused.overlayHidden, false, 'the palette stays open so the reader can search again');

    // 6. The same row, resolving to what the list showed, opens the chat.
    answer.open = { kind: 'telegram', peer: 'channel:900', post: 0 };
    await page.click('#palette-results .palette-row');
    await page.waitForFunction(() => $('#overlay').hidden === true);
    const opened = await page.evaluate(() => state.active);
    assert.equal(opened, 'channel:900', `the matching result opens its chat: ${opened}`);

    // 7. A resolve that answers after the reader moved on must do nothing: not
    // close the newer palette, not navigate in it. The search query changes
    // while the open-link request is in flight.
    await page.evaluate(() => { openSearch(); setSearchScope('public'); });
    answer = {
      status: 200,
      body: { query: 'late', results: [{ kind: 'channel', id: 900, title: 'Theirs', username: 'theirs_news', joinable: true }] },
    };
    await page.evaluate(() => { $('#palette-input').value = ''; });
    await page.type('#palette-input', 'late');
    await page.waitForFunction(() => document.querySelectorAll('#palette-results .palette-row').length === 1);
    let releaseOpen;
    const heldOpen = new Promise((resolve) => { releaseOpen = resolve; });
    page.removeAllListeners('request');
    page.on('request', async (req) => {
      const url = new URL(req.url());
      if (url.pathname === '/api/open-link') {
        await heldOpen; // the reader moves on before the answer arrives
        req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ kind: 'telegram', peer: 'channel:900', post: 0 }) });
        return;
      }
      if (url.pathname === '/api/search/public') {
        req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(answer.body) });
        return;
      }
      req.continue();
    });
    const activeBefore = await page.evaluate(() => state.active);
    await page.click('#palette-results .palette-row');
    await wait(150);
    // The reader types a new query and the palette is still open.
    await page.evaluate(() => { $('#palette-input').value = ''; $('#palette-input').dispatchEvent(new Event('input', { bubbles: true })); });
    releaseOpen();
    await wait(600);
    const late = await page.evaluate(() => ({ active: state.active, overlayHidden: $('#overlay').hidden }));
    assert.equal(late.active, activeBefore, `a late resolve navigated the palette: ${JSON.stringify(late)}`);
    assert.equal(late.overlayHidden, false, 'a late resolve closed the palette the reader was using');

    // 8. The wait belongs to the account that earned it. A switch has to end it,
    // or the next account is shown a countdown for a limit it never hit and the
    // timer resumes a search that belongs to the previous session. The switch
    // goes through enterApp, which is where a session is adopted - not through
    // leaving a chat, which is a different transition.
    const switched = await page.evaluate(async () => {
      const arm = () => {
        state.worldWaitUntil = Date.now() + 60000;
        state.worldWaitTimer = setTimeout(() => {}, 60000);
      };
      const original = state.status.self.id;
      arm();
      state.status = { ...state.status, self: { ...state.status.self, id: original + 1 } };
      await enterApp();
      const afterSwitch = { until: state.worldWaitUntil, timerCleared: state.worldWaitTimer === null };
      // A reconnect with the same account is not a switch: the wait it is still
      // serving has to survive it.
      arm();
      await enterApp();
      const afterReconnect = { until: state.worldWaitUntil };
      // The reverse: ending the previous account's wait must not leave the
      // mechanism dead. The new session earns its own wait, and it is shown.
      arm();
      const fresh = beginWorldSearch('new account query');
      const afterNewWait = { until: state.worldWaitUntil, phase: fresh.phase, wait: fresh.wait };
      state.worldWaitUntil = 0;
      clearTimeout(state.worldWaitTimer);
      state.worldWaitTimer = null;
      state.worldWaitUntil = 0;
      clearTimeout(state.worldWaitTimer);
      state.worldWaitTimer = null;
      state.status = { ...state.status, self: { ...state.status.self, id: original } };
      return { afterSwitch, afterReconnect, afterNewWait, now: Date.now() };
    });
    assert.equal(switched.afterSwitch.until, 0, `an account switch left the previous wait behind: ${JSON.stringify(switched)}`);
    assert.equal(switched.afterSwitch.timerCleared, true, `an account switch left the previous wait timer armed: ${JSON.stringify(switched)}`);
    assert.ok(switched.afterReconnect.until > switched.now, `a reconnect with the same account dropped a wait it was still serving: ${JSON.stringify(switched)}`);
    assert.ok(switched.afterNewWait.until > switched.now,
      `after a switch the new account's own wait was not picked up: ${JSON.stringify(switched)}`);
    assert.equal(switched.afterNewWait.phase, 'waiting',
      `after a switch the new account's own wait was not shown as a wait: ${JSON.stringify(switched)}`);
    assert.ok(switched.afterNewWait.wait >= 1,
      `after a switch the new account's own wait had no countdown: ${JSON.stringify(switched)}`);

    assert.deepEqual(errors, [], `page errors: ${errors.join(' | ')}`);
    // An installed window can only reach the core through scoped IPC. An
    // HTTP-only stub would let an accidental relative fetch pass unnoticed.
    const desktop = await browser.newPage();
    await desktop.evaluateOnNewDocument(() => {
      const scope = 'a'.repeat(32);
      window.remote = [];
      window.direct = [];
      const fetchPage = window.fetch;
      window.fetch = (path, options) => {
        if (String(path).startsWith('/api/search/')) {
          direct.push(path);
          return Promise.reject(new Error('No core on the packaged page origin'));
        }
        return fetchPage(path, options);
      };
      window.ipc = { postMessage(raw) {
        const req = JSON.parse(raw);
        const url = new URL(req.path, location.href);
        const reply = (body, status = 200) => queueMicrotask(() =>
          window.__unoReply(req.id, status, body, req.account_scope));
        if (url.pathname === '/api/accounts/bootstrap') return reply({
          active: 'primary', scope, profiles: [{ id: 'primary', label: 'Test' }],
        });
        if (url.pathname === '/api/state') return reply({ state: 'ready', self: { id: 90 }, configured: true });
        if (url.pathname === '/api/dialogs') return reply({ dialogs: [] });
        if (!url.pathname.startsWith('/api/search/')) return reply({});
        remote.push([url.pathname, req.method, req.account_scope, url.searchParams.get('q')]);
        if (url.searchParams.get('q') === 'wait') return reply({ retry_after: 60 }, 429);
        if (url.searchParams.get('q') === 'held') { window.held = reply; return; }
        if (url.pathname === '/api/search/public') return reply({
          results: [{ kind: 'channel', id: 17, title: 'Desktop result', username: 'test_channel' }],
        });
        reply({ hits: [{ peer_key: 'user:9', msg_id: 45, text: 'Desktop hit' }] });
      } };
    });
    await desktop.goto(TARGET.split('#')[0], { waitUntil: 'domcontentloaded' });
    await desktop.waitForFunction(() => state.status?.state === 'ready');
    const native = await desktop.evaluate(async () => {
      openSearch();
      setSearchScope('public');
      beginWorldSearch('public & more');
      await runWorldSearch();
      const directory = state.worldSnapshot.results[0]?.id;
      beginWorldSearch('held');
      const sent = runWorldSearch();
      beginWorldSearch('new');
      window.held?.({ results: [{ kind: 'user', id: 22, title: 'Stale' }] });
      await sent;
      const stale = state.worldSnapshot.results.length;
      beginWorldSearch('wait');
      await runWorldSearch();
      await runWorldSearch();
      const wait = state.worldSnapshot.wait;
      setSearchScope('everywhere');
      beginEverywhereSearch('message');
      await runEverywhereSearch();
      const hit = state.everywhereSnapshot.hits[0]?.msg_id;
      beginEverywhereSearch('wait');
      await runEverywhereSearch();
      await runEverywhereSearch();
      return { directory, hit, stale, wait, otherWait: state.everywhereSnapshot.wait, remote, direct };
    });
    assert.deepEqual(native.direct, [], 'no desktop search used a direct fetch');
    assert.deepEqual(native.remote, [
      ...['public & more', 'held', 'wait'].map(q => ['/api/search/public', 'GET', 'a'.repeat(32), q]),
      ...['message', 'wait'].map(q => ['/api/search/everywhere', 'GET', 'a'.repeat(32), q]),
    ]);
    assert.deepEqual([native.directory, native.hit, native.stale, native.wait, native.otherWait], [17, 45, 0, 60, 60]);
    // Hold real renderer continuations across query replacement. Only the
    // rate limit crosses that boundary, never rows or another session's wait.
    for (const scope of ['public', 'everywhere']) {
      const proof = await desktop.evaluate(async scope => {
        const directory = scope === 'public';
        const begin = directory ? beginWorldSearch : beginEverywhereSearch;
        const run = directory ? runWorldSearch : runEverywhereSearch;
        const deadline = () => directory ? state.worldWaitUntil : state.everywhereWaitUntil;
        const pending = [];
        const realApi = window.api;
        const now = Date.now;
        const original = state.status;
        try {
          retireRemoteSearch();
          state.searchScope = scope;
          Date.now = () => 100000;
          window.api = (path, ...args) => {
            if (!path.startsWith('/api/search/')) return realApi(path, ...args);
            return new Promise((resolve, reject) => pending.push({ resolve, reject }));
          };
          const request = q => { begin(q); return run(); };
          const first = request('one');
          const second = request('two');
          const third = request('three');
          const current = begin('four');
          pending[0].reject({ status: 429, retryAfter: 30 });
          await first;
          pending[1].reject({ status: 429, retryAfter: 5 });
          await second;
          pending[2].resolve({ results: [{ id: 9, kind: 'user' }], hits: [{ peer_key: 'user:9', msg_id: 45 }] });
          await third;
          const saved = deadline();
          const retry = run();
          const attempts = pending.length;
          pending[3]?.resolve({});
          await retry;
          const blocked = { attempts, saved, wait: current.wait, phase: current.phase,
            rows: (directory ? current.results : current.hits).length };
          retireRemoteSearch();
          const old = request('old account');
          const last = pending.at(-1);
          handleEvent('state', { ...original, self: { ...original.self, id: 999999 } });
          handleEvent('state', original);
          last.reject({ status: 429, retryAfter: 90 });
          await old;
          const afterSwitch = deadline();
          // The account reset closes the palette - it closes every overlay - so
          // the reader opens it again before searching. Without this the fresh
          // query is refused by the palette check in the snapshot predicate, and
          // the case measures a closed palette rather than a search.
          openSearch();
          setSearchScope(scope);
          const before = pending.length;
          const fresh = request('current account');
          pending.at(-1).resolve({ hits: [], results: [] });
          await fresh;
          return { blocked, afterSwitch, freshRequests: pending.length - before };
        } finally {
          Date.now = now;
          window.api = realApi;
          retireRemoteSearch();
        }
      }, scope);
      assert.deepEqual(proof, {
        blocked: { attempts: 3, saved: 130000, wait: 30, phase: 'waiting', rows: 0 },
        afterSwitch: 0, freshRequests: 1,
      }, scope + ' keeps the longest same-session wait only');
    }
    await desktop.close();
    console.log('PASS search world: local typing never asks Telegram, the groups stay apart, ' +
      'a cut list says it was cut, an empty answer says nothing matched, a rate limit shows its number, ' +
      'and a reassigned username is refused.');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error('FAIL search world:', err && err.message ? err.message : err);
  process.exit(1);
});
