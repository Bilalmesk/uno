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
      req.respond({
        status: answer.status,
        contentType: 'application/json',
        body: JSON.stringify(answer.body),
      });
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

    // 3. An empty answer reads as "nothing matched that name", not as a broken
    // search.
    answer = { status: 200, body: { query: 'zzz', results: [] } };
    await page.evaluate(() => { $('#palette-input').value = ''; });
    await page.type('#palette-input', 'zzz');
    await page.waitForFunction(() => /Nothing matched that name/.test($('#palette-results').textContent));
    const empty = await page.$eval('#palette-results', (n) => n.textContent);
    assert.match(empty, /Nothing matched that name/, `an empty directory answer: ${empty}`);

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

    assert.deepEqual(errors, [], `page errors: ${errors.join(' | ')}`);
    console.log('PASS search world: local typing never asks Telegram, the groups stay apart, ' +
      'an empty answer says nothing matched, a rate limit shows its number, and a reassigned username is refused.');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error('FAIL search world:', err && err.message ? err.message : err);
  process.exit(1);
});
