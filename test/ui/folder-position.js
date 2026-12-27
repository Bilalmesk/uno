const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const extra = 'b'.repeat(32);
const url = process.argv[2] || 'http://127.0.0.1:8901/';
const IDs = ['telegram:21','all','telegram:22','telegram:23','telegram:24','archive'];

async function run(browser, lang, width) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  try {
    await page.setViewport({width,height:720,deviceScaleFactor:1.25});
    await page.evaluateOnNewDocument((lang, extra) => {
      const key = () => sessionStorage.fixtureActive || 'primary';
      const scope = () => key() === 'primary' ? 'a'.repeat(32) : extra;
      const reqs = window.folderRequests = [];
      localStorage.setItem('uno-lang', lang);
      localStorage.setItem('uno-profile:' + extra + ':uno-lang', lang);
      const dialogs = [
        {peer:{key:'user:7',kind:'user',title:'Fixture Seven'},dialog:{peer_key:'user:7',order_ts:2,unread:3,folder:0}},
        {peer:{key:'user:8',kind:'user',title:'Fixture Eight'},dialog:{peer_key:'user:8',order_ts:1,unread:2,folder:0}},
      ];
      const filters = [
        {id:21,title:'مجلد طويل جدا',include:['user:7']}, {id:0},
        {id:22,title:'Long fixture folder with a name',include:['user:8']},
        {id:23,title:'Third fixture',include:['user:7']},
        {id:24,title:'Fourth fixture',include:['user:7']},
      ];
      window.ipc = {postMessage(raw) {
        const req = JSON.parse(raw);
        const {id,path,account_scope:view} = req;
        const reply = (status,body) => queueMicrotask(() => window.__unoReply(id,status,body,view));
        if (path === '/api/accounts/bootstrap') {
          return reply(200,{active:key(),scope:scope(),profiles:[{id:'primary',label:'First Fixture'},{id:extra,label:'Second Fixture'}]});
        }
        if (view !== scope()) return reply(409,{error:'stale fixture'});
        if (path === '/api/state') return reply(200,{state:'ready',configured:true,self:{id:key()==='primary'?30:31,first_name:'Fixture'}});
        if (path === '/api/dialogs') return reply(200,{dialogs,chat_folders:{filters}});
        if (path === '/api/proxy') return reply(200,{enabled:false,kind:'mtproxy',address:'',secret:'',username:'',password:''});
        if (path === '/api/accounts/select') {
          sessionStorage.fixtureActive = req.body.id;
          return reply(200,{reload:true});
        }
        if (['/api/messages','/api/read','/api/read-partial','/api/dialog/action','/api/chat-folders'].includes(path.split('?')[0]) ||
            (req.method && req.method !== 'GET')) reqs.push(path);
        if (path.startsWith('/api/avatar')) return reply(404,{error:'no fixture photo'});
        return reply(200,{});
      }};
    },lang,extra);
    await page.goto(url, {waitUntil:'networkidle2'});
    const chip = id => '#folders [data-folder="' + id + '"]';
    await page.waitForSelector(chip('telegram:21'),{visible:true});
    const position = () => page.$eval('#folders', el => el.parentElement.id);
    const focus = () => page.evaluate(() => document.activeElement.dataset.folder || document.activeElement.id);
    const snapshot = () => page.$$eval('#folders .chip', nodes => nodes.map(el => ({
      id:el.dataset.folder, pressed:el.getAttribute('aria-pressed'), name:el.getAttribute('aria-label') || el.title,
      badge:el.querySelector('.folder-badge').textContent, tabindex:el.tabIndex
    })));
    const settle = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const visible = id => page.$eval(chip(id), el => {
      const a = el.getBoundingClientRect(), b = el.parentElement.getBoundingClientRect();
      return a.left >= b.left-2 && a.right <= b.right+2 && a.top >= b.top-2 && a.bottom <= b.bottom+2;
    });
    assert.equal(await position(),'sidebar','default side');
    await page.focus(chip('telegram:22'));
    await page.keyboard.press('Enter');
    const before = await snapshot();
    assert.deepEqual(before.map(x=>x.id),IDs,'server order including All position');
    assert.equal(before.find(x=>x.id==='telegram:22').pressed,'true');
    assert.ok(before.find(x=>x.id==='telegram:22').badge);
    const requests = await page.evaluate(() => window.folderRequests.slice());
    await page.evaluate(() => {
      window.folderNode = document.querySelector('#folders');
      window.folderButtons = [...window.folderNode.children];
    });
    // Trusted keyboard opens the folder settings from its menu, then chooses
    // the second option. This is also the focus-return path after moving a node.
    await page.focus(chip('telegram:22'));
    await page.keyboard.down('Shift');
    await page.keyboard.press('F10');
    await page.keyboard.up('Shift');
    await page.focus('#folder-menu [data-folder-action="settings"]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#settings[open]');
    assert.equal(await focus(),'folder-position','layout control exists and receives focus');
    assert.equal(await page.$eval('#folder-position',el=>el.options[1].textContent.trim()),lang==='ar'?'فوق المحادثات':'Above chats');
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(()=>document.querySelector('#folders').parentElement.id==='folder-top-slot');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#settings[open]',{hidden:true});
    await settle();
    assert.equal(await focus(),'telegram:22','return to exact invoking chip');
    assert.equal(before.find(x=>x.tabindex===0).id,'telegram:22','applied folder owns the roving Tab stop before placement changes');
    assert.deepEqual(await snapshot(),before,'filter, counts, order and roving stop preserved');
    assert.ok(await page.evaluate(()=>window.folderNode===document.querySelector('#folders') &&
      window.folderButtons.every((el,i)=>el===window.folderNode.children[i]) && document.querySelectorAll('#folders').length===1));
    assert.ok(await visible('telegram:22'),'selected chip visible');
    const geometry = await page.$$eval('#folders .chip', nodes => nodes.map(el=>{
      const r=el.getBoundingClientRect(); return {x:r.x,y:r.y,width:r.width,height:r.height,label:el.querySelector('.folder-label').getBoundingClientRect().width,badge:el.querySelector('.folder-badge').getBoundingClientRect().width};
    }));
    assert.ok(geometry.every(x=>Math.abs(x.y-geometry[0].y)<1 && x.height>=44 && x.label>0 && x.badge>0),JSON.stringify(geometry));
    assert.ok(lang==='ar'?geometry[1].x<geometry[0].x:geometry[1].x>geometry[0].x,'horizontal logical order');
    await page.keyboard.press(lang==='ar'?'ArrowLeft':'ArrowRight');
    assert.equal(await focus(),'telegram:23','logical forward arrow');
    await page.keyboard.press('End');
    assert.equal(await focus(),'archive');
    assert.ok(await visible('archive'),'End reveals final chip');
    assert.equal((await snapshot()).find(x=>x.pressed==='true').id,'telegram:22','focus alone never applies folder');
    await page.keyboard.press('Home');
    assert.equal(await focus(),'telegram:21');
    assert.ok(await visible('telegram:21'),'Home reveals first chip');
    await page.click('#btn-sidebar-collapse');
    await settle();
    assert.equal(await position(),'folder-top-slot');
    assert.deepEqual(await snapshot(),before);
    assert.deepEqual(await page.evaluate(()=>window.folderRequests),requests,'layout and focus issued no chat/read/mutation calls');
    await page.setViewport({width: width===380?1120:380,height:720,deviceScaleFactor:1.25});
    await settle();
    assert.equal(await position(),'folder-top-slot','responsive placement is retained');
    assert.deepEqual(await snapshot(),before);
    assert.equal(await page.evaluate(()=>localStorage.getItem('uno-folder-position')),'top');
    await page.reload({waitUntil:'networkidle2'});
    await page.waitForSelector(chip('telegram:22'),{visible:true});
    assert.equal(await position(),'folder-top-slot','reload retains explicit top');
    // A separate profile should still default to side; its setting must not
    // borrow or overwrite the primary profile's choice.
    await page.click('#btn-me');
    await Promise.all([page.waitForNavigation({waitUntil:'networkidle2'}),page.click('[data-profile="'+extra+'"]')]);
    await page.waitForSelector(chip('telegram:22'),{visible:true});
    assert.equal(await position(),'sidebar','second profile did not inherit top');
    await page.click('#btn-settings');
    await page.waitForSelector('#settings[open]');
    await page.select('#folder-position','top');
    assert.equal(await position(),'folder-top-slot');
    await page.select('#folder-position','side');
    assert.equal(await position(),'sidebar');
    assert.deepEqual(await page.evaluate(extra=>[localStorage.getItem('uno-folder-position'),localStorage.getItem('uno-profile:'+extra+':uno-folder-position')],extra),['top','side']);
    await page.keyboard.press('Escape');
    await page.click('#btn-me');
    await Promise.all([page.waitForNavigation({waitUntil:'networkidle2'}),page.click('[data-profile="primary"]')]);
    await page.waitForSelector(chip('telegram:22'),{visible:true});
    assert.equal(await position(),'folder-top-slot','return to primary restored its own setting');
    // Reset is scoped to the currently selected profile and restores side.
    await page.click('#btn-settings');
    await page.click('#settings-tab-appearance');
    await page.waitForSelector('#reset-settings:not(:disabled)',{visible:true});
    await page.focus('#reset-settings');
    assert.equal(await focus(),'reset-settings','reset control receives keyboard focus');
    page.once('dialog', dialog=>dialog.accept());
    await Promise.all([page.waitForNavigation({waitUntil:'networkidle2'}),page.keyboard.press('Enter')]);
    await page.waitForSelector(chip('telegram:22'),{visible:true});
    assert.equal(await position(),'sidebar','reset restores side');
    assert.deepEqual(await page.evaluate(extra=>[localStorage.getItem('uno-folder-position'),localStorage.getItem('uno-profile:'+extra+':uno-folder-position')],extra),[null,'side'],'reset only removes current profile preference');
    assert.deepEqual(errors,[]);
    console.log('folder position PASS',lang,width,'DPR1.25 simulated');
  } finally { await context.close(); }
}

(async()=>{
  const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-gpu']});
  try { for (const lang of ['en','ar']) for (const width of [1120,380]) await run(browser,lang,width); }
  finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
