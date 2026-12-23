const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const puppeteer = require('puppeteer-core');
const { overflow } = require('./overflow');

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
      const contact = { key:'user:62', title:'Resolved fixture contact', id:62, kind:'user' };
      const bot = { key:'user:61', title:'Resolved fixture bot', id:61, kind:'user', bot:true };
      const privateChat = { key:'channel:71', title:'Private fixture group', id:71, kind:'channel', group:true };
      const folderChats = [
        { peer:'channel:81', title:'Alexander [ Public Users ]', kind:'group', subscribers:25159 },
        { peer:'channel:82', title:'ILLEGAL SERVER', kind:'channel', subscribers:28117 },
        { peer:'channel:83', title:'Courses Hub [ Updates ]', kind:'group', subscribers:56171 },
        { peer:'channel:84', title:'Alex content lists', kind:'channel', subscribers:15281 },
        { peer:'channel:85', title:'English Tutorial', kind:'channel', subscribers:4102 },
        { peer:'channel:86', title:'مجلد الدورات', kind:'group', subscribers:903 },
      ];
      stat.folder = { title:'Courses hub', slug:'fixture_folder', chats:folderChats, already:false };
      const linkTargets = [
        ['Open public post', 'tg://resolve?domain=fixture_news&post=73'],
        ['Open bot', 'https://t.me/fixture_bot?start=fixture_91'],
        ['Open private post', 'https://t.me/c/71/316'],
        ['Join fixture', 'https://t.me/+fixture_invite'],
        ['Unsupported action', 'tg://proxy?server=example.net'],
        ['External example', 'https://example.com/docs'],
        ['Slow link', 'https://t.me/slow_fixture'],
        ['Open public channel', 'https://t.me/fixture_news'],
        ['Add folder', 'https://t.me/addlist/fixture_folder'],
        ['Open contact', 'https://t.me/fixture_contact'],
      ];
      function message(peer, id, text, entities = []) {
        return { peer_key:peer.key, sender_key:peer.key, msg_id:id,
          ts:1700000010 + id, text, entities:JSON.stringify(entities) };
      }
      window.ipc = { postMessage(raw) {
        const { id, path, body } = JSON.parse(raw);
        const u = new URL(path, location.origin);
        stat.requests.push({ path, body });
        const reply = (data, status = 200) => {
          if (u.pathname === '/api/open-link' && body?.url === linkTargets[7][1] && data.kind === 'telegram') {
            data = { ...data, can_join:!stat.publicMember, join_pending:stat.reopenPending === true,
              join_unconfirmed:stat.reopenUnconfirmed === true };
          }
          return window.__unoReply(id, status, data);
        };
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
        if (u.pathname === '/api/messages' && u.searchParams.get('peer') === channel.key &&
            !u.searchParams.has('around') && !u.searchParams.has('cached') && stat.holdLatest) {
          stat.releaseLatest = () => {
            stat.holdLatest = false;
            reply({peers:{[channel.key]:channel},messages:[message(channel,74,'New public fixture')]});
          };
          return;
        }
        if (u.pathname === '/api/channel/join' && stat.holdJoin) {
          stat.releaseJoin = () => {
            stat.holdJoin = false;
            reply({ok:true,peer:body.peer,status:stat.heldJoinStatus || 'joined'});
          };
          return;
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
            if (/^(?:javascript|data|vbscript):/i.test(body.url)) return reply({kind:'external'});
            switch (body.url) {
              case linkTargets[9][1]: return reply({kind:'telegram',peer:contact.key,peer_details:contact});
              case linkTargets[0][1]: return reply({kind:'telegram',peer:channel.key,peer_details:channel,post:73,verify_link_access:true});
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
                  // The card must show what Telegram knows about the invite:
                  // a scam invite that looks like any other is the bug.
                  verified:stat.inviteMode !== 'scam', scam:stat.inviteMode === 'scam', fake:false,
                  participants:stat.inviteMode === 'scam' ? 0 : 1234,
                }});
              }
              case linkTargets[4][1]: return reply({kind:'unsupported',message:'Fixture proxy links are unsupported.'});
              case linkTargets[5][1]: return reply({kind:'external'});
              case linkTargets[7][1]: return reply({kind:'telegram',peer:channel.key,peer_details:channel,can_join:true,
                join_request:stat.joinRequest === true});
              case linkTargets[8][1]: return reply({kind:'confirm',action:'add_folder',folder:{ ...stat.folder,
                eligible:stat.folder.already ? [] : stat.folder.chats.map(chat => chat.peer) }});
            }
          }
          if (u.pathname === '/api/channel/join') {
            stat.joins = (stat.joins || 0) + 1;
            if (stat.joinFailure) return reply({error:'Raw fixture RPC error',code:stat.joinFailure},502);
            return reply({ ok:true, peer:stat.joinWrongPeer ? 'channel:999' : body.peer, status:stat.joinStatus || 'joined' });
          }
          if (u.pathname === '/api/folder/add') {
            stat.folderAdds = (stat.folderAdds || 0) + 1;
            return reply({ ok: true, joined: body.peers.length });
          }
          if (u.pathname === '/api/messages') {
            const key = u.searchParams.get('peer');
            const around = u.searchParams.get('around');
            if (key === source.key) return reply({peers:{[key]:source},messages:linkTargets.map(([text,url],i) =>
              message(source, 901 + i, text, [{t:'texturl',o:0,l:text.length,u:url}]))});
            if (key === channel.key && around === '73' && u.searchParams.get('verify_access') === '1') {
              return reply({peers:{[key]:channel}, messages:[message(channel,73,'Exact public fixture')]});
            }
            if (key === channel.key && !around && stat.denyLatest) {
              return reply({peers:{[key]:channel}, messages:[message(channel,73,'STALE-CH-PRIVATE-FIXTURE')],refresh_failed:true});
            }
            if (key === channel.key && !around && stat.publicMember) {
              return reply({peers:{[key]:channel}, messages:[message(channel,74,'Verified member fixture')]});
            }
            if (key === channel.key && !around && u.searchParams.get('verify_access') === '1') {
              return reply({peers:{[key]:channel}, messages:[message(channel,73,'Exact public fixture')]});
            }
            if (key === privateChat.key && around === '316' && u.searchParams.get('linked') === '1' &&
                u.searchParams.get('verify_access') === '1') {
              if (!stat.privateAvailable) return reply({error:'Fixture account needs to reconnect'}, 503);
              if (stat.interruptedPost) return reply({code:'history_refill_stale',error:'Fixture chat history changed'}, 503);
              if (stat.wrongPost) return reply({messages:[message(privateChat,317,'Not the linked post')]});
              return reply({peers:{[key]:privateChat}, messages:[message(privateChat,316,'Exact private fixture')]});
            }
            if (key === contact.key) return reply({peers:{[key]:contact},messages:[message(contact,62,'Normal user history')]});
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
    await page.click(link(910));
    await page.waitForSelector('.msg[data-id="62"]');
    assert.equal(await page.$eval('#chat-title', e => e.textContent), 'Resolved fixture contact');
    assert.equal(await page.$eval('#channel-join', e => e.hidden), true);
    assert.equal(await page.$eval('#bot-link-start', e => e.hidden), true);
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
    await page.click('#btn-chat-actions');
    await page.click('[data-chat-header-action="reload"]');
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
    await page.click('#btn-chat-actions');
    await page.click('[data-chat-header-action="reload"]');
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
    assert.deepEqual(await inviteWrites(), [{title:'Fixture news <b>channel</b>',type:'channel',request_needed:false,
      verified:true,scam:false,fake:false,participants:1234}], 'the card is confirmed with the preview it showed');
    assert.equal(await page.$eval('#chat-title', (e) => e.textContent), 'Source channel');
    await page.click('#chat-invite-cancel');

    // The invite card carries Telegram's own verdict on the invite.
    const badge = (id) => page.$eval(id, (e) => (e.hidden ? null : e.textContent));
    assert.equal(await badge('#chat-invite-verified'), 'Verified', 'a verified invite says so');
    assert.equal(await badge('#chat-invite-scam'), null, 'a clean invite is not branded');
    assert.equal(await badge('#chat-invite-participants'), '1234 members', 'the card counts the members');
    assert.equal(await page.$eval('#chat-invite', (e) => e.classList.contains('warned')), false);
    await page.evaluate(() => { window.linkNav.inviteMode = 'scam'; });
    await page.click(link(904));
    await page.waitForSelector('#chat-invite[open]', {timeout:2000});
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(await badge('#chat-invite-scam'), 'Scam', 'a scam invite is branded');
    assert.equal(await badge('#chat-invite-verified'), null, 'and is not also called verified');
    assert.equal(await badge('#chat-invite-participants'), null, 'no member count is invented for it');
    assert.equal(await page.$eval('#chat-invite', (e) => e.classList.contains('warned')), true);
    assert.equal(await page.$eval('#chat-invite-join', (e) => getComputedStyle(e).textTransform), 'none');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#chat-invite[open]', {hidden:true});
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

    const joins = () => page.evaluate(() => window.linkNav.requests
      .filter(({ path }) => path === '/api/channel/join').map(({ body }) => body));
    await source();
    await page.evaluate(() => { window.linkNav.holdLatest = true; });
    await page.click(link(908));
    await page.waitForFunction(() => typeof window.linkNav.releaseLatest === 'function');
    assert.equal(await page.$eval('#composer', el => el.disabled), true, 'preview locks sending before history returns');
    await source();
    await page.evaluate(() => { window.linkNav.releaseLatest(); });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.$eval('#chat-title', e => e.textContent), 'Source channel');
    assert.equal(await page.$eval('#channel-join', el => el.hidden), true, 'late history cannot show the old Join bar in another chat');
    assert.equal(await page.$eval('#composer', el => el.disabled), false);
    assert.deepEqual(await joins(), []);

    await page.evaluate(() => { window.linkNav.denyLatest = true; });
    await page.click(link(908));
    await page.waitForSelector('#chat-retry', {visible:true});
    assert.doesNotMatch(await page.$eval('#messages', e => e.textContent), /STALE-CH-PRIVATE-FIXTURE/);
    assert.equal(await page.$eval('#channel-join', el => el.hidden), true, 'failed live authorization does not show Join over cached history');
    await page.evaluate(() => { window.linkNav.denyLatest = false; });
    await source();

    const latestReads = () => page.evaluate(() => window.linkNav.requests
      .filter(({path}) => path.startsWith('/api/messages?peer=channel%3A51') && !path.includes('around=') && !path.includes('cached=1'))
      .length);
    const beforeLatest = await latestReads();
    await page.click(link(908));
    await page.waitForSelector('#channel-join', { visible: true });
    assert.equal(await latestReads(), beforeLatest + 1, 'latest opens with one live history read');
    assert.equal(await page.evaluate(() => window.linkNav.requests.some(({path,body}) =>
      path === '/api/read' && body?.peer === 'channel:51')),false,'public preview never sends a read acknowledgement');
    await new Promise((r) => setTimeout(r, 250));
    await shoot(page, 'public-channel-join');
    assert.equal(await page.$eval('#chat-title', (e) => e.textContent), 'Resolved channel');
    assert.equal(await page.$('#chat-invite[open]'), null, 'a public channel link never opens the invite card');
    assert.deepEqual(await page.evaluate(() => window.linkNav.prompts), [], 'a public channel link never uses a system confirmation');
    assert.equal(await page.$eval('#channel-join-label', (e) => e.textContent), 'Resolved channel');
    assert.equal(await page.$eval('#channel-join-btn', (e) => e.textContent), 'Join');
    assert.equal(await page.$eval('#composer', (el) => el.disabled), true, 'a preview does not accept a message it cannot send');
    assert.equal(await page.$eval('#btn-send', (el) => el.disabled), true);
    assert.deepEqual(await joins(), [], 'opening a public channel joins nothing');
    await page.$eval('#channel-join-btn', el => el.click());
    assert.deepEqual(await joins(), [], 'script activation cannot join');
    await page.click('#channel-join-btn');
    await page.waitForFunction(() => document.querySelector('#channel-join-status').textContent.includes('Joined on Telegram.'));
    await new Promise((r) => setTimeout(r, 250));
    await shoot(page, 'public-channel-joined');
    assert.deepEqual(await joins(), [{ peer: 'channel:51' }], 'the Join button is the thing that joins');
    assert.equal(await page.$eval('#channel-join-btn', (el) => el.hidden), true);
    assert.equal(await page.$eval('#composer', (el) => el.disabled), false, 'joining unlocks the composer');
    assert.equal(await page.$eval('#btn-send', (el) => el.disabled), false);
    // A channel that only admits approved people must not promise a join.
    // A channel that only admits approved people answers the join with a
    // pending request. That is not a join: the composer must stay locked and
    // the status must not claim it happened.
    await source();
    await page.evaluate(() => { window.linkNav.joinStatus = 'pending'; });
    await page.click(link(908));
    await page.waitForSelector('#channel-join', { visible: true });
    await page.click('#channel-join-btn');
    // Wait on the join being answered, not on the copy: a regression in the
    // copy must read as the copy, not as a hang in a selector.
    await page.waitForFunction(() => window.linkNav.joins === 2);
    await new Promise((r) => setTimeout(r, 300));
    assert.match(await page.$eval('#channel-join-status', (e) => e.textContent),
      /admin needs to approve/, 'a pending request says the request is waiting');
    assert.equal(await page.$eval('#composer', (el) => el.disabled), true, 'a pending request does not unlock the composer');
    assert.equal(await page.$eval('#btn-send', (el) => el.disabled), true);
    assert.equal(await page.$eval('#channel-join-status', (e) => e.textContent.includes('Joined on Telegram')), false,
      'a pending request is not reported as joined');
    assert.equal(await page.$eval('#channel-join-btn', (el) => el.hidden), true);
    await page.evaluate(() => { window.linkNav.joinStatus = 'joined'; });

    await source();
    await page.evaluate(() => { window.linkNav.joinRequest = true; });
    await page.click(link(908));
    await page.waitForSelector('#channel-join', { visible: true });
    assert.equal(await page.$eval('#channel-join-btn', (e) => e.textContent), 'Request to join',
      'an approval-only channel asks instead of joining');
    await new Promise((r) => setTimeout(r, 150));
    await shoot(page, 'public-channel-request');
    await page.evaluate(() => { window.linkNav.joinRequest = false; });
    await source();
    assert.equal(await page.$eval('#channel-join', (el) => el.hidden), true, 'opening another chat clears the join banner');
    await source();
    await page.click(link(909));
    await page.waitForSelector('#folder-add[open]');
    await new Promise((r) => setTimeout(r, 250));
    const folderShots = process.env.INVITE_DIRECT_SHOTS || '';
    const folderShot = async (name) => { if (folderShots) await page.screenshot({ path: require('node:path').join(folderShots, name + '.png') }); };
    await folderShot('folder-add-all');
    assert.deepEqual(await page.evaluate(() => window.linkNav.prompts), [], 'a folder link never uses a system confirmation');
    assert.equal(await page.$eval('#folder-add-title', (e) => e.textContent), 'Add Folder');
    assert.match(await page.$eval('#folder-add-description', (e) => e.textContent), /Courses hub/);
    const rows = () => page.$$eval('#folder-add-list .folder-add-row', els => els.map(el => ({
      peer: el.dataset.peer, name: el.querySelector('.folder-add-name').textContent,
      checked: el.querySelector('input').checked,
    })));
    const rowState = await rows();
    assert.equal(rowState.length, 6, 'the dialog lists every chat the folder carries');
    assert.ok(rowState.every(r => r.checked), 'every chat starts checked');
    assert.equal(await page.$eval('#folder-add-count', (e) => e.textContent), '6 chats to join');
    assert.equal(await page.$eval('#folder-add-submit', (e) => e.textContent), 'Add Courses hub 6');
    assert.deepEqual(await page.evaluate(() => (window.linkNav.folderAdds || 0)), 0, 'opening a folder link joins nothing');

    await page.evaluate(() => {
      for (const id of ['folder-add-channel-82', 'folder-add-channel-85']) document.getElementById(id).click();
    });
    assert.equal(await page.$eval('#folder-add-count', (e) => e.textContent), '6 chats to join', 'the header still counts the chats on offer');
    assert.equal(await page.$eval('#folder-add-submit', (e) => e.textContent), 'Add Courses hub 4');
    await folderShot('folder-add-two-unchecked');

    assert.equal(await page.$eval('#folder-add-toggle', (e) => e.textContent), 'Select All', 'the control offers the inverse of the current state');
    await page.click('#folder-add-toggle');
    assert.equal((await rows()).filter(r => r.checked).length, 6, 'Select All restores every box');
    assert.equal(await page.$eval('#folder-add-toggle', (e) => e.textContent), 'Deselect All');
    await page.click('#folder-add-toggle');
    assert.equal((await rows()).filter(r => r.checked).length, 0, 'Deselect All clears every box');
    assert.equal(await page.$eval('#folder-add-count', (e) => e.textContent), '6 chats to join');
    assert.equal(await page.$eval('#folder-add-submit', (e) => e.disabled), true, 'nothing selected adds nothing');
    await page.click('#folder-add-toggle');
    assert.equal((await rows()).filter(r => r.checked).length, 6, 'and back on again');
    await page.evaluate(() => {
      for (const id of ['folder-add-channel-82', 'folder-add-channel-85']) document.getElementById(id).click();
    });
    assert.equal(await page.$eval('#folder-add-submit', (e) => e.textContent), 'Add Courses hub 4');
    await page.click('#folder-add-submit');
    await page.waitForSelector('#folder-add[open]', { hidden: true });
    await new Promise((r) => setTimeout(r, 250));
    await folderShot('folder-add-after');
    if (process.env.INVITE_DIRECT_SHOTS) {
      // Identify, rather than guess at, the floating bar that shows up over the
      // message list once the dialog closes.
      const hover = await page.evaluate(() => {
        const at = document.elementFromPoint(500, 570);
        const chain = [];
        for (let n = at; n && chain.length < 5; n = n.parentElement) {
          chain.push({ tag: n.tagName, id: n.id, cls: typeof n.className === 'string' ? n.className : '' });
        }
        const bars = [...document.querySelectorAll('body *')]
          .filter((e) => {
            if (e.closest('#folder-add') || e.closest('dialog')) return false;
            const cs = getComputedStyle(e);
            if (cs.position !== 'absolute' && cs.position !== 'fixed') return false;
            const r = e.getBoundingClientRect();
            return r.width > 60 && r.height > 12 && cs.visibility !== 'hidden' && cs.display !== 'none' &&
              e.querySelectorAll('button, [role="menuitem"]').length >= 3;
          })
          .map((e) => {
            const r = e.getBoundingClientRect();
            return { id: e.id, cls: String(e.className), rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] };
          });
        return { at: chain, bars };
      });
      console.log('HOVERPROBE ' + JSON.stringify(hover));
      await page.mouse.move(1150, 740);
      await new Promise((r) => setTimeout(r, 300));
      await folderShot('folder-add-after-neutral');
    }
    // The dialog localizes with the shell around it, not only in spite of it.
    await source();
    await page.evaluate(() => { LANG = 'ar'; applyLocale(); });
    await page.click(link(909));
    await page.waitForSelector('#folder-add[open]');
    const arabic = await page.evaluate(() => ({
      title: document.querySelector('#folder-add-title').textContent,
      cancel: document.querySelector('#folder-add-cancel').textContent.trim(),
      count: document.querySelector('#folder-add-count').textContent,
      submit: document.querySelector('#folder-add-submit').textContent,
    }));
    assert.equal(arabic.title, '\u0625\u0636\u0627\u0641\u0629 \u0645\u062c\u0644\u062f', 'the folder dialog title is translated, not left in English');
    assert.equal(arabic.cancel, '\u0625\u0644\u063a\u0627\u0621', 'the dialog cancel reads like the rest of the shell');
    assert.ok(arabic.count.indexOf('chats to join') === -1, 'the chat count is translated');
    assert.ok(arabic.submit.indexOf('Add ') !== 0, 'the add button is translated');
    await new Promise((r) => setTimeout(r, 400));
    await folderShot('folder-add-arabic');
    await page.click('#folder-add-cancel');
    await page.evaluate(() => { LANG = 'en'; applyLocale(); });
    assert.deepEqual(await page.evaluate(() => window.linkNav.requests
      .filter(({ path }) => path === '/api/folder/add').map(({ body }) => body)),
      [{ slug: 'fixture_folder', peers: ['channel:81', 'channel:83', 'channel:84', 'channel:86'] }],
      'the button adds the folder with exactly the chats left ticked');

    // The combined flow: a public channel preview joined, then a folder link.
    // They act on the same view, so a stray bar or a stale checkbox set would
    // show up here and nowhere else.
    await source();
    await page.click(link(908));
    await page.waitForSelector('#channel-join', { visible: true });
    const barFresh = await page.evaluate(() => ({
      buttonShown: !document.querySelector('#channel-join-btn').hidden,
      buttonEnabled: !document.querySelector('#channel-join-btn').disabled,
      buttonText: document.querySelector('#channel-join-btn').textContent,
      status: document.querySelector('#channel-join-status').textContent,
      composerLocked: document.querySelector('#composer').disabled,
    }));
    assert.deepEqual(barFresh, { buttonShown: true, buttonEnabled: true, buttonText: 'Join', status: 'You are previewing this channel. Join to post and to keep it in your chats.', composerLocked: true },
      'the join bar starts fresh on a new preview, with the composer locked while the join is undecided');
    await page.click('#channel-join-btn');
    await page.waitForFunction(() => document.querySelector('#channel-join-status').textContent.includes('Joined on Telegram.'));
    assert.equal(await page.$eval('#channel-join-btn', (el) => el.hidden), true);
    assert.equal(await page.$eval('#composer', (el) => el.disabled), false, 'a joined preview unlocks the composer');
    // Back to the chat that holds the folder link: no chat switch may carry the
    // join bar or its lock across.
    await source();
    assert.equal(await page.$eval('#channel-join', (el) => el.hidden), true, 'the join bar does not follow the reader into the next chat');
    assert.equal(await page.$eval('#composer', (el) => el.disabled), false, 'the join lock does not follow the reader either');
    await page.click(link(909));
    await page.waitForSelector('#folder-add[open]');
    assert.equal(await page.$eval('#channel-join', (el) => el.hidden), true, 'the folder dialog never appears behind a live channel join bar');
    assert.equal(await page.$eval('#composer', (el) => el.disabled), false, 'the folder dialog does not inherit the join lock');
    assert.equal((await rows()).filter((r) => r.checked).length, 6, 'the folder dialog opens fresh, not with the previous run boxes');
    assert.equal(await page.$eval('#folder-add-submit', (el) => el.disabled), false);
    await page.click('#folder-add-cancel');
    assert.equal(await page.$eval('#channel-join', (el) => el.hidden), true, 'cancelling the folder dialog does not bring the join bar back');
    // And the other direction: a folder dialog must not leave anything in the
    // join bar the next preview inherits.
    await page.click(link(908));
    await page.waitForSelector('#channel-join', { visible: true });
    const barAfterFolder = await page.evaluate(() => ({
      buttonShown: !document.querySelector('#channel-join-btn').hidden,
      buttonEnabled: !document.querySelector('#channel-join-btn').disabled,
      buttonText: document.querySelector('#channel-join-btn').textContent,
      status: document.querySelector('#channel-join-status').textContent,
      composerLocked: document.querySelector('#composer').disabled,
    }));
    assert.deepEqual(barAfterFolder, { buttonShown: true, buttonEnabled: true, buttonText: 'Join', status: 'You are previewing this channel. Join to post and to keep it in your chats.', composerLocked: true },
      'a folder dialog leaves nothing behind in the channel join bar');
    await source();
    assert.equal(await page.$eval('#channel-join', (el) => el.hidden), true);
    assert.equal(await page.$eval('#composer', (el) => el.disabled), false);

    await source();
    await page.click(link(909));
    await page.waitForSelector('#folder-add[open]');
    await page.evaluate(() => { window.linkNav.folder = { ...window.linkNav.folder, already: true }; });
    await page.keyboard.press('Escape');
    await page.waitForSelector('#folder-add[open]', { hidden: true });
    await page.click(link(909));
    await page.waitForSelector('#folder-add[open]');
    assert.equal(await page.$eval('#folder-add-submit', (e) => e.hidden), true, 'a folder already added offers no button');
    await page.click('#folder-add-cancel');

    const beforeRetired = await joins();
    assert.deepEqual(beforeRetired, [{peer:'channel:51'},{peer:'channel:51'},{peer:'channel:51'}],
      'the three earlier trusted scenarios each submitted once');
    await page.evaluate(() => { window.linkNav.holdJoin = true; window.linkNav.heldJoinStatus = 'pending'; });
    await page.click(link(908));
    await page.waitForSelector('#channel-join', {visible:true});
    await page.click('#channel-join-btn');
    await page.waitForFunction(() => typeof window.linkNav.releaseJoin === 'function');
    await page.evaluate(() => { setAccountSwitchBusy(true); });
    await page.waitForSelector('#channel-join', {hidden:true});
    await page.evaluate(() => { setAccountSwitchBusy(false); });
    await source();
    await page.evaluate(() => { window.linkNav.releaseJoin(); });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.$eval('#channel-join', el => el.hidden), true, 'an acknowledgement from a retired account cannot restore the Join bar');
    assert.equal(await page.$eval('#composer', el => el.disabled), false, 'retired acknowledgement does not touch the active composer');
    assert.deepEqual(await joins(), [...beforeRetired, {peer:'channel:51'}], 'the retiring preview submits no follow-up');

    await page.setViewport({width:380,height:720});
    await page.evaluate(() => { LANG = 'ar'; applyLocale(); window.linkNav.joinStatus = 'pending'; });
    await page.click(link(908));
    await page.waitForSelector('#channel-join-btn', {visible:true});
    await page.focus('#channel-join-btn');
    const beforeRequest = (await joins()).length;
    const beforeDialogs = await page.evaluate(() => linkNav.requests.filter(r => r.path.startsWith('/api/dialogs')).length);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#channel-join-status').textContent.startsWith('أُرسل الطلب.'), {timeout:5000});
    assert.match(await page.$eval('#channel-join-status', e => e.textContent), /^أُرسل الطلب\./);
    assert.equal(await page.$eval('#channel-join', e => getComputedStyle(e).direction), 'rtl');
    // The direction check above says it is Arabic; this one asks whether it fits
    // in a way that can see an Arabic overflow.
    const join = await overflow(page, '#channel-join');
    assert.equal(join.horizontal, false, JSON.stringify(join));
    assert.equal(await page.$eval('#channel-join-btn', e => e.hidden), true);
    assert.equal(await page.$eval('#composer', e => e.disabled), true, 'pending approval cannot unlock sending');
    assert.equal(await page.$eval('#btn-send', e => e.disabled), true);
    await page.keyboard.press('Enter');
    assert.equal((await joins()).length, beforeRequest + 1, 'waiting for admin approval has no replay');
    assert.equal(await page.evaluate(() => linkNav.requests.filter(r => r.path.startsWith('/api/dialogs')).length), beforeDialogs,
      'pending approval does not refresh member dialogs');
    await source();
    await page.evaluate(() => { window.linkNav.reopenPending = true; });
    await page.click(link(908));
    await page.waitForFunction(() => document.querySelector('#channel-join-status').textContent.includes('أُرسل الطلب.'));
    assert.equal(await page.$eval('#channel-join-btn', e => e.hidden), true, 'same-session reopen keeps the pending state without another join');
    assert.equal((await joins()).length, beforeRequest + 1);
    await page.evaluate(() => { window.linkNav.publicMember = true; });
    await page.evaluate(() => openTelegramLinkPeer({peer:'channel:51',can_join:false}));
    await page.waitForFunction(() => document.querySelector('#messages').textContent.includes('Verified member fixture'));
    assert.equal(await page.$eval('#channel-join', e => e.hidden), true, 'verified member routes do not retain same-chat pending UI');
    assert.equal(await page.$eval('#composer', e => e.disabled), false);
    await source();
    await page.evaluate(() => { LANG = 'en'; applyLocale(); window.linkNav.reopenPending = false; window.linkNav.joinWrongPeer = true; window.linkNav.publicMember = false; });
    await page.setViewport({width:1280,height:800});
    await page.click(link(908));
    await page.waitForSelector('#channel-join-btn', {visible:true});
    await page.click('#channel-join-btn');
    await page.waitForFunction(() => document.querySelector('#channel-join-status').textContent === 'Could not join this channel. Try again.');
    assert.equal(await page.$eval('#composer', e => e.disabled), true, 'a different peer cannot complete this join');
    await source();

    for (const [code, expected, retry] of [
      ['join_limit', 'You have reached your Telegram channel limit. Leave another chat first.', false],
      ['join_restricted', 'Telegram has restricted this account in this channel.', false],
      ['join_unconfirmed', 'Could not confirm membership. Reopen this channel to check.', false],
      ['temporary', 'Could not join this channel. Try again.', true],
    ]) {
      await page.evaluate(code => Object.assign(window.linkNav, {
        joinFailure:code, joinRequest:true, joinWrongPeer:false,
      }), code);
      const count = (await joins()).length;
      await page.click(link(908));
      await page.waitForSelector('#channel-join-btn', {visible:true});
      await page.focus('#channel-join-btn');
      await page.keyboard.press('Enter');
      await page.waitForFunction(n => window.linkNav.requests.filter(r => r.path === '/api/channel/join').length === n, {}, count + 1);
      const view = await page.evaluate(() => {
        const button = document.querySelector('#channel-join-btn');
        return {
          text:document.querySelector('#channel-join-status').textContent,
          retry:!button.disabled && !button.hidden, label:button.textContent,
          locked:document.querySelector('#composer').disabled && document.querySelector('#btn-send').disabled,
        };
      });
      assert.deepEqual(view, {text:expected, retry, label:'Request to join', locked:true}, code);
      assert.equal((await joins()).length, count + 1, 'no background retry');
      if (retry) {
        await page.evaluate(() => openPeer('channel:51'));
        assert.equal(await page.$eval('#channel-join-btn', e => e.textContent), 'Request to join', 'same-channel navigation preserves approval');
      }
      await source();
      if (code === 'join_unconfirmed') {
        await page.evaluate(() => { window.linkNav.reopenUnconfirmed = true; });
        await page.click(link(908));
        await page.waitForFunction(msg => document.querySelector('#channel-join-status').textContent === msg, {}, expected);
        assert.equal(await page.$eval('#channel-join-btn', e => e.hidden), true, 'reopening an unresolved join cannot replay it');
        assert.equal(await page.$eval('#composer', e => e.disabled), true);
        assert.equal((await joins()).length, count + 1);
        await page.evaluate(() => { window.linkNav.reopenUnconfirmed = false; });
        await source();
      }
    }

    await page.click(link(905));
    await page.waitForFunction(() => document.querySelector('#toasts').textContent.includes('Fixture proxy links are unsupported'));
    assert.equal(await page.evaluate(() => window.linkNav.requests.some(({path}) => path === '/__shell/open')), false);
    await page.click(link(906));
    await page.waitForFunction(() => window.linkNav.requests.some(({path,body}) => path === '/__shell/open' && body.url === 'https://example.com/docs'));

    // A fragment anchor keeps its default action and never reaches the core.
    const fragment = await page.evaluate(() => {
      const a = document.createElement('a');
      a.href = '#fragment-probe-target';
      a.textContent = 'fragment';
      document.body.appendChild(a);
      let seen = null;
      const observe = (event) => { seen = { prevented: event.defaultPrevented }; event.preventDefault(); };
      document.addEventListener('click', observe);
      const before = window.linkNav.requests.length;
      a.click();
      document.removeEventListener('click', observe);
      const requests = window.linkNav.requests.slice(before).map(({ path }) => path);
      a.remove();
      return { ...seen, requests };
    });
    assert.deepEqual(fragment, { prevented: false, requests: [] },
      'a fragment link keeps its default action and never reaches the core');

    // Every non-fragment link is intercepted by the app's router, including
    // schemes the browser can execute or that are not web links. None may run
    // in this origin or reach the shell opener; the core classifies each as
    // external and openExternal refuses it with the existing toast.
    const shellOpens = () => page.evaluate(() => window.linkNav.requests.filter(({ path }) => path === '/__shell/open').length);
    const originURL = page.url();
    for (const raw of ['javascript:window.__pwned=1', 'data:text/html,<script>window.__pwned=1</script>', 'vbscript:msgbox(1)']) {
      const before = await page.evaluate(() => window.linkNav.requests.filter(({ path }) => path === '/api/open-link').length);
      const opensBefore = await shellOpens();
      const resolved = await page.evaluate((href) => {
        let a = document.getElementById('scheme-probe');
        if (!a) {
          a = document.createElement('a');
          a.id = 'scheme-probe';
          document.body.appendChild(a);
        }
        a.setAttribute('href', href);
        a.textContent = href;
        const resolved = a.href;
        a.click();
        return resolved;
      }, raw);
      await page.waitForFunction((n) => window.linkNav.requests.filter(({ path }) => path === '/api/open-link').length > n, {}, before);
      await page.waitForFunction(() => document.querySelector('#toasts').textContent.includes('That link cannot be opened.'));
      const routed = await page.evaluate(() => window.linkNav.requests.filter(({ path }) => path === '/api/open-link').at(-1));
      assert.equal(routed.body.url, resolved, 'the non-web scheme is handed to the core for classification');
      assert.equal(await shellOpens(), opensBefore, 'a non-web scheme never reaches the shell opener');
      assert.equal(await page.evaluate(() => window.__pwned), undefined, 'no non-web scheme executes in the app origin');
      assert.equal(page.url(), originURL, 'no non-web scheme navigates the app');
    }
    await page.evaluate(() => document.getElementById('scheme-probe')?.remove());

    // Saving a photo writes a file. The viewer's save makes a blob: anchor with
    // download set and clicks it; the document listener must leave that click to
    // the browser rather than routing blob: to the core, which refuses it - the
    // person saw "That link cannot be opened." and then "Photo saved." with no
    // file on disk.
    const downloadDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'uno-save-'));
    const downloads = await page.createCDPSession();
    await downloads.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
    const opensBeforeSave = await page.evaluate(() => window.linkNav.requests.filter(({ path }) => path === '/api/open-link').length);
    await page.evaluate(() => {
      const blob = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' });
      const a = document.createElement('a');
      a.id = 'save-probe';
      a.href = URL.createObjectURL(blob);
      a.download = 'uno-photo-1.png';
      a.hidden = true;
      document.body.append(a);
      a.click();
    });
    const wrote = async () => {
      for (let i = 0; i < 60; i++) {
        if (fs.readdirSync(downloadDir).some((f) => f === 'uno-photo-1.png')) return true;
        await new Promise((r) => setTimeout(r, 100));
      }
      return false;
    };
    assert.ok(await wrote(), 'a save writes the file: ' + JSON.stringify(fs.readdirSync(downloadDir)));
    assert.equal(await page.evaluate(() => window.linkNav.requests.filter(({ path }) => path === '/api/open-link').length), opensBeforeSave,
      'a download is the browser\'s, not a link routed to the core');
    await page.evaluate(() => document.getElementById('save-probe')?.remove());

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
