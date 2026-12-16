const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

// A shared Telegram folder link opens a dialog that names the folder and its
// chats before anything is joined. The person can untick chats, the join posts
// only the ticked peers, a second visit offers the chats added since, an
// already-added folder opens from the dialog, and failures stay in the dialog.
const MOVIES = {
  title: 'Movies', emoticon: '🎬', already: false,
  peers: [
    { key: 'channel:301', title: 'Movie Hub', kind: 'channel' },
    { key: 'channel:302', title: 'Cinema Club', kind: 'channel', group: true },
    { key: 'channel:303', title: 'Trailers', kind: 'channel' },
  ],
};
const REJOIN = {
  title: 'Series', already: true, filter_id: 9,
  peers: [
    { key: 'channel:402', title: 'Show B', kind: 'channel' },
    { key: 'channel:401', title: 'Show A', kind: 'channel', already: true },
  ],
};
const JOINED = {
  title: 'Series', already: true, filter_id: 9,
  peers: [
    { key: 'channel:401', title: 'Show A', kind: 'channel', already: true },
  ],
};
const MOVIE_LINK = 'https://t.me/addlist/-FWtNsU5Ys44MTI1';

async function waitPosts(posts, count) {
  for (let i = 0; i < 120 && posts.length < count; i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(posts.length, count, `expected ${count} join request(s), saw ${posts.length}`);
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const base = process.argv[2] || 'http://127.0.0.1:8901/#peer=user:1';

    const openPage = async (lang) => {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      await page.setViewport({ width: 980, height: 760 });
      await page.evaluateOnNewDocument((l) => localStorage.setItem('uno-lang', l), lang);
      const posts = [];
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.setRequestInterception(true);
      page.on('request', (req) => {
        const path = new URL(req.url()).pathname;
        if (path === '/api/folder-link/preview') {
          const body = JSON.parse(req.postData() || '{}');
          if (String(body.url).includes('broken')) {
            return req.respond({ status: 502, contentType: 'application/json',
              body: JSON.stringify({ error: 'That folder link has no valid destination.' }) });
          }
          const fixture = String(body.url).includes('Joined') ? JOINED
            : String(body.url).includes('Already') ? REJOIN : MOVIES;
          return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(fixture) });
        }
        if (path === '/api/folder-link/join') {
          const body = JSON.parse(req.postData() || '{}');
          if (String(body.url).includes('BrokenJoin')) {
            return req.respond({ status: 502, contentType: 'application/json',
              body: JSON.stringify({ error: 'That folder could not be joined.' }) });
          }
          posts.push(body);
          return req.respond({ status: 200, contentType: 'application/json',
            body: JSON.stringify({ joined: body.peers.length }) });
        }
        return req.continue();
      });
      await page.goto(base, { waitUntil: 'networkidle2' });
      await page.waitForSelector('#chatlist .row[data-peer="user:1"]', { visible: true });
      await page.waitForSelector('#folder-link', { hidden: true });
      return { page, posts, errors };
    };

    const { page, posts, errors } = await openPage('en');

    // The dialogs are wired once and start closed.
    assert.equal(await page.$eval('#folder-link', (el) => el.open), false);
    await page.evaluate((url) => openLink(url), MOVIE_LINK);
    await page.waitForSelector('#folder-link[open]');
    await page.waitForFunction(() => document.querySelectorAll('#folder-link-list .folder-link-row').length === 3);

    const preview = await page.$eval('#folder-link', (el) => ({
      title: el.querySelector('#folder-link-title').textContent,
      sub: el.querySelector('#folder-link-sub').textContent,
      note: el.querySelector('#folder-link-note').textContent,
      icon: el.querySelector('#folder-link-icon').textContent,
      rows: [...el.querySelectorAll('.folder-link-row')].map((row) => ({
        key: row.dataset.key,
        name: row.querySelector('.folder-link-name').textContent,
        nameDir: row.querySelector('.folder-link-name').dir,
        kind: row.querySelector('.folder-link-kind').textContent,
        checked: row.querySelector('input').checked,
        disabled: row.querySelector('input').disabled,
        joined: row.dataset.joined === 'true',
      })),
      join: el.querySelector('#folder-link-join').textContent,
      joinDisabled: el.querySelector('#folder-link-join').disabled,
      allChecked: el.querySelector('#folder-link-all').checked,
      toolbarHidden: el.querySelector('#folder-link-toolbar').hidden,
      count: el.querySelector('#folder-link-count').textContent,
      focused: document.activeElement.id,
    }));
    assert.equal(preview.title, 'Movies');
    assert.equal(preview.sub, '3 chats');
    assert.equal(preview.note, 'Choose the chats you want to join.');
    assert.equal(preview.icon, '🎬');
    assert.deepEqual(preview.rows, [
      { key: 'channel:301', name: 'Movie Hub', nameDir: 'auto', kind: 'Channel', checked: true, disabled: false, joined: false },
      { key: 'channel:302', name: 'Cinema Club', nameDir: 'auto', kind: 'Group', checked: true, disabled: false, joined: false },
      { key: 'channel:303', name: 'Trailers', nameDir: 'auto', kind: 'Channel', checked: true, disabled: false, joined: false },
    ]);
    assert.equal(preview.join, 'Join folder');
    assert.equal(preview.joinDisabled, false);
    assert.equal(preview.allChecked, true);
    assert.equal(preview.toolbarHidden, false);
    assert.equal(preview.count, '3 / 3');
    assert.equal(preview.focused, 'folder-link-title', 'the folder title takes focus when the preview lands');
    assert.deepEqual(posts, [], 'previewing joins nothing');

    // Unticking a chat changes the button and the select-all state.
    await page.click('.folder-link-row[data-key="channel:302"] input');
    let button = await page.$eval('#folder-link', (el) => ({
      text: el.querySelector('#folder-link-join').textContent,
      disabled: el.querySelector('#folder-link-join').disabled,
      all: el.querySelector('#folder-link-all').checked,
      partial: el.querySelector('#folder-link-all').indeterminate,
      count: el.querySelector('#folder-link-count').textContent,
    }));
    assert.deepEqual(button, { text: 'Join 2', disabled: false, all: false, partial: true, count: '2 / 3' });

    // A synthetic DOM click on Join must not post anything.
    await page.evaluate(() => document.querySelector('#folder-link-join').click());
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(posts, [], 'a synthetic click cannot join chats');
    assert.equal(await page.$eval('#folder-link', (el) => el.open), true);

    // A partial selection becomes all, then none, then all again.
    await page.click('#folder-link-all');
    button = await page.$eval('#folder-link', (el) => ({
      disabled: el.querySelector('#folder-link-join').disabled,
      checked: [...el.querySelectorAll('.folder-link-row input')].map((i) => i.checked),
      all: el.querySelector('#folder-link-all').checked,
    }));
    assert.deepEqual(button, { disabled: false, checked: [true, true, true], all: true });
    await page.click('#folder-link-all');
    button = await page.$eval('#folder-link', (el) => ({
      disabled: el.querySelector('#folder-link-join').disabled,
      checked: [...el.querySelectorAll('.folder-link-row input')].map((i) => i.checked),
      text: el.querySelector('#folder-link-join').textContent,
      count: el.querySelector('#folder-link-count').textContent,
    }));
    assert.deepEqual(button, { disabled: true, checked: [false, false, false], text: 'Join folder', count: '0 / 3' });
    await page.click('#folder-link-all');
    button = await page.$eval('#folder-link', (el) => ({
      disabled: el.querySelector('#folder-link-join').disabled,
      checked: [...el.querySelectorAll('.folder-link-row input')].map((i) => i.checked),
    }));
    assert.deepEqual(button, { disabled: false, checked: [true, true, true] });

    // Untick Cinema Club again and join; only the ticked keys are posted.
    await page.click('.folder-link-row[data-key="channel:302"] input');
    await page.click('#folder-link-join');
    await page.waitForFunction(() => !document.querySelector('#folder-link').open);
    await waitPosts(posts, 1);
    assert.deepEqual(posts[0], { url: MOVIE_LINK, peers: ['channel:301', 'channel:303'] });
    await page.waitForFunction(() => document.querySelector('#toasts').textContent.includes('Joined the folder.'));

    // A second visit to a folder already in the list offers its new chats.
    await page.evaluate(() => openLink('https://t.me/addlist/AlreadyFolder'));
    await page.waitForSelector('#folder-link[open]');
    await page.waitForFunction(() => document.querySelectorAll('#folder-link-list .folder-link-row').length === 2);
    const rejoin = await page.$eval('#folder-link', (el) => ({
      title: el.querySelector('#folder-link-title').textContent,
      sub: el.querySelector('#folder-link-sub').textContent,
      note: el.querySelector('#folder-link-note').textContent,
      rows: [...el.querySelectorAll('.folder-link-row')].map((row) => ({
        key: row.dataset.key,
        kind: row.querySelector('.folder-link-kind').textContent,
        checked: row.querySelector('input').checked,
        disabled: row.querySelector('input').disabled,
        joined: row.dataset.joined === 'true',
      })),
      join: el.querySelector('#folder-link-join').textContent,
      joinDisabled: el.querySelector('#folder-link-join').disabled,
      toolbarHidden: el.querySelector('#folder-link-toolbar').hidden,
      count: el.querySelector('#folder-link-count').textContent,
    }));
    assert.equal(rejoin.title, 'Series');
    assert.equal(rejoin.sub, '1 new chat');
    assert.equal(rejoin.note, 'This folder is already in your list. Choose any new chats to add.');
    assert.deepEqual(rejoin.rows, [
      { key: 'channel:402', kind: 'Channel', checked: true, disabled: false, joined: false },
      { key: 'channel:401', kind: 'Joined', checked: true, disabled: true, joined: true },
    ]);
    assert.equal(rejoin.join, 'Add chats');
    assert.equal(rejoin.joinDisabled, false);
    assert.equal(rejoin.toolbarHidden, false);
    assert.equal(rejoin.count, '1 / 1');
    await page.click('#folder-link-join');
    await page.waitForFunction(() => !document.querySelector('#folder-link').open);
    await waitPosts(posts, 2);
    assert.deepEqual(posts[1], { url: 'https://t.me/addlist/AlreadyFolder', peers: ['channel:402'] });

    // A folder with nothing left to add opens straight from the dialog.
    await page.evaluate(() => {
      state.chatFolders = { filters: [{ id: 9, title: 'Series', emoticon: '📺' }] };
      renderFolderChips();
    });
    await page.evaluate(() => openLink('https://t.me/addlist/JoinedFolder'));
    await page.waitForSelector('#folder-link[open]');
    await page.waitForFunction(() => document.querySelectorAll('#folder-link-list .folder-link-row').length === 1);
    const joined = await page.$eval('#folder-link', (el) => ({
      sub: el.querySelector('#folder-link-sub').textContent,
      note: el.querySelector('#folder-link-note').textContent,
      join: el.querySelector('#folder-link-join').textContent,
      joinDisabled: el.querySelector('#folder-link-join').disabled,
      toolbarHidden: el.querySelector('#folder-link-toolbar').hidden,
      disabled: el.querySelector('#folder-link-list input').disabled,
      kind: el.querySelector('.folder-link-kind').textContent,
    }));
    assert.deepEqual(joined, {
      sub: 'Already in your folders',
      note: 'This folder is already in your list.',
      join: 'Open folder',
      joinDisabled: false,
      toolbarHidden: true,
      disabled: true,
      kind: 'Joined',
    });
    await page.click('#folder-link-join');
    await page.waitForFunction(() => !document.querySelector('#folder-link').open);
    const opened = await page.evaluate(() => ({
      folder: state.folder,
      chipPressed: document.querySelector('#folders .chip[data-folder="telegram:9"]')?.getAttribute('aria-pressed'),
    }));
    assert.deepEqual(opened, { folder: 'telegram:9', chipPressed: 'true' });
    assert.equal(posts.length, 2, 'opening the folder joins nothing');

    // A failed preview stays in the dialog with its message and Escape closes it.
    await page.evaluate(() => openLink('https://t.me/addlist/broken'));
    await page.waitForSelector('#folder-link[open]');
    await page.waitForFunction(() => document.querySelector('#folder-link-status').textContent.length > 0);
    const failed = await page.$eval('#folder-link', (el) => ({
      status: el.querySelector('#folder-link-status').textContent,
      joinDisabled: el.querySelector('#folder-link-join').disabled,
      rows: el.querySelectorAll('.folder-link-row').length,
    }));
    assert.deepEqual(failed, { status: 'That folder link has no valid destination.', joinDisabled: true, rows: 0 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#folder-link').open);

    // A failed join re-enables the button and does not close the dialog.
    await page.evaluate(() => openLink('https://t.me/addlist/BrokenJoin'));
    await page.waitForSelector('#folder-link[open]');
    await page.waitForFunction(() => document.querySelectorAll('#folder-link-list .folder-link-row').length === 3);
    await page.click('#folder-link-join');
    await page.waitForFunction(() => document.querySelector('#folder-link-status').textContent === 'That folder could not be joined.');
    assert.equal(await page.$eval('#folder-link', (el) => el.open), true);
    assert.equal(await page.$eval('#folder-link-join', (el) => el.disabled), false);

    // Cancel leaves without joining.
    await page.click('#folder-link-cancel');
    await page.waitForFunction(() => !document.querySelector('#folder-link').open);
    assert.equal(posts.length, 2);
    assert.deepEqual(errors, []);
    await page.close();

    // Arabic / RTL: labels, direction and layout must hold.
    const ar = await openPage('ar');
    assert.equal(await ar.page.evaluate(() => document.documentElement.dir), 'rtl');
    await ar.page.evaluate((url) => openLink(url), MOVIE_LINK);
    await ar.page.waitForSelector('#folder-link[open]');
    await ar.page.waitForFunction(() => document.querySelectorAll('#folder-link-list .folder-link-row').length === 3);
    const arabic = await ar.page.$eval('#folder-link', (el) => ({
      sub: el.querySelector('#folder-link-sub').textContent,
      note: el.querySelector('#folder-link-note').textContent,
      join: el.querySelector('#folder-link-join').textContent,
      kinds: [...el.querySelectorAll('.folder-link-kind')].map((k) => k.textContent),
      count: el.querySelector('#folder-link-count').textContent,
      rect: (() => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; })(),
    }));
    assert.equal(arabic.sub, '3 محادثات');
    assert.equal(arabic.note, 'اختر المحادثات التي تريد الانضمام إليها.');
    assert.equal(arabic.join, 'الانضمام إلى المجلد');
    assert.deepEqual(arabic.kinds, ['قناة', 'مجموعة', 'قناة']);
    assert.equal(arabic.count, '3 / 3');
    assert.ok(arabic.rect.left >= 0 && arabic.rect.right <= 980 && arabic.rect.top >= 0 && arabic.rect.bottom <= 760,
      'the dialog stays inside the viewport in RTL');
    await ar.page.keyboard.press('Escape');
    await ar.page.waitForFunction(() => !document.querySelector('#folder-link').open);
    assert.deepEqual(ar.errors, []);

    console.log('Folder link: preview, per-chat selection, second visits, open-folder, failures, Escape and Arabic/RTL passed.');
  } finally { await browser.close(); }
})().catch((err) => { console.error(err); process.exitCode = 1; });
