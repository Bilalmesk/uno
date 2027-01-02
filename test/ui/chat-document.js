const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless:true, args:['--no-sandbox'],
  });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(30000);
    await page.setViewport({width:1366,height:768});
    const actions = [];
    const errors = [];
    page.on('pageerror', err => errors.push(String(err)));
    await page.emulateTimezone('Africa/Casablanca');
    await page.setRequestInterception(true);
    page.on('request', req => {
      const path = new URL(req.url()).pathname;
      if (!['/api/document','/api/downloads/action'].includes(path)) return req.continue();
      const {action} = JSON.parse(req.postData());
      actions.push(action);
      const state = {pause:'paused',download:'queued',open:'done'}[action];
      return req.respond({contentType:'application/json',body:JSON.stringify({download:{state,id:92,size:100}})});
    });
    await page.goto(process.argv[2], {waitUntil:'networkidle2'});
    await page.waitForSelector('.msg[data-id="405"]');
    const clocks = await page.evaluate(() => {
      const ts = Date.parse('2025-06-01T19:09:48Z') / 1000;
      const before = new Date(ts*1000).getHours();
      localClockRules = [[0,0]];
      for (const k of Object.keys(messageDates)) delete messageDates[k];
      const wall = timeOf(ts);
      const midnight = calendarDay(messageDate(ts + 5*3600)) - calendarDay(messageDate(ts));
      return {before,wall,midnight};
    });
    assert.equal(clocks.before,20);
    assert.match(clocks.wall,/07:09 PM|19:09/);
    assert.equal(clocks.midnight,1);
    await page.evaluate(() => {
      const m = state.messages.find(m => m.msg_id === 405);
      Object.assign(m,{media_kind:'file',media_json:JSON.stringify({doc_id:22,name:'example.apk',size:100})});
      renderMessages(0);
    });
    const file = '.msg[data-id="405"] button[data-document]';
    const click = async title => {
      await page.click(file);
      await page.waitForFunction((sel,t) => document.querySelector(sel)?.title.startsWith(t),{},file,title);
    };
    await click('Cancel');
    await page.evaluate(() => documentProgress({id:92,state:'running',done:37}));
    assert.equal(await page.$eval(file+' .transfer', el => el.textContent),'37%');
    await click('Download');
    await click('Cancel');
    await page.evaluate(() => documentProgress({id:92,state:'failed'}));
    assert.equal(await page.$eval(file+' .transfer', el => el.textContent),'Retry');
    await click('Cancel');
    await page.evaluate(() => documentProgress({id:92,state:'done'}));
    await click('Open');
    await page.waitForFunction(() => ![...documents.values()].some(j => j.waiting));
    assert.deepEqual(actions,['download','pause','download','download','open']);
    await page.click(file+' .file-name',{button:'right'});
    await page.waitForSelector('#message-menu [data-message-menu-action="folder"]',{visible:true});
    assert.equal(await page.$$eval('#message-menu [data-quick]', els => els.length),7);
    for (const a of ['save_file','filename','folder','copy_text']) assert.ok(await page.$('#message-menu [data-message-menu-action="'+a+'"] svg'));
    await page.keyboard.press('Escape');
    assert.ok(await page.$eval('#message-menu',el => el.hidden));
    for (const dir of ['rtl','ltr']) {
      const overlap = await page.evaluate(dir => {
        document.documentElement.dir = dir;
        const m = state.messages.find(m => m.msg_id === 405);
        m.text = '';
        renderMessages(0);
        const row = document.querySelector('.msg[data-id="405"]');
        const time = row.querySelector('.meta').getBoundingClientRect();
        const icon = row.querySelector('.file-ico').getBoundingClientRect();
        return Math.min(time.right,icon.right) > Math.max(time.left,icon.left);
      },dir);
      assert.equal(overlap,false,'document clock must clear the file icon in '+dir);
    }
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
})();
