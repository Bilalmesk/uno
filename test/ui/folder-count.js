// Folder unread counts are drawn and named by default. The local visibility
// setting hides their number and compact dot without changing unread state or
// replacing folder controls. Fixed columns and exact counts remain stable.
//   node test/ui/folder-count.js <url>
//
// Takes the stub's folder fixture URL, the way run-all.sh calls it.
const puppeteer = require('puppeteer-core');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const base = process.argv[2];
  if (!base) {
    console.error('usage: node test/ui/folder-count.js http://127.0.0.1:PORT/');
    process.exit(2);
  }
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok, detail: detail || '' });
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--window-size=1200,900'],
    defaultViewport: { width: 1200, height: 900 },
  });
  try {
    for (const lang of ['en', 'ar']) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      if (lang === 'ar') await page.evaluateOnNewDocument(() => localStorage.setItem('uno-lang', 'ar'));
      await page.goto(base, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#folders .chip .folder-badge', { timeout: 20000 });
      await sleep(300);

      const drawn = await page.evaluate(() => {
        return Array.from(document.querySelectorAll('#folders .chip .folder-badge')).map((badge) => {
          const cs = getComputedStyle(badge);
          const r = badge.getBoundingClientRect();
          const hit = r.width && r.height ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
          return {
            visibility: cs.visibility,
            opacity: cs.opacity,
            clip: cs.clipPath || cs.clip,
            box: `${Math.round(r.width)}x${Math.round(r.height)}`,
            text: badge.textContent.trim(),
            hidden: badge.hidden,
            width: Math.round(r.width),
            hit: hit ? hit.className : '',
            isBadge: hit === badge,
          };
        });
      });
      const withCount = drawn.filter((b) => !b.hidden && b.text);
      check(`the fixture draws a folder count (${lang})`, withCount.length > 0,
        JSON.stringify(drawn.map((b) => ({ text: b.text, hidden: b.hidden }))));
      // A real box in the row's count column, not the clipped 1px node the strip
      // kept for screen readers.
      const painted = (b) => {
        const [w, h] = String(b.box).split('x').map(Number);
        return b.visibility !== 'hidden' && b.opacity !== '0' &&
          !/inset\(50%\)/.test(b.clip || '') && w > 1 && h > 1;
      };
      check(`every drawn count is painted in its row (${lang})`, withCount.every(painted),
        JSON.stringify(drawn.map((b) => ({ visibility: b.visibility, clip: b.clip, box: b.box }))));
      check(`a pointer at the count's centre lands on the badge, inside the row (${lang})`,
        drawn.every((b) => b.hidden || !b.text || b.isBadge), JSON.stringify(drawn.map((b) => b.hit)));

      const named = await page.evaluate(() => {
        return Array.from(document.querySelectorAll('#folders .chip')).map((chip) => {
          const badge = chip.querySelector('.folder-badge');
          return {
            label: chip.getAttribute('aria-label') || '',
            count: badge && !badge.hidden ? badge.textContent.trim() : '',
            title: chip.title || '',
          };
        }).filter((c) => c.count);
      });
      check(`the count still reaches the chip's name (${lang})`,
        named.length > 0 && named.every((c) => c.label.includes(c.count)),
        JSON.stringify(named));

      // A three-digit count must not widen the tab, or every tab shifts when a
      // number grows.
      const widths = await page.evaluate(() => {
        const chip = Array.from(document.querySelectorAll('#folders .chip'))
          .find((c) => { const b = c.querySelector('.folder-badge'); return b && !b.hidden; });
        if (!chip) return null;
        const badge = chip.querySelector('.folder-badge');
        const measure = () => Math.round(chip.getBoundingClientRect().width);
        const before = measure();
        const original = badge.textContent;
        badge.textContent = '105';
        const after = measure();
        badge.textContent = original;
        return { before, after };
      });
      check(`a longer count does not move the tab (${lang})`,
        widths && Math.abs(widths.after - widths.before) <= 1, JSON.stringify(widths));
      const snapshot = () => page.evaluate(() => {
        const bar=document.querySelector('#folders');
        const chips=[...bar.querySelectorAll('.chip')];
        return {
          order:chips.map(c=>c.dataset.folder),
          active:state.folder,
          scroll:bar.scrollTop,
          sameNodes:!window.__folderNodes || chips.every((c,i)=>c===window.__folderNodes[i]),
          sizes:chips.map(c=>[Math.round(c.getBoundingClientRect().width),
            Math.round(c.querySelector('.folder-label').getBoundingClientRect().width)]),
          counts:chips.map(c=>{
            const b=c.querySelector('.folder-badge');
            return {title:c.title,text:b.textContent,visibility:getComputedStyle(b).visibility,
              label:c.getAttribute('aria-label'),tip:c.querySelector('.folder-tip').textContent,
              dot:c.dataset.unread,after:getComputedStyle(c,'::after').content};
          }),
          unread:state.dialogs.map(d=>[d.peer.key,d.dialog.unread,d.dialog.unread_mark,d.dialog.read_inbox]),
          rows:[...document.querySelectorAll('#chatlist .row')].map(r=>[r.dataset.peer,r.querySelector('.badge')?.textContent||'']),
          focus:document.activeElement?.id||'',
        };
      });
      const toggle = '#folder-unread-counts';
      const openSettings = async () => {
        await page.click('#btn-settings');
        await page.waitForSelector('#settings[open]');
        await page.click('#settings-tab-appearance');
      };
      const closeSettings = () => page.click('#settings-close');
      const before = await snapshot();
      await page.evaluate(()=>window.__folderNodes=[...document.querySelectorAll('#folders .chip')]);
      await openSettings();
      const control=await page.$(toggle);
      check(`folder visibility preference is available and defaults on (${lang})`,!!control &&
        await page.$eval(toggle,e=>e.checked && e.labels.length===1));
      if (!control) throw Error('folder visibility preference absent');
      await sleep(200);
      await page.evaluate(()=>{
        window.__countFetch=window.fetch; window.__countRequests=[];
        window.fetch=(...args)=>{window.__countRequests.push(String(args[0])); return window.__countFetch(...args);};
      });
      await page.click(toggle);
      const hidden=await snapshot();
      const requests=await page.evaluate(()=>{
        window.fetch=window.__countFetch; return window.__countRequests;
      });
      const allHidden=x=>x.counts.every(c=>c.text==='' && c.visibility==='hidden' &&
        c.label===c.title && c.tip===c.title && c.dot==='0' && c.after==='none');
      check(`off hides badge text, accessible count and compact dot (${lang})`,allHidden(hidden),JSON.stringify(hidden.counts));
      check(`off preserves exact folder nodes, order, active, label width and scroll (${lang})`,hidden.sameNodes &&
        JSON.stringify(hidden.order)===JSON.stringify(before.order) && hidden.active===before.active &&
        JSON.stringify(hidden.sizes)===JSON.stringify(before.sizes) && hidden.scroll===before.scroll);
      check(`off preserves unread rows and counters, keeps focus, no requests (${lang})`,
        JSON.stringify(hidden.unread)===JSON.stringify(before.unread) &&
        JSON.stringify(hidden.rows)===JSON.stringify(before.rows) && hidden.focus==='folder-unread-counts' &&
        requests.length===0,JSON.stringify(requests));
      await closeSettings();

      // A real accepted dialog_meta event updates the unread row while off.
      // Choose a previously read unarchived chat and use the ordinary All tab.
      const changed = await page.evaluate(()=>{
        const row=state.dialogs.find(d=>d.dialog.folder!==1 && !dialogUnread(d.dialog));
        if(!row) return null;
        const chip=document.querySelector('#folders [data-folder="all"]');
        chip.focus();
        const active=state.folder;
        handleEvent('dialog_meta',{peer_key:row.peer.key,unread:7});
        const unread=state.dialogs.filter(d=>d.dialog.folder!==1 && dialogUnread(d.dialog)).length;
        return {peer:row.peer.key,expected:new Intl.NumberFormat(document.documentElement.lang||'en').format(unread),
          active,focus:document.activeElement===chip,actual:row.dialog.unread};
      });
      const afterEvent = await snapshot();
      check(`accepted unread update while off changes row, not decoration or folder focus (${lang})`,
        changed && changed.actual===7 && changed.focus && afterEvent.active===changed.active &&
        afterEvent.rows.some(([key,badge])=>key===changed.peer && badge==='7') &&
        allHidden(afterEvent) && afterEvent.sameNodes,JSON.stringify(changed));

      await page.click('#btn-sidebar-collapse');
      await page.hover('#folders [data-folder="all"]');
      await page.waitForFunction(()=>document.querySelector('#compact-folder-tip') &&
        !document.querySelector('#compact-folder-tip').hidden);
      const compact = await snapshot();
      check(`compact tooltip and dot contain no count (${lang})`,allHidden(compact) &&
        await page.evaluate(()=>document.querySelector('#compact-folder-tip').textContent===
          document.querySelector('#folders [data-folder="all"]').title));
      await page.setViewport({width:390,height:780});
      await page.waitForFunction(()=>document.querySelector('#sidebar').dataset.width==='compact');
      check(`narrow compact view preserves hidden count and exact folders (${lang})`,allHidden(await snapshot()));
      await page.setViewport({width:1200,height:900});
      await openSettings();
      await page.click(toggle);
      const restored=await snapshot();
      const all=restored.counts[restored.order.indexOf('all')];
      check(`turning back on reads current accepted count, same nodes (${lang})`,changed &&
        restored.sameNodes && all.text===changed.expected && all.label.includes(changed.expected) &&
        all.tip.includes(changed.expected) && all.dot==='1',JSON.stringify(all));
      await closeSettings();
      await page.hover('#folders [data-folder="all"]');
      await page.waitForFunction(()=>document.querySelector('#compact-folder-tip') &&
        !document.querySelector('#compact-folder-tip').hidden);
      check(`compact current count restored in portal and dot (${lang})`,changed &&
        await page.evaluate(expected=>document.querySelector('#compact-folder-tip').textContent.includes(expected) &&
          getComputedStyle(document.querySelector('#folders [data-folder="all"]'),'::after').content!=='none',changed.expected));
      await openSettings();
      await page.click(toggle);
      await closeSettings();
      await page.reload({waitUntil:'domcontentloaded'});
      await page.waitForSelector('#folders .chip .folder-badge');
      check(`off persists through reload (${lang})`,allHidden(await snapshot()) &&
        await page.evaluate(()=>localStorage.getItem(profileKey('uno-folder-unread-counts'))==='0'));
      await page.evaluate(()=>localStorage.setItem('uno-profile:other:uno-folder-unread-counts','0'));
      // Existing appearance-reset action restores defaults for this profile,
      // without modifying the other profile's local preference.
      await openSettings();
      await page.click('#settings-tab-appearance');
      await page.waitForSelector('#settings-panel-appearance #reset-settings',{visible:true});
      page.once('dialog',d=>d.accept());
      await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.click('#reset-settings')]);
      await page.waitForSelector('#folders .chip .folder-badge');
      check(`appearance reset restores default on only in current profile (${lang})`,
        await page.evaluate(()=>localStorage.getItem(profileKey('uno-folder-unread-counts'))===null &&
          localStorage.getItem('uno-profile:other:uno-folder-unread-counts')==='0' &&
          !document.documentElement.hasAttribute('data-hide-folder-counts') &&
          document.querySelector('#folder-unread-counts').checked) &&
        (await snapshot()).counts.some(c=>c.text && c.label.includes(c.text)));
      check(`no page errors (${lang})`, errors.length === 0, errors.join(' | '));
      await context.close();
    }
  } finally {
    await browser.close();
  }
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ` [${r.detail}]` : ''}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
})();
