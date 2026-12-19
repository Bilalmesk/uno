// The profile dialog's relationship actions: block / unblock, add to contacts
// and report. Each is a real server call through the explicit IPC bridge (the
// same mock style as peer-profile.js): block asks first, is never optimistic,
// repaints the dialog from Telegram's confirmed profile, a report answers with
// {ok:true} and says so, add to contacts needs a name and reports the confirmed
// contact flag. A delayed answer that lands after the dialog closed or moved to
// another peer must not repaint it. English and compact Arabic.
//
//   node test/ui/peer-actions.js http://127.0.0.1:8901/
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'],
  });
  try {
    for (const [width, lang] of [[1200, 'en'], [360, 'ar']]) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      await page.setViewport({ width, height: 760 });
      await page.evaluateOnNewDocument((l) => {
        localStorage.setItem('uno-lang', l);
        const primary = 'a'.repeat(32);
        const peers = [
          { key: 'user:1', kind: 'user', title: 'Stranger User' },
          { key: 'user:2', kind: 'user', title: 'Contact User', contact: true },
          { key: 'user:3', kind: 'user', title: 'Blocked User' },
          { key: 'channel:6', kind: 'channel', title: 'Updates' },
          { key: 'chat:4', kind: 'chat', title: 'Small Group' },
        ];
        window.actionPosts = [];
        window.actionAnswers = [];
        window.actionProfiles = {};
        window.confirmAnswers = [];
        window.ipc = {
          postMessage(raw) {
            const req = JSON.parse(raw);
            const url = new URL(req.path, location.href);
            const answer = (body, status = 200) => queueMicrotask(() => window.__unoReply(req.id, status, body, req.account_scope));
            if (url.pathname === '/api/accounts/bootstrap') return answer({ active: 'primary', scope: primary, profiles: [{ id: 'primary', label: 'Primary fixture' }] });
            if (url.pathname === '/api/state') return answer({ state: 'ready', self: { id: 90, first_name: 'Fixture Owner' }, configured: true });
            if (url.pathname === '/api/dialogs') return answer({ dialogs: peers.map((p, i) => ({ peer: p, dialog: { peer_key: p.key, unread: 0, read_inbox: 20, order_ts: 100 - i } })) });
            if (url.pathname === '/api/messages') return answer({ messages: [{ peer_key: url.searchParams.get('peer'), msg_id: 10, ts: 10, out: true, text: 'Synthetic chat text' }], read_inbox: 20 });
            if (url.pathname === '/api/peer-profile') {
              window.actionAnswers.push(answer);
              return;
            }
            if (url.pathname.startsWith('/api/peer-profile/')) {
              // The bridge carries the parsed object; a raw string is accepted too.
              const parsed = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
              const entry = { path: url.pathname, method: req.method, scope: req.account_scope, body: parsed };
              window.actionPosts.push(entry);
              window.actionAnswers.push(answer);
              return;
            }
            if (req.method === 'POST') window.actionPosts.push({ path: url.pathname, method: req.method });
            return answer({});
          },
        };
      }, lang);
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(String(e)));
      // Every confirm() in the dialog is a real browser dialog; record its
      // message and answer accept/dismiss as the step asks (default dismiss).
      const dialogs = [];
      let nextDialogAccepts = false;
      page.on('dialog', async (d) => {
        dialogs.push(d.message());
        if (nextDialogAccepts) await d.accept(); else await d.dismiss();
      });
      await page.goto(process.argv[2], { waitUntil: 'networkidle2' });
      await page.waitForSelector('#chatlist [data-peer="user:1"]');

      const modal = '#peer-profile';
      const block = '#peer-profile-block';
      const contact = '#peer-profile-contact';
      const report = '#peer-profile-report';
      const blocked = '#peer-profile-blocked';
      const status = '#peer-profile-status';
      const text = (selector) => page.$eval(selector, (el) => el.textContent);
      const lastAnswer = (data, code = 200) => page.evaluate(({ data, code }) => window.actionAnswers.splice(0, 1)[0](data, code), { data, code });
      const lastPost = () => page.evaluate(() => window.actionPosts.filter((p) => p.path.startsWith('/api/peer-profile/')).at(-1));
      const postCount = () => page.evaluate(() => window.actionPosts.filter((p) => p.path.startsWith('/api/peer-profile/')).length);
      const openChat = async (peer) => {
        await page.evaluate(async (key) => { await openPeer(key); }, peer);
        await page.waitForFunction((key) => document.querySelector('#btn-peer-profile').dataset.peer === key && document.querySelector('.msg .body')?.textContent === 'Synthetic chat text', {}, peer);
      };
      const openProfile = async (peer) => {
        // A real click: the trigger ignores untrusted script clicks on purpose.
        await page.click('#btn-peer-profile');
        await page.waitForSelector(modal + '[open]');
        await page.waitForFunction(() => window.actionAnswers.length > 0);
      };
      const replyProfile = async (data) => {
        await page.evaluate((d) => window.actionAnswers.splice(0, 1)[0](d), data);
      };
      const close = async () => {
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('#peer-profile').open);
      };
      const T = {
        block: lang === 'ar' ? 'حظر' : 'Block',
        unblock: lang === 'ar' ? 'إلغاء الحظر' : 'Unblock',
        blockedNote: lang === 'ar' ? 'لقد حظرت هذا الشخص.' : 'You have blocked this person.',
        contact: lang === 'ar' ? 'إضافة إلى جهات الاتصال' : 'Add to contacts',
        report: lang === 'ar' ? 'إبلاغ' : 'Report',
        blockedDone: lang === 'ar' ? 'محظور' : 'Blocked',
        unblockedDone: lang === 'ar' ? 'أُلغي الحظر' : 'Unblocked',
        contactDone: lang === 'ar' ? 'أُضيف إلى جهات الاتصال.' : 'Contact added.',
        reportDone: lang === 'ar' ? 'أُرسل الإبلاغ.' : 'Report sent.',
        contactNote: lang === 'ar' ? 'جهة اتصال على تيليجرام' : 'Telegram contact',
        blockedBad: lang === 'ar' ? 'تعذّر تغيير الحظر. أعد فتح الملف للتحقق.' : 'Could not change the block. Reopen the profile to check.',
      };

      // 1. A stranger: Block, Add to contacts and Report are offered.
      await openChat('user:1');
      await openProfile('user:1');
      await replyProfile({ peer: 'user:1', kind: 'user', name: 'Stranger User', live: true, contact: false, blocked: false });
      await page.waitForFunction(() => document.querySelector('#peer-profile-actions').hidden === false);
      assert.equal(await text(block), T.block);
      assert.equal(await text(contact), T.contact);
      assert.equal(await text(report), T.report);
      assert.equal(await page.$eval(blocked, (el) => el.hidden), true, 'no blocked banner for a normal user');

      // 2. Block asks first; declining sends nothing. The question is translated.
      dialogs.length = 0;
      nextDialogAccepts = false;
      await page.click(block);
      await page.waitForFunction(() => document.querySelector('#peer-profile-block').disabled === false);
      await sleep(150);
      assert.equal(dialogs.length, 1, 'Block asks one confirmation');
      assert.match(dialogs[0], lang === 'ar' ? /هل تريد حظر هذا الشخص/ : /Block this person\?/);
      assert.equal(await postCount(), 0, 'declining the confirmation sends nothing');

      // 3. Confirming Block posts the exact peer and flag, and the dialog is not
      //    optimistic: until the server answers the banner stays hidden.
      const before = await postCount();
      nextDialogAccepts = true;
      await page.click(block);
      await page.waitForFunction((n) => window.actionPosts.filter((p) => p.path.startsWith('/api/peer-profile/')).length === n + 1, {}, before);
      const sent = await lastPost();
      assert.deepEqual({ path: sent.path, method: sent.method, scope: sent.scope, peer: sent.body.peer, blocked: sent.body.blocked },
        { path: '/api/peer-profile/block', method: 'POST', scope: 'a'.repeat(32), peer: 'user:1', blocked: true });
      assert.equal(await page.$eval(block, (el) => el.disabled), true, 'the button is disabled while the call runs');
      assert.equal(await page.$eval(blocked, (el) => el.hidden), true, 'block is not shown before Telegram confirms it');
      await lastAnswer({ peer: 'user:1', kind: 'user', name: 'Stranger User', live: true, blocked: true, contact: false });
      await page.waitForFunction(() => document.querySelector('#peer-profile-block').textContent === (document.documentElement.lang === 'ar' ? 'إلغاء الحظر' : 'Unblock'));
      assert.equal(await page.$eval(blocked, (el) => el.hidden), false, 'the confirmed block shows the banner and Unblock');
      assert.equal(await text(blocked), T.blockedNote);
      assert.equal(await text(status), T.blockedDone);
      assert.equal(await page.$eval(contact, (el) => el.hidden), false, 'a blocked stranger still offers Add to contacts');

      // 4. Unblock asks its own question and sends blocked:false.
      dialogs.length = 0;
      nextDialogAccepts = true;
      await page.click(block);
      await page.waitForFunction(() => window.actionAnswers.length > 0);
      assert.equal(dialogs.length, 1);
      assert.match(dialogs[0], lang === 'ar' ? /إلغاء حظر/ : /Unblock this person\?/);
      const unblockSent = await lastPost();
      assert.equal(unblockSent.body.blocked, false);
      await lastAnswer({ peer: 'user:1', kind: 'user', name: 'Stranger User', live: true, blocked: false, contact: false });
      await page.waitForFunction(() => document.querySelector('#peer-profile-blocked').hidden === true);
      assert.equal(await text(status), T.unblockedDone);
      assert.equal(await text(block), T.block);

      // 5. A failed block from the server is shown, never softened, and the
      //    button becomes usable again.
      const beforeFail = await postCount();
      await page.click(block);
      await page.waitForFunction((n) => window.actionPosts.filter((p) => p.path.startsWith('/api/peer-profile/')).length === n + 1, {}, beforeFail);
      assert.equal(await page.$eval(block, (el) => el.disabled), true, 'button stays disabled while the failed call is pending');
      await lastAnswer({ error: T.blockedBad }, 502);
      await page.waitForFunction(() => !document.querySelector('#peer-profile-block').disabled);
      assert.match(await text(status), lang === 'ar' ? /تعذّر/ : /Could not change/);
      assert.equal(await page.$eval(blocked, (el) => el.hidden), true, 'a failed block left the old state alone');
      assert.doesNotMatch(await text(modal), /synthetic raw|Traceback/i);

      // 6. Add to contacts opens its form, needs a name, then posts first/last
      //    and repaints the confirmed contact.
      await page.click(contact);
      await page.waitForSelector('#peer-profile-contact-form:not([hidden])');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'peer-contact-first', 'focus moves into the contact form');
      await page.click('#peer-contact-save');
      await page.waitForFunction((msg) => document.querySelector('#peer-profile-status').textContent === msg,
        {}, lang === 'ar' ? 'أدخل اسمًا لجهة الاتصال.' : 'Enter a name for the contact.');
      assert.match(await text(status), lang === 'ar' ? /أدخل اسمًا/ : /Enter a name/);
      assert.equal(await postCount(), 3, 'an empty contact name sends nothing');
      await page.type('#peer-contact-first', 'Sara');
      await page.type('#peer-contact-last', 'Amrani');
      const beforeContact = await postCount();
      await page.click('#peer-contact-save');
      await page.waitForFunction((n) => window.actionPosts.filter((p) => p.path.startsWith('/api/peer-profile/')).length === n + 1, {}, beforeContact);
      const contactSent = await lastPost();
      assert.deepEqual({ path: contactSent.path, first: contactSent.body.first, last: contactSent.body.last },
        { path: '/api/peer-profile/contact', first: 'Sara', last: 'Amrani' });
      await lastAnswer({ peer: 'user:1', kind: 'user', name: 'Stranger User', live: true, blocked: false, contact: true, mutual: false });
      await page.waitForFunction(() => document.querySelector('#peer-profile-contact').hidden === true);
      assert.equal(await text(status), T.contactDone);
      assert.match(await text('#peer-profile-kind'), new RegExp(T.contactNote));
      assert.equal(await page.$eval('#peer-profile-contact-form', (el) => el.hidden), true, 'the form closes after success');

      // 7. Report opens the reason form and posts the chosen reason and comment.
      await page.click(report);
      await page.waitForSelector('#peer-profile-report-form:not([hidden])');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'peer-report-reason');
      await page.select('#peer-report-reason', 'fake');
      await page.type('#peer-report-comment', 'impersonates someone');
      const beforeReport = await postCount();
      await page.click('#peer-report-send');
      await page.waitForFunction((n) => window.actionPosts.filter((p) => p.path.startsWith('/api/peer-profile/')).length === n + 1, {}, beforeReport);
      const reportSent = await lastPost();
      assert.deepEqual({ path: reportSent.path, reason: reportSent.body.reason, comment: reportSent.body.comment },
        { path: '/api/peer-profile/report', reason: 'fake', comment: 'impersonates someone' });
      await lastAnswer({ ok: true });
      await page.waitForFunction(() => document.querySelector('#peer-profile-status').textContent === (document.documentElement.lang === 'ar' ? 'أُرسل الإبلاغ.' : 'Report sent.'));
      assert.equal(await page.$eval('#peer-profile-report-form', (el) => el.hidden), true, 'the report form closes after sending');
      await close();

      // 8. A known contact offers Report but not Block or Add to contacts; a
      //    channel offers Report only.
      await openChat('user:2');
      await openProfile('user:2');
      await replyProfile({ peer: 'user:2', kind: 'user', name: 'Contact User', live: true, contact: true, blocked: false });
      await page.waitForFunction(() => document.querySelector('#peer-profile-actions').hidden === false);
      assert.equal(await page.$eval(contact, (el) => el.hidden), true, 'a contact is not offered Add to contacts');
      assert.equal(await page.$eval(block, (el) => el.hidden), false);
      assert.equal(await page.$eval(report, (el) => el.hidden), false);
      await close();

      await openChat('channel:6');
      await openProfile('channel:6');
      await replyProfile({ peer: 'channel:6', kind: 'channel', name: 'Updates', live: true });
      await page.waitForFunction(() => document.querySelector('#peer-profile-actions').hidden === false);
      assert.equal(await page.$eval(block, (el) => el.hidden), true, 'a channel cannot be blocked');
      assert.equal(await page.$eval(contact, (el) => el.hidden), true, 'a channel cannot be added to contacts');
      assert.equal(await page.$eval(report, (el) => el.hidden), false, 'a channel can be reported');
      await close();

      // 9. Offline (no live profile): no actions at all, because the server
      //    could not confirm anything.
      await openChat('user:2');
      await openProfile('user:2');
      await page.evaluate(() => window.actionAnswers.splice(0, 1)[0]({ error: 'offline' }, 503));
      await page.waitForFunction(() => !document.querySelector('#peer-profile-status').textContent.includes('…'));
      assert.equal(await page.$eval('#peer-profile-actions', (el) => el.hidden), true, 'saved fallback offers no relationship actions');
      await close();

      // 10. A delayed block answer that lands after the dialog closed must not
      //     repaint it; a later profile opens clean.
      await openChat('user:3');
      await openProfile('user:3');
      await replyProfile({ peer: 'user:3', kind: 'user', name: 'Blocked User', live: true, contact: false, blocked: false });
      await page.waitForFunction(() => document.querySelector('#peer-profile-actions').hidden === false);
      const beforeLate = await postCount();
      await page.click(block);
      await page.waitForFunction((n) => window.actionPosts.filter((p) => p.path.startsWith('/api/peer-profile/')).length === n + 1, {}, beforeLate);
      await close();
      await replyProfile({ peer: 'user:3', kind: 'user', name: 'Blocked User', live: true, blocked: true, contact: false });
      await openProfile('user:3');
      await replyProfile({ peer: 'user:3', kind: 'user', name: 'Blocked User', live: true, blocked: false, contact: false });
      await page.waitForFunction(() => document.querySelector('#peer-profile-actions').hidden === false);
      assert.equal(await page.$eval(blocked, (el) => el.hidden), true, 'the late block answer never painted a closed dialog');
      await close();

      // The same form controls serve every chat. Delay A until B has
      // submitted its own draft, then check that only B can finish it.
      for (const [toggle, field, submit, form] of [
        [contact, '#peer-contact-first', '#peer-contact-save', '#peer-profile-contact-form'],
        [report, '#peer-report-comment', '#peer-report-send', '#peer-profile-report-form'],
      ]) {
        for (const peer of ['user:1', 'user:3']) {
          await openChat(peer);
          await openProfile(peer);
          await replyProfile({ peer, kind: 'user', name: peer, live: true, contact: false });
          await page.waitForSelector(toggle, { visible: true });
          await page.click(toggle);
          await page.type(field, peer);
          assert.equal(await page.$eval(submit, el => el.disabled), false, 'new profile has its own submit button');
          await page.click(submit);
          await page.waitForFunction(() => window.actionAnswers.length === 1);
          if (peer === 'user:1') {
            await page.evaluate(() => { window.lateAnswer = window.actionAnswers.shift(); });
            await close();
          }
        }
        const result = peer => toggle === report ? { ok: true } : { peer, kind: 'user', live: true, contact: true };
        await page.evaluate(data => window.lateAnswer(data), result('user:1'));
        assert.equal(await page.$eval(form, el => el.hidden), false);
        assert.equal(await page.$eval(field, el => el.value), 'user:3');
        assert.equal(await page.$eval(submit, el => el.disabled), true, 'B is still pending');
        await lastAnswer(result('user:3'));
        await page.waitForSelector(form, { hidden: true });
        await close();
      }

      assert.deepEqual(pageErrors, [], 'no page errors');
      await context.close();
    }
    console.log('Profile actions: block/unblock with confirmation, add to contacts, report with reason/comment, confirmed repaint, forms and scope checks passed in English and compact Arabic.');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exitCode = 1; });
