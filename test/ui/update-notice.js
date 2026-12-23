const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const { overflow } = require('./overflow');

(async () => {
  const b = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const page = await b.newPage();
  // The server sends only the marked summary. Keep this EN/AR fixture shaped
  // like the grouped at-a-glance block, with literal untrusted markup in it.
  const summaryNotes = [
    '## This build at a glance',
    '',
    '### Chats and folders',
    '- Faster chat search',
    '- الصور تظهر بشكل أوضح',
    '',
    '### الوسائط والتنزيلات',
    '![Uno logo](https://raw.githubusercontent.com/Bilalmesk/uno/main/web/static/mark.png)',
    '- <img src=example> A download says when it is waiting.',
    '- <script>window.notesExecuted = true</script>',
    '- [Unsafe](https://example.invalid/)',
  ].join('\n');
  // The second scenario's notes: the known download rows, and beside them a
  // bullet that merely mentions the installer plus its neighbour. Only the rows
  // go; the section stays.
  const installerNotes = [
    '## Install Uno',
    '',
    '- **Windows Setup:** [Uno-Setup-0.1.81.exe](https://github.com/Bilalmesk/uno/releases/download/v0.1.81/Uno-Setup-0.1.81.exe)',
    '- **Windows MSI installer:** [uno-0.1.81-x64.msi](https://github.com/Bilalmesk/uno/releases/download/v0.1.81/uno-0.1.81-x64.msi)',
    '- **Release manifest and checksums:** [release-manifest.txt](https://github.com/Bilalmesk/uno/releases/download/v0.1.81/release-manifest.txt)',
    '',
    '## What changed',
    '',
    '- **The installer now keeps your settings.** Setup remembers the folder you chose.',
    '- **A bullet beside it survives too.**',
  ].join('\n');
  let notesBody = summaryNotes;
  const headingTitles = ['This build at a glance', 'Chats and folders', 'الوسائط والتنزيلات'];
  // The renderer is a whitelist now: a bare <img src=example> is dropped because
  // its address is not https, a <script> is dropped with its text, and a markdown
  // link keeps its words in the sentence while its address becomes a row.
  const bulletTexts = [
    'Faster chat search', 'الصور تظهر بشكل أوضح', 'A download says when it is waiting.', 'Unsafe',
  ];
  let current = '0.1.50';
  let holdNextLatest = false;
  let heldLatest = null;
  const requested = [];
  // Every request that would leave the machine is recorded and refused: a note
  // must not be able to tell a stranger that it was opened.
  const foreign = [];
  try {
    await page.setRequestInterception(true);
    page.on('request', async (request) => {
      const url = new URL(request.url());
      // data: and blob: addresses are the page's own bytes, not a host.
      if ((url.protocol === 'http:' || url.protocol === 'https:') &&
          url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
        foreign.push(request.url());
        return request.abort();
      }
      const p = url.pathname;
      let body;
      if (p === '/api/about') body = { name: 'Uno', version: current };
      else if (p === '/api/updates/latest') {
        requested.push('latest');
        if (holdNextLatest) {
          holdNextLatest = false;
          body = await new Promise(resolve => { heldLatest = resolve; });
        } else body = current === '0.1.50'
          ? { current, available: { version: '0.1.51', notes: notesBody, url: 'https://example.invalid/' } }
          : { current };
      } else if (p === '/api/updates/current') {
        requested.push('installed');
        body = { version: current, notes: notesBody };
      } else return request.continue();
      await request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    });
    await page.evaluateOnNewDocument(() => {
      window.updateTestOpened = '';
      window.open = (url) => { window.updateTestOpened = url; return null; };
    });
    await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
    await page.waitForSelector('#update-notice', { visible: true });
    assert.equal(await page.evaluate(() => window.updateTestOpened), '', 'no automatic opening of the browser');
    await page.click('#update-notice-open');
    await page.waitForSelector('#update-details[open]');
    assert.deepEqual(await page.$$eval('#update-details-notes :is(h2, h3)', els => els.map(el => el.textContent)), headingTitles);
    assert.deepEqual(await page.$$eval('#update-details-notes ul:not(.notes-links) li', els => els.map(el => el.textContent)), bulletTexts);
    // Nothing outside the whitelist reaches the page, and the address of a link
    // is never part of the sentence: it lives in a row of its own.
    assert.equal(await page.$('#update-details-notes img, #update-details-notes script'), null);
    const linkRows = await page.$$eval('#update-details-notes .notes-links a', els => els.map(el => ({ href: el.getAttribute('href'), rel: el.getAttribute('rel'), text: el.textContent })));
    assert.deepEqual(linkRows, [
      { href: 'https://raw.githubusercontent.com/Bilalmesk/uno/main/web/static/mark.png', rel: 'noopener noreferrer', text: 'Picture in the release notes · Uno logo' },
      { href: 'https://example.invalid/', rel: 'noopener noreferrer', text: 'Unsafe' },
    ], 'each address is a row of its own, the picture included, and none is a URL in the sentence');
    assert.equal(await page.$eval('#update-details-notes', el => el.textContent.includes('example.invalid')), false,
      'the address never appears in the prose');
    assert.equal(await page.evaluate(() => window.notesExecuted), undefined, 'literal script markup must not execute');
    for (const outside of ['Install Uno', 'Uno-Setup-', 'Full changes', '<!--']) {
      assert.equal(await page.$eval('#update-details-notes', (el, text) => el.textContent.includes(text), outside), false,
        `${outside} must stay out of the in-app summary`);
    }
    // HTTPS is not a trust policy: a picture in a note is a row until the reader
    // presses it, and until then nothing at all leaves the machine.
    assert.deepEqual(foreign, [], `opening the notes fetches nothing from another host: ${foreign.join(', ')}`);
    assert.equal(await page.$('#update-details-notes img'), null, 'no picture is drawn, so none is fetched');
    assert.equal(await page.$('#update-details-notes .notes-image'), null, 'and there is no image element to press either');
    await page.click('#update-release-page');
    assert.equal(await page.evaluate(() => window.updateTestOpened), 'https://github.com/Bilalmesk/uno/releases/tag/v0.1.51');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement.id === 'update-notice-open');
    await page.click('#update-dismiss');
    await page.reload({ waitUntil: 'networkidle2' });
    assert.ok(await page.$eval('#update-notice', el => el.hidden));
    assert.deepEqual(requested, ['latest']);

    current = '0.1.51';
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForFunction(() => document.querySelector('#update-notice-title').textContent.includes('Uno was updated'));
    await page.click('#update-notice-open');
    await page.waitForSelector('#update-details-notes :is(h2, h3)');
    assert.deepEqual(await page.$$eval('#update-details-notes :is(h2, h3)', els => els.map(el => el.textContent)), headingTitles);
    assert.deepEqual(await page.$$eval('#update-details-notes ul:not(.notes-links) li', els => els.map(el => el.textContent)), bulletTexts);
    assert.equal(await page.$('#update-details-notes script, #update-details-notes img'), null);
    assert.equal(await page.evaluate(() => window.notesExecuted), undefined, 'literal script markup must not execute');
    assert.equal(await page.$eval('#update-details-notes', el => el.querySelectorAll('details, summary').length), 0);
    assert.equal(await page.$eval('#update-details-notes ul:not(.notes-links) li:nth-child(2)', el => getComputedStyle(el).direction), 'rtl');
    assert.equal(await page.$$eval('#update-details-notes :is(h2, h3)', els => getComputedStyle(els[2]).direction), 'rtl');
    await page.setViewport({ width: 360, height: 480 });
    const details = await overflow(page, '#update-details');
    assert.equal(details.horizontal, false, JSON.stringify(details));
    await page.setViewport({ width: 800, height: 600 });
    await page.keyboard.press('Escape');
    await page.reload({ waitUntil: 'networkidle2' });
    assert.ok(await page.$eval('#update-notice', el => el.hidden));
    assert.ok(requested.includes('installed'));
    // The daily check has an off switch, and it is on until someone turns it off.
          // Reading view below 900 hides the sidebar and the gear on it: back first.
      if (await page.evaluate(() => {
        const gear = document.querySelector('#btn-settings');
        return !!gear && gear.getBoundingClientRect().width === 0;
      })) {
        await page.click('#chat-back');
        await page.waitForFunction(() => !document.querySelector('#app').classList.contains('reading'));
      }
      await page.click('#btn-settings');
    await page.click('#settings-tab-updates');
    await page.waitForSelector('#update-auto', { visible: true });
    const auto = () => page.$eval('#update-auto', (el) => el.checked);
    assert.equal(await auto(), true, 'the daily check is on by default');
    await page.click('#update-auto');
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(await auto(), false);
    assert.equal(await page.evaluate(() => localStorage.getItem('uno-release-auto')), '0');
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('.msg');
          // Reading view below 900 hides the sidebar and the gear on it: back first.
      if (await page.evaluate(() => {
        const gear = document.querySelector('#btn-settings');
        return !!gear && gear.getBoundingClientRect().width === 0;
      })) {
        await page.click('#chat-back');
        await page.waitForFunction(() => !document.querySelector('#app').classList.contains('reading'));
      }
      await page.click('#btn-settings');
    await page.click('#settings-tab-updates');
    await page.waitForSelector('#update-auto', { visible: true });
    assert.equal(await auto(), false, 'turning the daily check off must survive a reload');
    await page.click('#update-auto');
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(await page.evaluate(() => localStorage.getItem('uno-release-auto')), '1');
    const beginCheck = async () => {
      holdNextLatest = true;
      await page.focus('#update-check');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelector('#update-check').disabled);
    };
    const answerCheck = async (version, notes = 'Synthetic update available') => {
      // Browser interception runs in Node, not inside the page.
      for (let i = 0; !heldLatest && i < 200; i++) await new Promise(resolve => setTimeout(resolve, 10));
      assert.equal(typeof heldLatest, 'function', 'manual check reached the mocked network');
      const reply = heldLatest;
      heldLatest = null;
      reply({ current, available: { version, notes } });
      await page.waitForFunction(() => !document.querySelector('#update-check').disabled);
    };
    const focused = () => page.evaluate(() => document.activeElement.id);
    const noUnexpectedDialog = async (version, focusBefore, expectedStatus = '') => {
      await page.waitForFunction(v => document.querySelector('#update-notice-title').textContent.includes(v) ||
        document.querySelector('#update-details').open, {}, version);
      assert.equal(await page.$eval('#update-details', el => el.open), false, 'a retired Settings check must not open a modal');
      assert.ok(await page.$eval('#update-notice', el => !el.hidden), 'late result belongs in the available-update notice');
      assert.equal(await page.$eval('#update-check-status', el => el.textContent), expectedStatus, 'the late response leaves any newer Settings feedback intact');
      assert.equal(await focused(), focusBefore, 'a late nonmodal notice must not move focus');
    };
    // Exercise navigation first so the red control reports a direct assertion
    // instead of timing out while waiting for the broken return-focus behavior.
    await beginCheck();
    await page.click('#settings-tab-appearance');
    await page.click('#settings-tab-updates');
    const tabFocus = await focused();
    await answerCheck('0.1.52');
    await noUnexpectedDialog('0.1.52', tabFocus);

    await beginCheck();
    await page.keyboard.press('Escape');
    await page.waitForSelector('#settings:not([open])');
          // Reading view below 900 hides the sidebar and the gear on it: back first.
      if (await page.evaluate(() => {
        const gear = document.querySelector('#btn-settings');
        return !!gear && gear.getBoundingClientRect().width === 0;
      })) {
        await page.click('#chat-back');
        await page.waitForFunction(() => !document.querySelector('#app').classList.contains('reading'));
      }
      await page.click('#btn-settings');
    await page.click('#settings-tab-updates');
    const reopenFocus = await focused();
    await answerCheck('0.1.53');
    await noUnexpectedDialog('0.1.53', reopenFocus);

    // Keep Settings and the Updates tab open while a keyboard user moves to
    // another control and changes a preference. This check no longer owns focus.
    await beginCheck();
    await page.keyboard.down('Shift');
    await page.keyboard.press('Tab');
    await page.keyboard.up('Shift');
    assert.equal(await focused(), 'update-auto', 'backward Tab moves off the disabled Check button');
    await page.keyboard.press('Space');
    assert.equal(await auto(), false);
    assert.equal(await page.evaluate(() => localStorage.getItem('uno-release-auto')), '0');
    await answerCheck('0.1.54');
    await noUnexpectedDialog('0.1.54', 'update-auto', 'Daily check off. The button still works.');
    assert.equal(await page.evaluate(() => localStorage.getItem('uno-release-auto')), '0', 'late result leaves the saved preference unchanged');

    for (const dismiss of ['Escape', 'close-button']) {
      await beginCheck();
      await answerCheck('0.1.54');
      await page.waitForSelector('#update-details[open]');
      assert.ok(await page.$eval('#update-details', el => el.contains(document.activeElement)), 'dialog receives the keyboard');
      if (dismiss === 'Escape') await page.keyboard.press('Escape');
      else await page.click('#update-close');
      await page.waitForFunction(() => document.activeElement.id === 'update-check', { timeout: 4000 });
      assert.equal(await page.$eval('#settings', el => el.open), true, 'only release details closed');
      await page.keyboard.down('Shift');
      await page.keyboard.press('Tab');
      await page.keyboard.up('Shift');
      assert.equal(await focused(), 'update-auto', 'ordinary backward Tab resumes inside Updates');
      await page.keyboard.press('Tab');
      assert.equal(await focused(), 'update-check', 'ordinary forward Tab resumes inside Updates');
    }
    await beginCheck();
    await answerCheck('0.1.55');
    await page.waitForSelector('#update-details[open]');
    await page.evaluate(async () => {
      const dlg = document.querySelector('#update-details');
      const closed = new Promise(resolve => dlg.addEventListener('close', resolve, { once: true }));
      dlg.close();
      document.querySelector('#update-auto').focus();
      await closed;
    });
    assert.equal(await focused(), 'update-auto', 'a newer focus decision wins over dialog return');
    assert.equal(await page.evaluate(() => window.updateTestOpened), '', 'late or manual results never launch a browser');
    // With no inline notes (for example a malformed marked body), the dialog
    // says where the notes are and keeps the exact-version GitHub button.
    await beginCheck();
    await answerCheck('0.1.56', '');
    await page.waitForSelector('#update-details[open]');
    assert.equal(await page.$eval('#update-details-notes', el => el.textContent.trim()), 'Read the release notes on GitHub.');
    await page.click('#update-release-page');
    assert.equal(await page.evaluate(() => window.updateTestOpened), 'https://github.com/Bilalmesk/uno/releases/tag/v0.1.56');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement.id === 'update-check');
    // The update notice and the toast stack share one corner. Before this
    // column existed, both were fixed at the same inset and a toast drew
    // straight across "An update is ready. Restart to install it." - muting a
    // chat while an update waits is an ordinary pair. Neither may cover the
    // other, in either direction and at either width.
    for (const lang of ['en', 'ar']) {
      for (const width of [900, 420]) {
        const stackPage = await b.newPage();
        try {
          await stackPage.setViewport({ width, height: 800 });
          await stackPage.setRequestInterception(true);
          stackPage.on('request', async (request) => {
            const p = new URL(request.url()).pathname;
            let body;
            if (p === '/api/about') body = { name: 'Uno', version: '0.1.50' };
            else if (p === '/api/updates/latest') body = { current: '0.1.50', available: { version: '0.1.51', notes: summaryNotes, url: 'https://example.invalid/' } };
            else if (p === '/api/updates/current') body = { version: '0.1.50', notes: summaryNotes };
            else return request.continue();
            await request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
          });
          await stackPage.evaluateOnNewDocument(l => { localStorage.clear(); localStorage.setItem('uno-lang', l); }, lang);
          await stackPage.goto(process.argv[2], { waitUntil: 'networkidle2' });
          await stackPage.waitForSelector('#update-notice', { visible: true });
          for (const kind of ['a toast', 'a catch-up toast']) {
            const rects = await stackPage.evaluate((k) => {
              document.querySelector('#toasts').replaceChildren();
              if (k === 'a toast') toast('Chat muted');
              else handleEvent('notice', { kind: 'catch-up-fallback', outcome: 'partial', text: 'raw server text must not be displayed' });
              const notice = document.querySelector('#update-notice').getBoundingClientRect();
              const el = document.querySelector('#toasts .toast');
              if (!el) return { missing: true };
              const t = el.getBoundingClientRect();
              return { noticeTop: notice.top, noticeBottom: notice.bottom, toastTop: t.top, toastBottom: t.bottom };
            }, kind);
            assert.equal(rects.missing, undefined, `${lang}@${width}: ${kind} must be drawn with the update notice up`);
            const overlaps = Math.min(rects.noticeBottom, rects.toastBottom) - Math.max(rects.noticeTop, rects.toastTop);
            assert.ok(overlaps <= 0.5,
              `${lang}@${width}: ${kind} must not cover the update notice, notice ${rects.noticeTop}-${rects.noticeBottom} toast ${rects.toastTop}-${rects.toastBottom}`);
            assert.ok(rects.toastTop >= rects.noticeBottom - 0.5,
              `${lang}@${width}: ${kind} must sit under the update notice in the corner stack, notice ${rects.noticeTop}-${rects.noticeBottom} toast ${rects.toastTop}-${rects.toastBottom}`);
          }
        } finally { await stackPage.close(); }
      }
    }
    // A note that talks about the installer is an improvement note, not a
    // download row: only the known rows are replaced, and the bullets beside
    // them stay. The block-level match this replaces would have taken the whole
    // section with it.
    notesBody = installerNotes;
    current = '0.1.50';
    await page.setViewport({ width: 1000, height: 760 });
    // The earlier scenarios dismissed this version's notice: a dismissal is a
    // saved preference, so the third one clears it rather than pretending.
    await page.evaluate(() => {
      localStorage.removeItem('uno-release-dismissed');
      localStorage.removeItem('uno-release-seen');
      localStorage.removeItem('uno-release-checked');
    });
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('#update-notice', { visible: true });
    await page.click('#update-notice-open');
    await page.waitForSelector('#update-details-notes :is(h2, h3)');
    const kept = await page.$$eval('#update-details-notes ul:not(.notes-links) li', els => els.map(el => el.textContent));
    assert.deepEqual(kept, [
      'The installer now keeps your settings. Setup remembers the folder you chose.',
      'A bullet beside it survives too.',
    ], `a bullet that mentions the installer keeps its section and its neighbour: ${kept.join(' | ')}`);
    const notesText = await page.$eval('#update-details-notes', el => el.textContent);
    for (const gone of ['Uno-Setup-0.1.81.exe', 'uno-0.1.81-x64.msi', 'release-manifest.txt']) {
      assert.equal(notesText.includes(gone), false, `${gone} is a download row and is replaced by the installer line`);
    }
    assert.equal(await page.$$eval('#update-details-notes .notes-installer', els => els.map(el => el.textContent).join('')),
      'Installer for this version · 0.1.51', 'the download rows are replaced by one installer line');
    await page.click('#update-close');
    console.log('Update notices: marked release summary, safe release links, saved preference, retired Settings requests, keyboard return focus, and a download row that is a row and not a section passed.');
  } finally { await b.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
