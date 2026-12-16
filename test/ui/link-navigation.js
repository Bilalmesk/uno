const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

const assets = new Set(['index.html', 'app.js', 'app.css', 'updates.js']);
const server = http.createServer((req, res) => {
  const file = new URL(req.url, 'http://localhost').pathname.slice(1) || 'index.html';
  if (!assets.has(file)) { res.writeHead(404); return res.end(); }
  const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(file)];
  res.writeHead(200, { 'Content-Type': type });
  fs.createReadStream(path.join(__dirname, '../../web/static', file)).pipe(res);
});

const shots = process.env.INVITE_DIRECT_SHOTS || '';
const shoot = async (page, name) => { if (shots) await page.screenshot({ path: require('node:path').join(shots, name + '.png') }); };

(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox'], defaultViewport: { width:1280, height:800 },
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.evaluateOnNewDocument(() => {
      const stat = window.linkNav = {requests: [], prompts: [], botHasHistory: true, privateAvailable: true};
      window.confirm = (question) => { stat.prompts.push(question); return false; };
      const source = { key:'channel:41', title:'Source channel', id:41, kind:'channel' };
      const channel = { key:'channel:51', title:'Resolved channel', id:51, kind:'channel' };
      const bot = { key:'user:61', title:'Resolved fixture bot', id:61, kind:'user', bot:true };
      const privateChat = { key:'channel:71', title:'Private fixture group', id:71, kind:'channel', group:true };
      const linkTargets = [
        ['Open public post', 'tg://resolve?domain=fixture_news&post=73'],
        ['Open bot', 'https://t.me/fixture_bot?start=fixture_91'],
        ['Open private post', 'https://t.me/c/71/316'],
        ['Join fixture', 'https://t.me/+fixture_invite'],
        ['Unsupported action', 'tg://proxy?server=example.net'],
        ['External example', 'https://example.com/docs'],
        ['Slow link', 'https://t.me/slow_fixture'],
        ['Open public channel', 'https://t.me/fixture_news'],
      ];
      function message(peer, id, text, entities = []) {
        return { peer_key:peer.key, sender_key:peer.key, msg_id:id,
          ts:1700000010 + id, text, entities:JSON.stringify(entities) };
      }
      window.ipc = { postMessage(raw) {
        const { id, path, body } = JSON.parse(raw);
        const u = new URL(path, location.origin);
        stat.requests.push({ path, body });
        const reply = (data, status = 200) => window.__unoReply(id, status, data);
        if (u.pathname === '/api/open-link' && body.url.endsWith('/slow_fixture')) {
          return setTimeout(() => {
            stat.slowAnswered = true;
            reply({kind:'telegram', peer:bot.key, peer_details:bot});
          }, 350);
        }
        if (u.pathname === '/api/open-link' && body.confirmed && stat.inviteMode === 'late') {
          return setTimeout(() => {
            stat.inviteAnswered = true;
            reply({kind:'telegram',peer:bot.key,peer_details:bot});
          }, 350);
        }
        if (u.pathname === '/api/bot/start') {
          return setTimeout(() => {
            stat.startAnswered = true;
            reply({message: message(bot, 62, 'Synthetic response')});
          }, 350);
        }
        queueMicrotask(() => {
          if (u.pathname === '/api/state') return reply({state:'ready',configured:true,self:{id:9,first_name:'Fixture'}});
          if (u.pathname === '/api/dialogs') return reply({dialogs:[{peer:source,dialog:{peer_key:source.key,order_ts:1,unread:0}}]});
          if (u.pathname === '/api/avatar-b64') return reply({error:'no photo'},404);
          if (u.pathname === '/api/open-link') {
            switch (body.url) {
              case linkTargets[0][1]: return reply({kind:'telegram',peer:channel.key,peer_details:channel,post:73});
              case linkTargets[1][1]: return reply({kind:'telegram',peer:bot.key,peer_details:bot,bot_attempt:'13579bdf'.repeat(4)});
              case linkTargets[2][1]: return reply({kind:'telegram',peer:privateChat.key,peer_details:privateChat,post:316,verify_link_access:true});
              case linkTargets[3][1]: {
                if (stat.inviteMode === 'member') return reply({kind:'telegram',peer:bot.key,peer_details:bot});
                const pending = stat.inviteMode === 'approval';
                if (body.confirmed) {
                  if (stat.inviteMode === 'refusal') return reply({error:'This invite changed. Close this card and open the link again.'},502);
                  return reply({kind:'telegram',invite_status:pending ? 'pending' : 'joined'});
                }
                return reply({kind:'confirm',action:'join_chat',invite_preview:{
                  title:pending ? 'مجموعة أخبار تيليجرام الرسمية الطويلة للتأكد من احتواء العنوان' : 'Fixture news <b>channel</b>',
                  type:pending ? 'group' : 'channel',request_needed:pending,
                }});
              }
              case linkTargets[4][1]: return reply({kind:'unsupported',message:'Fixture proxy links are unsupported.'});
              case linkTargets[5][1]: return reply({kind:'external'});
              case linkTargets[7][1]: return reply({kind:'telegram',peer:channel.key,peer_details:channel,can_join:true});
            }
          }
          if (u.pathname === '/api/channel/join') {
            stat.joins = (stat.joins || 0) + 1;
            return reply({ ok: true, peer: body.peer });
          }
          if (u.pathname === '/api/messages') {
            const key = u.searchParams.get('peer');
            const around = u.searchParams.get('around');
            if (key === source.key) return reply({peers:{[key]:source},messages:linkTargets.map(([text,url],i) =>
              message(source, 901 + i, text, [{t:'texturl',o:0,l:text.length,u:url}]))});
            if (key === channel.key && around === '73') return reply({peers:{[key]:channel}, messages:[message(channel,73,'Exact public fixture')]});
            if (key === channel.key) return reply({peers:{[key]:channel}, messages:[message(channel,73,'Exact public fixture')]});
            if (key === privateChat.key && around === '316' && u.searchParams.get('linked') === '1' &&
                u.searchParams.get('verify_access') === '1') {
              if (!stat.privateAvailable) return reply({error:'Fixture account needs to reconnect'}, 503);
              if (stat.interruptedPost) return reply({code:'history_refill_stale',error:'Fixture chat history changed'}, 503);
              if (stat.wrongPost) return reply({messages:[message(privateChat,317,'Not the linked post')]});
              return reply({peers:{[key]:privateChat}, messages:[message(privateChat,316,'Exact private fixture')]});
            }
            if (key === bot.key) return reply({peers:{[key]:bot},messages:stat.botHasHistory ? [message(bot,61,'Earlier conversation')] : []});
            return reply({error:'Latest history cannot locate the fixture post'}, 404);
          }
          return reply({});
        });
      } };
    });
    await page.goto('http://127.0.0.1:' + server.address().port + '/#peer=channel:41');
    const link = (id) => `.msg[data-id="${id}"] a`;
    const source = async () => {
      await page.evaluate(() => openPeer('channel:41'));
      await page.waitForSelector(link(901));
    };
    await page.waitForSelector(link(901), { timeout:5000 });
    const shellURL = page.url();
    const anchor = await page.$eval(link(901), (e) => e.getAttribute('href'));
    assert.equal(anchor, '#telegram-link', 'Telegram scheme never becomes a browser/OS link');
    await page.click(link(901));
    await page.waitForSelector('.msg[data-id="73"].linked');
    assert.equal(await page.$eval('#chat-title', (e) => e.textContent), 'Resolved channel');
    assert.equal(await page.$eval('.msg[data-id="73"]', (e) => document.activeElement === e), true);
    assert.equal(await page.evaluate(() => window.linkNav.requests
      .filter(({path}) => path.startsWith('/api/messages?peer=channel%3A51')).length), 1);

    await source();
    await page.click(link(902));
    await page.waitForSelector('#bot-link-confirm', { visible: true });
    await page.waitForSelector('.msg[data-id="61"]');
    assert.equal(await page.$eval('#chat-title', (e) => e.textContent), 'Resolved fixture bot');
    assert.equal(await page.evaluate(() => window.linkNav.requests.some(({path}) => path === '/api/bot/start')), false,
      'opening a bot with existing messages must not send Start');
    await page.click('#bot-link-dismiss');
    assert.equal(await page.$eval('#bot-link-start', el => el.hidden), true);
    await source();
    await page.evaluate(() => { window.linkNav.botHasHistory = false; });
    await page.click(link(902));
    await page.waitForSelector('#bot-link-confirm', { visible: true });
    assert.equal(await page.evaluate(() => window.linkNav.requests.some(({path}) => path === '/api/bot/start')), false,
      'opening a new bot must not send Start');
    await page.click('#bot-link-confirm');
    await page.waitForFunction(() => window.linkNav.requests.some(({path}) => path === '/api/bot/start'));
    assert.deepEqual(await page.evaluate(() => window.linkNav.requests.filter(({path}) => path === '/api/bot/start').map(({body}) => body)),
      [{peer:'user:61',attempt:'13579bdf'.repeat(4),linked:true}]);
    await source();
    await page.waitForFunction(() => window.linkNav.startAnswered);
    assert.equal(await page.$eval('#bot-link-start', el => el.hidden), true, 'a delayed Start reply cannot restore the vanished control');
    assert.equal(await page.$('.msg[data-id="62"]'), null, 'a stale bot reply does not enter the other conversation');

    await source();
    await page.click(link(903));
    await page.waitForSelector('.msg[data-id="316"].linked');
    assert.equal(await page.$eval('#chat-title', (e) => e.textContent), 'Private fixture group');

    await source();
    await page.evaluate(() => { window.linkNav.privateAvailable = false; });
    await page.click(link(903));
    await page.waitForSelector('#chat-retry', {visible:true});
    const privateRequests = () => page.evaluate(() => window.linkNav.requests
      .filter(({path}) => new URL(path, location.origin).searchParams.get('peer') === 'channel:71' &&
        path.startsWith('/api/messages?')).map(({path}) => path));
    const original = (await privateRequests()).at(-1);
    const requestCount = (await privateRequests()).length;
    await page.click('#btn-refresh');
    await page.waitForFunction(n => window.linkNav.requests.filter(({path}) =>
      path.startsWith('/api/messages?peer=channel%3A71')).length > n, {}, requestCount);
    assert.deepEqual((await privateRequests()).slice(requestCount), [original],
      'reloading a failed private post must retry that exact post and verify access again');
    await page.waitForSelector('#chat-retry', {visible:true});
    assert.match(await page.$eval('#messages', el => el.textContent), /Could not open this Telegram post/);
    assert.match(await page.$eval('#search-context', el => el.textContent), /Linked Telegram post/);
    assert.equal(await page.$eval('#search-latest', el => el.hidden), true,
      'a failed private link cannot open unverified latest history from the link panel');

    const blockedCount = (await privateRequests()).length;
    await page.$eval('#search-latest', el => el.click());
    await page.evaluate(() => { accountView.changing = true; });
    await page.click('#chat-retry');
    assert.equal((await privateRequests()).length, blockedCount, 'navigation during account changes issues no history request');
    await page.evaluate(() => {
      accountView.changing = false;
      window.originalLinkScope = accountView.snapshot;
      accountView.snapshot = {scope:'b'.repeat(32)};
    });
    await page.click('#btn-refresh');
    assert.equal((await privateRequests()).length, blockedCount, 'a retired scope issues no history request even for the same user');
    await page.evaluate(() => {
      accountView.snapshot = window.originalLinkScope;
      window.linkNav.privateAvailable = true;
      window.linkNav.interruptedPost = true;
    });
    await page.click('#chat-retry');
    await page.waitForFunction(() => document.querySelector('#messages').textContent.includes('The chat changed while opening this post. Try again.'));
    assert.equal(await page.$('.msg'), null, 'an interrupted verified request cannot show any cached body');
    assert.equal(await page.$eval('#search-latest', el => el.hidden), true, 'the new retry must not permit unverified latest history');
    await page.evaluate(() => {
      window.linkNav.interruptedPost = false;
      window.linkNav.wrongPost = true;
    });
    await page.click('#chat-retry');
    await page.waitForFunction(() => !!document.querySelector('#chat-retry') &&
      !document.querySelector('#messages').textContent.includes('The chat changed while opening this post. Try again.'));
    assert.equal(await page.$('.msg[data-id="317"]'), null, 'nearby history cannot substitute for the target post');
    await page.evaluate(() => { window.linkNav.wrongPost = false; });
    await page.click('#chat-retry');
    await page.waitForSelector('.msg[data-id="316"].linked');
    assert.deepEqual((await privateRequests()).slice(blockedCount), [original, original, original],
      'the inline retry recovers the same post without any requests for latest history');
    assert.equal(await page.evaluate(() => window.linkNav.requests.some(({path,body}) =>
      path === '/api/read' && body?.peer === 'channel:71')), false, 'opening a post does not mark its chat read');
    assert.equal(await page.$eval('#search-latest', el => el.hidden), false,
      'the account may explicitly open latest after the exact private post was verified');

    await source();
    await page.click(link(904));
    await page.waitForSelector('#chat-invite[open]', {timeout:2000});
    await new Promise((r) => setTimeout(r, 250));
    await shoot(page, 'invite-confirm');
    assert.deepEqual(await page.evaluate(() => window.linkNav.prompts), [], 'invite never uses a system confirmation');
    assert.equal(await page.$eval('#chat-invite-name', e => e.textContent), 'Fixture news <b>channel</b>');
    assert.equal(await page.$eval('#chat-invite-name b', () => true).catch(() => false), false, 'the name is literal text');
    assert.equal(await page.$eval('#chat-invite-cancel', e => document.activeElement === e), true);
    await page.$eval(link(904), el => el.focus());
    assert.equal(await page.$eval('#chat-invite-cancel', e => document.activeElement === e), true, 'a modal leaves the background inert');
    await page.keyboard.press('Tab');
    assert.equal(await page.$eval('#chat-invite-join', e => document.activeElement === e), true);
    assert.equal(await page.evaluate(() => window.linkNav.requests.some(({body}) => body?.confirmed)), false);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#chat-invite[open]', {hidden:true});
    assert.equal(await page.$eval(link(904), e => document.activeElement === e), true, 'cancel restores the source link');
    assert.equal(await page.evaluate(() => window.linkNav.requests.some(({body}) => body?.confirmed)), false);
    await page.click(link(904));
    await page.waitForSelector('#chat-invite[open]');
    await page.click('#chat-invite-cancel');
    assert.equal(await page.evaluate(() => window.linkNav.requests.some(({body}) => body?.confirmed)), false);
    await page.click(link(904));
    await page.waitForSelector('#chat-invite[open]');
    await page.$eval('#chat-invite-join', button => { button.click(); button.click(); });
    await page.waitForFunction(() => document.querySelector('#chat-invite-status').textContent.includes('Joined on Telegram.'));
    const inviteWrites = () => page.evaluate(() => window.linkNav.requests.filter(({path,body}) =>
      path === '/api/open-link' && body?.confirmed).map(({body}) => body.invite_preview));
    assert.deepEqual(await inviteWrites(), [{title:'Fixture news <b>channel</b>',type:'channel',request_needed:false}]);
    assert.equal(await page.$eval('#chat-title', (e) => e.textContent), 'Source channel');
    await page.click('#chat-invite-cancel');

    await page.evaluate(() => { window.linkNav.inviteMode = 'member'; });
    await page.click(link(904));
    await page.waitForFunction(() => document.querySelector('#chat-title').textContent === 'Resolved fixture bot');
    assert.equal(await page.$('#chat-invite[open]'), null, 'verified existing membership opens without an invite');
    assert.equal((await inviteWrites()).length, 1);

    await source();
    await page.evaluate(() => { window.linkNav.inviteMode = 'refusal'; });
    await page.click(link(904));
    await page.waitForSelector('#chat-invite[open]');
    await page.click('#chat-invite-join');
    await page.waitForFunction(() => document.querySelector('#chat-invite-status').textContent.includes('This invite changed.'));
    assert.equal(await page.$eval('#chat-invite-join', el => el.hidden), true, 'a changed invite cannot retry itself');
    assert.equal((await inviteWrites()).length, 2);
    await page.click('#chat-invite-cancel');

    await page.evaluate(() => { window.linkNav.inviteMode = 'late'; });
    await page.click(link(904));
    await page.waitForSelector('#chat-invite[open]');
    await page.click('#chat-invite-join');
    await page.waitForFunction(() => window.linkNav.requests.filter(({body}) => body?.confirmed).length === 3);
    await page.evaluate(() => { setAccountSwitchBusy(true); });
    await page.waitForSelector('#chat-invite[open]', {hidden:true});
    await page.evaluate(() => { setAccountSwitchBusy(false); });
    await page.waitForFunction(() => window.linkNav.inviteAnswered);
    assert.equal(await page.$eval('#chat-title', e => e.textContent), 'Source channel', 'a retired invite result cannot open another chat');
    assert.equal(await page.$eval('#chat-invite-name', e => e.textContent), '', 'a retired invite title is cleared');

    await page.evaluate(() => { window.linkNav.inviteMode = 'approval'; LANG = 'ar'; applyLocale(); });
    await page.setViewport({width:320,height:680});
    await page.click(link(904));
    await page.waitForSelector('#chat-invite[open]');
    assert.equal(await page.$eval('#chat-invite-title', e => e.textContent), 'دعوة تيليجرام');
    assert.equal(await page.$eval('#chat-invite-join', e => e.textContent), 'طلب الانضمام');
    const layout = await page.$eval('#chat-invite', e => {
      const bounds = e.getBoundingClientRect();
      return { fits:bounds.left >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight,
        dir:getComputedStyle(e).direction, overflow:e.scrollWidth > e.clientWidth };
    });
    assert.deepEqual(layout, {fits:true,dir:'rtl',overflow:false});
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#chat-invite-status').textContent.includes('أُرسل الطلب.'));
    assert.equal(await page.$eval('#chat-invite-status', e => e.textContent.includes('تم الانضمام')), false, 'pending approval is not joined');
    assert.equal((await inviteWrites()).at(-1).request_needed, true);
    await page.click('#chat-invite-cancel');
    await page.evaluate(() => { LANG = 'en'; applyLocale(); });
    await page.setViewport({width:1280,height:800});

    await source();
    await page.click(link(908));
    await page.waitForSelector('#channel-join', { visible: true });
    await new Promise((r) => setTimeout(r, 250));
    await shoot(page, 'public-channel-join');
    assert.equal(await page.$eval('#chat-title', (e) => e.textContent), 'Resolved channel');
    assert.equal(await page.$('#chat-invite[open]'), null, 'a public channel link never opens the invite card');
    assert.deepEqual(await page.evaluate(() => window.linkNav.prompts), [], 'a public channel link never uses a system confirmation');
    assert.equal(await page.$eval('#channel-join-label', (e) => e.textContent), 'Resolved channel');
    assert.equal(await page.$eval('#channel-join-btn', (e) => e.textContent), 'Join');
    const joins = () => page.evaluate(() => window.linkNav.requests
      .filter(({ path }) => path === '/api/channel/join').map(({ body }) => body));
    assert.equal(await page.$eval('#composer', (el) => el.disabled), true, 'a preview does not accept a message it cannot send');
    assert.equal(await page.$eval('#btn-send', (el) => el.disabled), true);
    assert.deepEqual(await joins(), [], 'opening a public channel joins nothing');
    await page.click('#channel-join-btn');
    await page.waitForFunction(() => document.querySelector('#channel-join-status').textContent.includes('Joined on Telegram.'));
    await new Promise((r) => setTimeout(r, 250));
    await shoot(page, 'public-channel-joined');
    assert.deepEqual(await joins(), [{ peer: 'channel:51' }], 'the Join button is the thing that joins');
    assert.equal(await page.$eval('#channel-join-btn', (el) => el.hidden), true);
    assert.equal(await page.$eval('#composer', (el) => el.disabled), false, 'joining unlocks the composer');
    assert.equal(await page.$eval('#btn-send', (el) => el.disabled), false);
    await source();
    assert.equal(await page.$eval('#channel-join', (el) => el.hidden), true, 'opening another chat clears the join banner');

    await page.click(link(905));
    await page.waitForFunction(() => document.querySelector('#toasts').textContent.includes('Fixture proxy links are unsupported'));
    assert.equal(await page.evaluate(() => window.linkNav.requests.some(({path}) => path === '/__shell/open')), false);
    await page.click(link(906));
    await page.waitForFunction(() => window.linkNav.requests.some(({path,body}) => path === '/__shell/open' && body.url === 'https://example.com/docs'));

    await page.click(link(907));
    await page.evaluate(() => openPeer('channel:41'));
    await page.waitForFunction(() => window.linkNav.slowAnswered);
    assert.equal(await page.$eval('#chat-title', (e) => e.textContent), 'Source channel', 'a stale link reply must not steal the chosen chat');
    const routes = await page.evaluate(() => window.linkNav.requests.map(({path}) => path));
    assert.ok(!routes.some((p) => /^\/api\/send/.test(p)), 'opening links never sends an ordinary message');
    assert.equal(routes.filter(p => p === '/api/bot/start').length, 1, 'only the explicit click starts a bot');
    assert.equal(page.url(), shellURL);
    assert.deepEqual(errors, []);
    console.log('Telegram link clicks open exact public/private posts and bot chats, keep invite preview/approval and exact post retry separate, and ignore stale navigation.');
  } finally { await browser.close(); }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
}).finally(() => server.close());
