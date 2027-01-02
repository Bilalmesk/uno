const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: {width: 1200, height: 800},
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(process.argv[2], {waitUntil: 'networkidle2'});
    await page.waitForSelector('#chatlist .row');
    const result = await page.evaluate(async () => {
      const peer = 'user:1', box = document.querySelector('#messages');
      const row = state.dialogs.find(d => d.peer.key === peer);
      Object.assign(row.dialog, {top_message: 200, read_inbox: 200, unread: 0, unread_mark: false});
      const msg = (id, key = peer) => ({msg_id:id, peer_key:key, sender_key:key,
        ts:1700000000 + id, text:'رسالة من الفريق | Report ' + id});
      const slice = (first, n, key) => Array.from({length:n}, (_, i) => msg(first + i, key));
      const fetchOriginal = window.fetch;
      const reads = [];
      let finish, offline = false;
      window.fetch = async (url, init) => {
        const u = new URL(url, location.href), q = u.searchParams;
        if (u.pathname === '/api/read') {
          reads.push(JSON.parse(init.body));
          return Response.json({});
        }
        if (u.pathname !== '/api/messages') return fetchOriginal(url, init);
        const key = q.get('peer');
        if (key !== peer) return Response.json({messages:[msg(1,key)]});
        if (q.has('after')) return new Promise(resolve => {
          finish = ids => resolve(Response.json({messages:ids.map(id => msg(id))}));
        });
        if (offline && !q.has('cached')) {
          return Response.json({messages:[],refresh_failed:true,refresh_reason:'flood_wait'});
        }
        const around = Number(q.get('around'));
        const messages = around ? slice(around - 20,41) : q.has('before') ? slice(101,50) : slice(151,50);
        return Response.json({messages,read_inbox:200,next_before:messages[0].msg_id});
      };
      await openPeer(peer,0,null,{latest:true});
      await loadOlder();
      const top = id => box.querySelector('.msg[data-id="' + id + '"]').getBoundingClientRect().top;
      box.scrollTop += top(126) - box.getBoundingClientRect().top - 12;
      const y = top(126);
      await openPeer('user:2',0,null,{latest:true});
      reads.length = 0;
      await openPeer(peer);
      const drift = top(126) - y;
      const newest = state.messages.at(-1).msg_id;
      const marker = top(126);
      const height = box.scrollHeight;
      const markerNode = box.querySelector('#load-more');
      markerNode.hidden = false;
      if (box.scrollHeight !== height || Math.abs(top(126) - marker) > 1) {
        throw Error('older loader moved history');
      }
      markerNode.hidden = true;
      const fetchPage = loadNewer();
      handleEvent('message',{peer_key:peer,message:msg(201)});
      handleEvent('delete',{peer_key:peer,ids:[newest+2]});
      handleEvent('delete',{peer_key:peer,ids:[newest+3],kept:true});
      handleEvent('message',{peer_key:peer,edited:true,message:{...msg(newest+4),edit_ts:10,text:'edited'}});
      finish([newest+4,newest+3,newest+2,newest+1,newest+1]);
      await fetchPage;
      const tail = state.messages.filter(m => m.msg_id <= newest + 4).slice(-3);
      if (!state.messages.some(m => m.msg_id === 201) || state.historyAfter !== newest + 4 ||
          box.querySelector('.msg[data-id="201"]')) throw Error('live tail skipped a gap');
      const afterDrift = top(126) - marker;
      const receipts = reads.length;
      offline = true;
      await openPeer(peer,0,null,{latest:true});
      const cached = state.messages.length;
      const sent = reads.length;
      appendMessage(msg(204));
      appendMessage(msg(202));
      return {drift,afterDrift,receipts,cached,sent,tail:tail.map(m=>m.msg_id-newest),
        kept:tail[1].deleted,edit:tail[2].text,order:state.messages.slice(-3).map(m=>m.msg_id)};
    });
    assert.ok(Math.abs(result.drift) <= 1 && Math.abs(result.afterDrift) <= 1, JSON.stringify(result));
    assert.deepEqual(result.tail,[1,3,4]);
    assert.equal(result.kept,true);
    assert.equal(result.edit,'edited');
    assert.equal(result.receipts,0);
    assert.equal(result.cached,50);
    assert.equal(result.sent,0);
    assert.deepEqual(result.order,[200,202,204]);
    const sends = await page.evaluate(async () => {
      const queue = [];
      const original = window.fetch;
      window.fetch = (url, init) => new URL(url, location.href).pathname === '/api/send'
        ? new Promise(resolve => queue.push(message => resolve(Response.json({message}))))
        : original(url, init);
      const send = () => {
        document.querySelector('#composer').value = 'same';
        return sendMessage();
      };
      const first = send(), second = send();
      const pending = state.messages.filter(m => m.pending);
      const reply = id => ({msg_id:id, text:'same', ts:1700000000 + id, out:true, peer_key:state.active});
      handleEvent('message', {peer_key:state.active,message:reply(206)});
      handleEvent('message', {peer_key:state.active,message:{...reply(206),text:'edited echo',edit_ts:8},edited:true});
      queue[1](reply(206));
      await second;
      queue[0](reply(205));
      await first;
      return {
        localIDs:new Set(pending.map(m => m.msg_id)).size,
        ids:state.messages.filter(m=>m.msg_id>=205 || m.msg_id<0).map(m=>m.msg_id),
        text:state.messages.at(-1).text,
        copies:document.querySelectorAll('.msg[data-id="206"]').length,
      };
    });
    assert.deepEqual(sends,{localIDs:2,ids:[205,206],text:'edited echo',copies:1});
    const fromGap = await page.evaluate(async () => {
      const peer = state.active;
      state.historyAfter = 200;
      state.resumeLoad = state.chatLoad;
      renderMessages();
      let reply;
      const original = window.fetch;
      window.fetch = (url, init) => new URL(url, location.href).pathname === '/api/send'
        ? new Promise(resolve => { reply = resolve; }) : original(url, init);
      document.querySelector('#composer').value = 'at the tail';
      const sending = sendMessage();
      const immediate = document.querySelector('#messages').textContent.includes('at the tail');
      reply(Response.json({message:{msg_id:207, text:'at the tail', ts:1700000207, out:true, peer_key:peer}}));
      await sending;
      return {immediate, edge:state.historyAfter, last:state.messages.at(-1)?.msg_id,
        copies:document.querySelectorAll('.msg[data-id="207"]').length};
    });
    assert.deepEqual(fromGap,{immediate:true,edge:0,last:207,copies:1});
    assert.deepEqual(errors,[]);
    console.log('PASS resume, page races, flood fallback and out-of-order arrivals',result);
  } finally { await browser.close(); }
})();
