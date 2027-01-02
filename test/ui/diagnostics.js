const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

const url = process.argv[2] || 'http://127.0.0.1:8901/';
const second = 'b'.repeat(32);

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    for (const lang of ['en', 'ar']) {
      const context = await browser.createBrowserContext();
      try {
        await context.overridePermissions(new URL(url).origin, ['clipboard-read', 'clipboard-sanitized-write']);
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', err => errors.push(err.message));
        await page.evaluateOnNewDocument((lang, second) => {
          const active = sessionStorage.supportFixtureProfile || 'primary';
          const scope = active === 'primary' ? 'a'.repeat(32) : second;
          const prefs = active === 'primary' ? 'uno-lang' : 'uno-profile:' + active + ':uno-lang';
          localStorage.setItem(prefs, lang);
          const ready = { state: 'ready', configured: true, self: { id: active === 'primary' ? 41 : 42, first_name: 'Fixture' } };
          const report = {
            // The version the fixture core reports. The test asserts it against
            // the version the stub reads from the core, so a missed bump goes
            // red here instead of drifting a version behind.
            schema: 1, version: '0.1.82', revision: '1abcdef', build: 'revision',
            platform: 'linux', connection: 'ready', counts: { dialogs: 2, peers: active === 'primary' ? 3 : 8 },
            operations: {
              upload: { successes: 1, failures: 2, last_failure: {category: 'refused', elapsed: '1s_to_10s', source_size: 'medium',
                chat: '9f2c1ab4', bytes: 4194304, rpc_code: 400, rpc_name: 'FILE_PART_INVALID',
                error: 'FILE_PART_INVALID: part 2 of 4 at https://cdn.example/file/AQAD1234567890abcdefg/x.png'} },
              thumbnail: { successes: 0, failures: 1, last_failure: {category: 'expired_reference', elapsed: 'under_1s', source_size: 'unknown',
                chat: '01ab77cd', bytes: 0, rpc_code: 400, rpc_name: 'PRIVATE_SYNTHETIC_RPC_NAME',
                error: 'FILE_REFERENCE_EXPIRED: open /fixture/Private Name/user-123_7.jpg: permission denied'} },
            },
            // The last call: Telegram offered one TURN endpoint and it could
            // not be used, so the call stopped at the transport. The address is
            // in the fixture on purpose - it must not survive into the paste.
            calls: { connections: 2, turn_offered: 1, turn_usable: 0, reflector: 1,
              relay_available: false, ice: 'failed', dtls: 'none', stage: 'open_transport',
              address: '203.0.113.9:3478', credential: 'PRIVATE_SYNTHETIC' },
            journal: 'wal',
            data_dir: 'PRIVATE_SYNTHETIC', status: { self: { phone: 'PRIVATE_SYNTHETIC' } },
          };
          window.supportFixture = { paths: [], scope, ready, delay: false, old: false };
          const fixture = window.supportFixture;
          window.ipc = { postMessage(raw) {
            const req = JSON.parse(raw);
            const reply = (status, body) => queueMicrotask(() => window.__unoReply(req.id, status, body, req.account_scope));
            fixture.paths.push(req.path);
            if (req.path === '/api/accounts/bootstrap') return reply(200, { active, scope, profiles: [{id:'primary'}, {id:second}] });
            if (req.account_scope !== scope) return reply(409, {});
            if (req.path === '/api/accounts/select') {
              sessionStorage.supportFixtureProfile = req.body.id;
              return reply(200, { reload: true });
            }
            if (req.path === '/api/state') return reply(200, ready);
            if (req.path === '/api/dialogs') return reply(200, { dialogs: [] });
            if (req.path === '/api/about') return reply(200, {name:'Uno', version:'0.1.58', author:'Fixture', license:'GPL', telegram:''});
            if (req.path === '/api/support-report') {
              const respond = () => {
                fixture.release = null;
                if (fixture.old === 'missing') return reply(404, {});
                if (fixture.old === 'invalid') return reply(200, { status: { private: 'PRIVATE_SYNTHETIC' }, log: ['PRIVATE_SYNTHETIC'] });
                const body = { ...report };
                // The base report carries a journal so an ordinary capture has
                // one. A case that removes it is simulating a core too old to
                // send the field, so it has to leave the body as well: `|| 'wal'`
                // put back the very field the case removed, and the page then
                // described a device it had never measured.
                if (fixture.journal === undefined) delete body.journal;
                else body.journal = fixture.journal;
                if (fixture.callMode === 'absent') delete body.calls;
                if (fixture.callMode === 'none') body.calls = { connections: 0, turn_offered: 0, turn_usable: 0, reflector: 0, relay_available: false };
                if (fixture.callMode === 'malformed') {
                  body.calls = { connections: 9999, turn_offered: -3, turn_usable: 'lots', reflector: 1.5,
                    relay_available: 'yes', ice: '203.0.113.9:3478', dtls: 'PRIVATE_SYNTHETIC', stage: 'user:123' };
                }
                return reply(200, body);
              };
              if (fixture.delay) { fixture.release = respond; return; }
              return respond();
            }
            if (req.path === '/api/log') {
              if (fixture.delayLog) {
                fixture.releaseLog = () => reply(200, { lines: ['synthetic stale private log'] });
                return;
              }
              return reply(200, { lines: ['synthetic explicit local log'] });
            }
            return reply(200, {});
          } };
        }, lang, second);
        const read = () => page.evaluate(() => navigator.clipboard.readText());
        const write = text => page.evaluate(text => navigator.clipboard.writeText(text), text);
        const paths = () => page.evaluate(() => window.supportFixture.paths);
        const preview = () => page.$eval('#support-report-preview', el => el.textContent);
        const copy = () => page.click('#copy-support-report');
        const review = () => page.click('#review-support-report');
        const open = async () => {
          await page.waitForSelector('#btn-settings', { visible: true });
          await page.click('#btn-settings');
          await page.click('#settings-tab-updates');
          await page.waitForSelector('#review-support-report', { visible: true });
        };
        const capture = async (peers, before) => {
          await review();
          await page.waitForSelector('#support-report-preview', { visible: true });
          const text = await preview();
          assert.match(text, lang === 'en' ? /^Support report/ : /^تقرير الدعم/);
          assert.equal(JSON.parse(text.slice(text.indexOf('{'))).version, coreVersion, 'the report named a version the core does not carry');
          assert.equal(JSON.parse(text.slice(text.indexOf('{'))).counts.peers, peers);
          assert.doesNotMatch(text, /PRIVATE_SYNTHETIC|data_dir|phone/);
          // The category alone cannot say why an upload failed; the error text
          // can, and it travels masked.
          assert.match(text, /FILE_PART_INVALID: part 2 of 4/, 'the refused upload lost its error text');
          assert.match(text, /"chat": "9f2c1ab4"/, 'the failed upload lost its chat reference');
          assert.equal(/user:1|user:2|user:41|user:42/.test(text), false, 'a raw peer id reached the reviewed report');
          assert.match(text, /"bytes": 4194304/, 'the failed upload lost its size');
          assert.match(text, /FILE_REFERENCE_EXPIRED/, 'the failed thumbnail lost its error text');
          // A refusal Telegram named travels as its code and exact name beside
          // the text: countable, and still explained when nobody anticipated it.
          assert.match(text, /"rpc_code": 400/, 'the refused upload lost its code');
          assert.match(text, /"rpc_name": "FILE_PART_INVALID"/, 'the refused upload lost its name');
          assert.equal(text.includes('PRIVATE_SYNTHETIC_RPC_NAME'), false, 'a server-supplied refusal name reached the report');
          // A local path names the file it could not open, which can be a
          // chat's own name; the reason stays and the path does not.
          assert.match(text, /permission denied/, 'the local failure lost its reason');
          assert.equal(/Private Name|user-123_7\.jpg|\/fixture/.test(text), false, 'a private path reached the reviewed report');
          assert.match(text, /<redacted path>/, 'the private path was not masked');
          assert.equal(text.includes('AQAD1234567890abcdefg'), false, 'an access hash reached the reviewed report');
          assert.match(text, /https:\/\/cdn\.example\/<redacted>/, 'the media URL was not masked down to its host');
          assert.equal(await read(), before, 'review wrote to clipboard instead of only showing the preview');
          await copy();
          await page.waitForFunction(text => navigator.clipboard.readText().then(copied => copied === text), {}, text);
          return text;
        };

        await page.goto(url, { waitUntil: 'domcontentloaded' });
        // The fixture reports the version the core carries, read from the stub,
        // which reads it from internal/server/server.go. A fixture left behind
        // by a version bump goes red here rather than drifting a version back.
        const coreVersion = await page.evaluate(() => fetch('/test/version').then(r => r.json()).then(b => b.version));
        assert.match(coreVersion, /^[0-9]+\.[0-9]+\.[0-9]+$/, 'the stub did not report a core version');
        await open();
        await write('clipboard before review');
        const first = await capture(3, 'clipboard before review');
        // The last call's summary has to reach the person, so the assertion is
        // on the copied text rather than on the response the page received.
        assert.match(first, /"placed": true/, 'the reviewed report dropped the call summary');
        assert.match(first, /"turn_offered": 1/, 'the reviewed report lost what Telegram offered');
        assert.match(first, /"turn_usable": 0/, 'the reviewed report lost whether the relay was usable');
        assert.match(first, /"relay_available": false/, 'the reviewed report lost the relay verdict');
        assert.match(first, /"ice": "failed"/, 'the reviewed report lost the ICE state');
        assert.match(first, /"stage": "open_transport"/, 'the reviewed report lost the stage the call stopped at');
        assert.equal(/203\.0\.113\.9|3478|PRIVATE_SYNTHETIC/.test(first), false, 'a call address or credential reached the reviewed report');

        // A malformed call block is bounded the same way as every other field.
        await page.evaluate(() => { window.supportFixture.callMode = 'malformed'; });
        const messy = await capture(3, first);
        assert.match(messy, /"placed": true/, 'a malformed call block dropped the summary entirely');
        assert.match(messy, /"connections": null/, 'an out-of-range connection count was not bounded');
        assert.match(messy, /"turn_usable": null/, 'a non-numeric relay count was not bounded');
        assert.match(messy, /"relay_available": false/, 'a non-boolean relay verdict was not bounded');
        assert.match(messy, /"ice": "unknown"/, 'an unknown ICE state did not read as unknown');
        assert.match(messy, /"stage": "unknown"/, 'an unknown stage did not read as unknown');
        assert.equal(/203\.0\.113\.9|user:123|PRIVATE_SYNTHETIC/.test(messy), false, 'free text rode out in the call block');

        // Three states a reader has to tell apart: unknown (older core), no
        // call in this session, and a call with facts.
        await page.evaluate(() => { window.supportFixture.callMode = 'absent'; });
        const older = await capture(3, messy);
        assert.match(older, /"calls": null/, 'a response from before the field existed did not read as unknown');
        await page.evaluate(() => { window.supportFixture.callMode = 'none'; });
        const empty = await capture(3, older);
        assert.match(empty, /"placed": false/, 'a session with no call did not say so plainly');
        // The journal mode is the one fact that separates a slow write from a
        // lost message, so a person is told when it is not write-ahead logging -
        // and is told nothing when it is.
        await page.evaluate(() => { window.supportFixture.callMode = 'normal'; window.supportFixture.journal = 'rollback'; });
        // The warning is the page's own sentence, so it is asserted in the
        // language the page is running in rather than in English always.
        const journalWarning = lang === 'en' ? /asked this device’s database for write-ahead logging/ : /طلب أونو من قاعدة بيانات هذا الجهاز/;
        const rolledBack = await capture(3, empty);
        assert.match(rolledBack, journalWarning, 'a rollback-journal database was not reported to the person');
        assert.match(rolledBack, /"journal": "rollback"/, 'the journal mode did not travel in the report');
        await page.evaluate(() => { window.supportFixture.journal = 'wal'; });
        const healthy = await capture(3, rolledBack);
        assert.equal(journalWarning.test(healthy), false, 'a healthy database still warned about its journal');
        assert.match(healthy, /"journal": "wal"/, 'the journal mode did not travel in the report');

        // Modes that are not a rollback journal carry no sentence, and neither
        // does a core too old to send the field: the page must not describe a
        // device it has not measured.
        let previous = healthy;
        for (const mode of ['off', 'unknown']) {
          await page.evaluate(mode => { window.supportFixture.journal = mode; }, mode);
          // Each capture asserts the clipboard still holds the report the last
          // one copied, so the chain has to carry forward rather than reset.
          previous = await capture(3, previous);
          assert.equal(journalWarning.test(previous), false, `journal ${mode} drew the rollback warning`);
          assert.match(previous, new RegExp(`"journal": "${mode}"`), `journal ${mode} did not travel in the report`);
        }
        await page.evaluate(() => { delete window.supportFixture.journal; });
        const absent = await capture(3, previous);
        assert.equal(journalWarning.test(absent), false, 'a report with no journal field drew the rollback warning');
        assert.match(absent, /"journal": "unknown"/, 'a missing journal field did not read as unknown');
        await page.evaluate(() => { window.supportFixture.callMode = 'normal'; });
        // Those captures copied their own reports; the rest of this harness
        // asserts that the clipboard still holds the first one.
        await write(first);

        assert.equal(await page.$eval('#private-log-opt-in', el => el.checked), false);
        assert.ok(!(await paths()).some(path => path === '/api/log' || path.startsWith('/__shell/')));

        for (const mode of ['missing', 'invalid']) {
          await page.evaluate(mode => { window.supportFixture.old = mode; }, mode);
          await review();
          await page.waitForFunction(() => Boolean(document.querySelector('#support-report-status').textContent));
          assert.equal(await page.$eval('#copy-support-report', el => el.disabled), true);
          assert.equal(await read(), first, 'older core changed the clipboard');
          assert.ok(!(await paths()).some(path => path === '/api/diagnostics' || path === '/api/log' || path.startsWith('/__shell/')));
        }

        await page.evaluate(() => { window.supportFixture.old = false; window.supportFixture.delay = true; });
        await review();
        await page.waitForFunction(() => Boolean(window.supportFixture.release));
        await page.keyboard.press('Escape');
        await page.evaluate(() => { window.supportFixture.release(); window.supportFixture.delay = false; });
        await open();
        assert.equal(await page.$eval('#support-report-preview', el => el.hidden), true, 'closed preview was resurrected');
        assert.equal(await read(), first);

        // A reauthorization within the same scope also invalidates late data.
        await page.evaluate(() => { window.supportFixture.delay = true; });
        await review();
        await page.waitForFunction(() => Boolean(window.supportFixture.release));
        await page.evaluate(() => {
          const fixture = window.supportFixture;
          window.__unoEvent('state', { state: 'need_phone', configured: true }, fixture.scope);
          window.__unoEvent('state', fixture.ready, fixture.scope);
          fixture.release();
          fixture.delay = false;
        });
        await page.waitForFunction(() => !document.querySelector('#app').hidden);
        assert.equal(await page.$eval('#support-report-preview', el => el.hidden), true, 'old authorization restored a preview');
        assert.equal(await read(), first);

        if (await page.$eval('#settings', el => el.open)) await page.keyboard.press('Escape');
        await page.click('#btn-me');
        await page.waitForSelector(`#account-switch-rows [data-profile="${second}"]`, { visible: true });
        await Promise.all([page.waitForNavigation({ waitUntil:'domcontentloaded' }), page.click(`#account-switch-rows [data-profile="${second}"]`)]);
        await open();
        assert.equal(await page.$eval('#copy-support-report', el => el.disabled), true);
        const secondCopy = await capture(8, first);
        assert.notEqual(secondCopy, first);
        assert.ok(!(await paths()).some(path => path === '/api/log' || path.startsWith('/__shell/')));

        // An explicitly requested private log still exists as a separate action.
        await page.click('#private-log-details summary');
        assert.match(await page.$eval('#private-log-details p', el => el.textContent),
          lang === 'en' ? /including other profiles/ : /حسابات أخرى/);
        await page.click('#private-log-opt-in');
        await copy();
        assert.ok(!(await paths()).includes('/api/log'), 'report copy used the separate private log option');
        await page.click('#copy-private-log');
        await page.waitForFunction(() => navigator.clipboard.readText().then(text => text === 'synthetic explicit local log'));
        assert.equal((await paths()).filter(path => path === '/api/log').length, 1);
        await page.waitForSelector('#copy-private-log:not([disabled])');
        await page.evaluate(() => { window.supportFixture.delayLog = true; });
        await page.click('#copy-private-log');
        await page.waitForFunction(() => Boolean(window.supportFixture.releaseLog));
        await page.keyboard.press('Escape');
        await page.evaluate(() => window.supportFixture.releaseLog());
        assert.equal(await read(), 'synthetic explicit local log', 'closed view copied late private log text');
        await open();
        assert.equal(await page.$eval('#private-log-details', el => el.open), false);
        assert.equal(await page.$eval('#private-log-opt-in', el => el.checked), false, 'raw opt-in survived a closed view');
        assert.equal(await page.$eval('#copy-private-log', el => el.disabled), true);
        await page.keyboard.press('Escape');
        await page.evaluate(() => bootFailed(new Error('synthetic failure')));
        await page.click('#boot-diagnostics');
        await page.waitForSelector('#boot-diagnostics-text', { visible: true });
        assert.equal(await read(), 'synthetic explicit local log', 'boot fallback wrote to clipboard');
        assert.ok(!(await paths()).some(path => path === '/api/diagnostics' || path.startsWith('/__shell/')));
        assert.equal((await paths()).filter(path => path === '/api/log').length, 2);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
    console.log('Support report reviews before copying in English and Arabic, rejects legacy data and stale views, and never fetches the separate raw log automatically.');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
