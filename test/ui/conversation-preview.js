// Run with the app-placeholder fixture. UNO_SHOTS can point to an existing
// directory for loading, blurred and decoded screenshots.
const puppeteer = require('puppeteer-core');
const assert = require('node:assert/strict');
const path = require('node:path');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true, args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: {width: 1152, height: 850},
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    const shoot = async name => {
      if (process.env.UNO_SHOTS) await page.screenshot({path:path.join(process.env.UNO_SHOTS, name + '.png')});
    };
    await page.goto(process.argv[2], {waitUntil:'networkidle2'});
    await page.waitForSelector('#chatlist .row');
    await page.evaluate(() => {
      const original = window.fetch;
      const history = new Promise(r => { window.releaseHistory = r; });
      const media = new Promise(r => { window.releaseMedia = r; });
      window.fetch = async (input, init) => {
        const u = new URL(input, location.href);
        if (u.pathname === '/api/messages') {
          await history;
          const data = await (await original(input,init)).json();
          data.messages = data.messages.filter(m => m.msg_id >= 511);
          data.messages[0].text = 'صورة من الرحلة • Friday 10:30';
          data.messages[1].text = 'No embedded preview';
          return Response.json(data);
        }
        if (u.pathname === '/api/media-b64') await media;
        return original(input,init);
      };
      window.visit = openPeer('user:1',0,null,{latest:true});
    });
    await page.waitForSelector('#messages .hit-empty');
    await shoot('loading');
    await page.evaluate(async () => { releaseHistory(); await visit; });
    await page.waitForFunction(() => document.querySelector('.shot .inline-preview-blur')?.naturalWidth > 0);
    const boxes = () => page.$$eval('#messages .msg, #messages .shot', nodes => nodes.map(n => {
      const {x,y,width,height} = n.getBoundingClientRect();
      return [x,y,width,height];
    }));
    const before = await boxes();
    assert.equal(before.length,4);
    assert.equal(await page.$eval('.shot.has-blur .inline-preview-fallback',
      el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
    await shoot('blurred');
    await page.evaluate(() => releaseMedia());
    await page.waitForFunction(() => document.querySelectorAll('.shot[data-state="ready"]').length === 2 &&
      getComputedStyle(document.querySelector('.inline-preview-blur')).visibility === 'hidden');
    const after = await boxes();
    await shoot('loaded');
    assert.deepEqual(after,before);
    const geometry = await page.evaluate(() => {
      const info = {w:512,h:512,outline:'M40,40L472,40L256,472z'};
      const sticker = {peer_key:state.active,msg_id:610,media_kind:'sticker',media_json:JSON.stringify(info)};
      const mini = document.querySelector('.inline-preview-blur').src.split(',')[1];
      const svg = previewLayer(info,true);
      const invalid = previewLayer({outline:'M0"><script>bad</script>'},true);
      const kinds = ['video','round','gif','page','sticker'];
      const layers = kinds.map(kind => {
        const row = {...sticker,media_kind:kind,media_json:JSON.stringify({...info,minithumb:mini,photo_id:42,name:'Example'})};
        const el = document.createElement('div');
        el.innerHTML = bubbleContent(row).html;
        return Boolean(el.querySelector(kind === 'sticker' ? '.inline-outline' : '.inline-preview-blur'));
      });
      return {layers, invalid, vector:svg.includes('M40,40L472,40L256,472z')};
    });
    assert.deepEqual(geometry,{layers:[true,true,true,true,true],invalid:'',vector:true});
    assert.deepEqual(errors,[]);
    console.log('PASS two decoded photos, zero drift, preview layers and safe sticker outline',after);
  } finally { await browser.close(); }
})();
