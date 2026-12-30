// The resync's window read, and the events that land while it is in flight.
//
// The merge adopts the reply's window as if nothing happened between the read
// leaving and landing. If a delete arrives from the restored stream in that
// interval, the older reply puts the row back: the reader sees a message they
// watched disappear come back to life.
//
// The interval has to be deterministic or the case proves nothing: a sleep would
// pass whenever the timing fell the wrong way, and a green case on a defect is
// worse than no case. So the fixture holds the window read open at a point the
// harness controls (/test/window-hold), the event is delivered while it is held
// (/test/publish), and only then is the read released (/test/window-release).
//
//   node test/ui/resync-journal.js http://127.0.0.1:PORT/#peer=user:1
const puppeteer = require('puppeteer-core');

const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const url = process.argv[2] || 'http://127.0.0.1:8980/#peer=user:1';
  const root = new URL(url).origin;
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 800 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  const post = (path, body) => page.evaluate(({ root, path, body }) =>
    fetch(root + path, { method: 'POST', body: JSON.stringify(body || {}) }).then((r) => r.json()),
    { root, path, body });

  const waitFor = async (fn, ms, label) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await fn()) return true;
      await sleep(50);
    }
    return false;
  };

  const rowShown = (id) => page.evaluate((id) =>
    !!document.querySelector(`#messages .msg[data-id="${id}"]`), id);
  const generation = () => page.evaluate(() => resyncState.generation);
  // The fixture answers its /test/ routes on POST, so this asks the same way.
  const heldWaiting = () => page.evaluate((root) =>
    fetch(root + '/test/window-state', { method: 'POST', body: '{}' })
      .then((r) => r.json()).then((s) => s.waiting || 0), root);
  // An event can only be delivered to a stream that is open: the page's own
  // reconnect is a separate step from the resync starting, so the case waits for
  // a subscriber rather than assuming one.
  const subscribers = () => page.evaluate((root) =>
    fetch(root + '/test/stream-state', { method: 'POST', body: '{}' })
      .then((r) => r.json()).then((s) => s.subscribers || 0), root);

  // 404 is in the fixture's window for user:1 and the page holds it after the
  // boot read, so a delete of it is a fact the page can be seen to lose and then
  // wrongly regain.
  const SUBJECT = 404;

  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#messages .msg', { visible: true });
    await sleep(600);
    const present = await rowShown(SUBJECT);

    // The gap, then a held window read for the resync that answers it.
    await post('/test/stream-kill');
    const down = await waitFor(async () => (await generation()) > 0, 5000);
    await post('/test/window-hold');
    await post('/test/stream-restore');
    // The resync starts on the stream's reopen and its window read blocks in the
    // fixture: this is the in-flight interval, reached by construction.
    // The hold has to belong to the resync's own window read, not to some other
    // read the page issued on its way back: `running` is the resync's own flag.
    const held = await waitFor(async () =>
      (await heldWaiting()) > 0 && (await subscribers()) > 0 &&
      await page.evaluate(() => resyncState.running === true), 15000);
    const stillThere = await rowShown(SUBJECT);
    const runningAtPublish = await page.evaluate(() => ({ running: resyncState.running, open: state.status?.state }));

    // The event lands while the reply is in flight. It is the newer fact.
    await post('/test/publish', { name: 'delete', payload: { peer_key: 'user:1', ids: [SUBJECT] } });
    const goneByEvent = await waitFor(async () => !(await rowShown(SUBJECT)), 5000);

    // Release: the stale reply is applied on top of a page that has moved on.
    await post('/test/window-release');
    await waitFor(async () => (await heldWaiting()) === 0, 5000);
    await sleep(1500);
    const backAgain = await rowShown(SUBJECT);

    check('the resync window read can be held open, and the event lands inside it',
      present && down && held && stillThere && goneByEvent,
      `row present: ${present}, gap: ${down}, read held: ${held}, row before the event: ${stillThere}, row gone by the event: ${goneByEvent}, at publish: ${JSON.stringify(runningAtPublish)}`);
    check('a delete that landed while the reply was in flight survives the merge',
      present && goneByEvent && !backAgain,
      `row after the release: ${backAgain ? 'back on screen (the stale reply won)' : 'still gone'}`);

    check('no uncaught page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  } catch (err) {
    check('the harness itself completed', false, String((err && err.message) || err).slice(0, 300));
  } finally {
    await post('/test/window-release').catch(() => {});
    await post('/test/stream-restore').catch(() => {});
    await browser.close();
  }

  for (const r of results) console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.detail ? '  [' + r.detail + ']' : ''));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  if (failed) process.exitCode = 1;
})();
