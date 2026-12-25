// A chat where this account cannot post draws no composer: the bar says why
// instead of offering a field that would fail at Send. The three cases that
// matter are the two extremes and the middle one - a channel whose rights never
// arrived must keep its composer, because Telegram sends channel objects with
// no rights at all in a dialog list and treating that as a no would take the
// field away from a channel the account administers.
//
//   node test/ui/channel-composer.js http://127.0.0.1:8901/#peer=channel:901
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: { width: 1280, height: 800 },
  });
  const page = await browser.newPage();
  const url = process.argv[2];
  const base = url.split('#')[0];
  try {
    // A hash-only change does not reload the page, and the chat switch it
    // triggers is a different path from opening a chat cold. Each case here is
    // the cold one, so the page is reloaded rather than trusted to re-render.
    const open = async (peer) => {
      await page.goto(`${base}#peer=${peer}`, { waitUntil: 'networkidle2' });
      await page.reload({ waitUntil: 'networkidle2' });
      await page.waitForSelector('#chat-title');
      await page.waitForFunction(() => (document.querySelector('#chat-title')?.textContent || '').trim() !== '');
    };
    const read = () => page.evaluate(() => {
      const composer = document.querySelector('.composer');
      const bar = document.querySelector('#channel-join');
      return {
        composerShown: !!composer && getComputedStyle(composer).display !== 'none',
        barShown: !!bar && !bar.hidden,
        label: (document.querySelector('#channel-join-label')?.textContent || '').trim(),
        status: (document.querySelector('#channel-join-status')?.textContent || '').trim(),
        joinShown: !!document.querySelector('#channel-join-btn') && !document.querySelector('#channel-join-btn').hidden,
        title: (document.querySelector('#chat-title')?.textContent || '').trim(),
      };
    });

    await open('channel:901');
    let v = await read();
    assert.equal(v.composerShown, false, 'a channel the account cannot post in draws no composer');
    assert.equal(v.barShown, true, 'the bar takes its place');
    assert.equal(v.label, 'You cannot post in this channel', 'the bar names the reason');
    assert.equal(v.status, 'Only admins can post here.', 'the bar says who can');
    assert.equal(v.joinShown, false, 'there is no join button for a channel already subscribed to');

    await open('channel:902');
    v = await read();
    assert.equal(v.composerShown, true, 'a group the account may post in keeps its composer');
    assert.equal(v.barShown, false, 'no bar where posting works');

    await open('channel:903');
    v = await read();
    assert.equal(v.composerShown, true, 'a channel whose rights never arrived keeps its composer');
    assert.equal(v.barShown, false, 'and shows no bar');

    // A hidden composer must not eat a draft. Type into the group that can
    // post, switch to the channel that cannot, and come back: the text is
    // still there, and so is the composer.
    await page.evaluate(() => localStorage.setItem('uno-lang', 'en'));
    await open('channel:902');
    await page.click('#composer');
    await page.type('#composer', 'half written thought');
    await page.evaluate(async () => { await openPeer('channel:901'); });
    await page.waitForFunction(() => (document.querySelector('#chat-title')?.textContent || '').trim() !== '');
    const hidden = await read();
    assert.equal(hidden.composerShown, false, 'the draft does not bring the composer back');
    await page.evaluate(async () => { await openPeer('channel:902'); });
    await page.waitForFunction(() => (document.querySelector('#chat-title')?.textContent || '').trim() !== '');
    const kept = await page.evaluate(() => ({
      draft: document.querySelector('#composer')?.value || '',
      shown: getComputedStyle(document.querySelector('.composer')).display !== 'none',
    }));
    assert.equal(kept.draft, 'half written thought', 'the draft survives a visit to a channel that cannot post');
    assert.equal(kept.shown, true, 'and the composer is back with it');

    // Drive the real scoped dialog-snapshot acceptance with a dummy rights
    // transition, without reopening the group or sending a Telegram request.
    const refreshRights = async (lang) => {
      await page.click('#composer');
      await page.evaluate(() => {
        const field = document.querySelector('#composer');
        if (!field.value) {
          field.value = 'fixture draft';
          field.dispatchEvent(new Event('input', { bubbles: true }));
        }
        field.setSelectionRange(2, 5);
      });
      const result = await page.evaluate(async () => {
        const originalAPI = api;
        const originalScope = accountView.snapshot;
        const current = () => ({
          visible: getComputedStyle(document.querySelector('.composer')).display !== 'none',
          bar: !document.querySelector('#channel-join').hidden,
          cached: state.peers[state.active]?.broadcast_post,
          draft: document.querySelector('#composer').value,
          selection: [document.querySelector('#composer').selectionStart, document.querySelector('#composer').selectionEnd],
          peer: state.active,
          load: state.chatLoad,
          scroll: document.querySelector('#messages').scrollTop,
        });
        const snapshot = (peer, allowed) => ({
          dialogs: state.dialogs.map(d => ({
            ...d, peer: d.peer.key === peer ? {...d.peer, broadcast_post: allowed} : d.peer,
          })),
        });
        const refresh = async (peer, allowed) => {
          const data = snapshot(peer, allowed);
          api = async (path, options) => path === '/api/dialogs' ? data : originalAPI(path, options);
          return fetchDialogSnapshot();
        };
        try {
          const before = current();
          const denyAccepted = await refresh(before.peer, false);
          const denied = current();
          const grantAccepted = await refresh(before.peer, true);
          const granted = current();
          const otherAccepted = await refresh('channel:901', true);
          const other = current();
          // History can carry cleared/revoked rights before the dialog list
          // echoes the same metadata, so a cache-delta comparison is not enough.
          api = originalAPI;
          const history = await originalAPI('/api/messages?peer=' + encodeURIComponent(before.peer));
          const ingest = (allowed, peer = before.peer) => applyHistory(peer, {
            ...history, peers: {...history.peers, [before.peer]: {...state.peers[before.peer], broadcast_post: allowed}},
          }, []);
          ingest(false, 'channel:901');
          const staleHistory = current();
          ingest(false);
          const historyDenied = current();
          const echoDenyAccepted = await refresh(before.peer, false);
          const echoDenied = current();
          ingest(true);
          const historyGranted = current();
          const echoGrantAccepted = await refresh(before.peer, true);
          const echoGranted = current();
          // Hold a response across a synthetic account-scope change.
          const stale = snapshot(before.peer, false);
          let release;
          api = async (path, options) => path === '/api/dialogs'
            ? new Promise(resolve => { release = resolve; }) : originalAPI(path, options);
          const pending = fetchDialogSnapshot();
          accountView.snapshot = {...originalScope, scope:'dummy-retired-rights-scope'};
          release(stale);
          const staleAccepted = await pending;
          accountView.snapshot = originalScope;
          return {before, denied, granted, other, staleHistory, historyDenied, echoDenied, historyGranted, echoGranted, retired:current(), denyAccepted, grantAccepted, otherAccepted, echoDenyAccepted, echoGrantAccepted, staleAccepted};
        } finally {
          accountView.snapshot = originalScope;
          api = originalAPI;
        }
      });
      assert.ok(result.denyAccepted && result.grantAccepted && result.otherAccepted, lang + ' accepted scoped snapshots');
      assert.equal(result.denied.cached, false);
      assert.equal(result.denied.visible, false, lang + ' accepted revocation hides active composer');
      assert.equal(result.denied.bar, true);
      assert.equal(result.granted.cached, true);
      assert.equal(result.granted.visible, true, lang + ' accepted grant restores active composer');
      assert.equal(result.granted.bar, false);
      assert.equal(result.other.visible, true, lang + ' unrelated peer does not hide active composer');
      assert.equal(result.staleHistory.visible, true, lang + ' stale peer history does not hide active composer');
      assert.equal(result.historyDenied.cached, false);
      assert.equal(result.historyDenied.visible, false, lang + ' history-first revocation hides active composer');
      assert.equal(result.historyDenied.bar, true);
      assert.equal(result.echoDenyAccepted, true);
      assert.equal(result.echoDenied.visible, false, lang + ' matching denial snapshot keeps composer hidden');
      assert.equal(result.historyGranted.cached, true);
      assert.equal(result.historyGranted.visible, true, lang + ' history-first grant restores active composer');
      assert.equal(result.historyGranted.bar, false);
      assert.equal(result.echoGrantAccepted, true);
      assert.equal(result.echoGranted.visible, true, lang + ' matching grant snapshot keeps composer visible');
      assert.equal(result.staleAccepted, false, lang + ' retired account snapshot refused');
      assert.equal(result.retired.cached, true);
      assert.equal(result.retired.visible, true);
      for (const state of [result.denied, result.granted, result.other, result.staleHistory, result.historyDenied, result.echoDenied, result.historyGranted, result.echoGranted, result.retired]) {
        assert.equal(state.peer, result.before.peer);
        assert.equal(state.load, result.before.load, lang + ' no conversation reload');
        assert.equal(state.draft, result.before.draft, lang + ' draft survives permission change');
        assert.deepEqual(state.selection, result.before.selection, lang + ' selection retained');
      }
      assert.equal(result.granted.scroll, result.before.scroll, lang + ' fixture reading position retained');
      console.log('ok same-chat posting permission refresh ' + lang);
    };
    await refreshRights('en');

    await page.evaluate(() => localStorage.setItem('uno-lang', 'ar'));
    await open('channel:901');
    v = await read();
    assert.equal(v.composerShown, false, 'the Arabic page hides the composer too');
    assert.equal(v.label, 'لا يمكنك النشر في هذه القناة', 'the bar reads in Arabic');
    await open('channel:902');
    await refreshRights('ar');
    console.log('ok channel-composer');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
