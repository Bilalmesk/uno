const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');
const { fixFixtureDates, atMidnight } = require('./unread-boundary');

// Opening an unread chat lands the reader on the first unread message; the
// chat stays unread until the unseen messages are actually scrolled into
// view, and the badge counts down instead of dropping in one step.
(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: 'new',
    defaultViewport: { width: 1100, height: 760 },
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.goto(process.argv[2] || 'http://127.0.0.1:8945/#peer=user:1', { waitUntil: 'networkidle2' });

    // The chat list shows the unread chat with its full badge.
    await page.waitForSelector('#chatlist .row[data-peer="user:2"]', { visible: true });
    const badge = await page.$eval('#chatlist .row[data-peer="user:2"] .badge', (el) => el.textContent);
    assert.equal(badge, '6', 'the unread chat carries its badge');

    // Opening it lands on the first unread message, not the bottom.
    await page.click('#chatlist .row[data-peer="user:2"]');
    await page.waitForSelector('#messages .msg', { visible: true });
    await new Promise((r) => setTimeout(r, 700));
    const landed = await page.evaluate(() => {
      const box = document.querySelector('#messages');
      const boxRect = box.getBoundingClientRect();
      // The jump puts the first unseen message at the top of the viewport;
      // older context stays reachable above it.
      let atTop = null;
      let topGap = Infinity;
      for (const row of box.querySelectorAll('.msg[data-id]')) {
        const gap = Math.abs(row.getBoundingClientRect().top - boxRect.top);
        if (gap < topGap) { topGap = gap; atTop = Number(row.dataset.id); }
      }
      const divider = box.querySelector('.divider.unread');
      const dividerFirst = divider && divider.nextElementSibling;
      return {
        atTop,
        dividerBeforeUnread: divider ? Number(dividerFirst?.dataset.id) : null,
        lastOnScreen: [...box.querySelectorAll('.msg[data-id]')].some((row) =>
          Number(row.dataset.id) === 640 &&
          row.getBoundingClientRect().top < boxRect.bottom),
        contextLabel: document.querySelector('#search-context-label')?.textContent,
        contextVisible: !document.querySelector('#search-context')?.hidden,
        latestLabel: document.querySelector('#search-latest')?.textContent,
      };
    });
    assert.equal(landed.atTop, 601, `the reader lands on the first unread message, got ${landed.atTop}`);
    assert.equal(landed.dividerBeforeUnread, 601, 'the unread divider leads the first unseen message');
    assert.equal(landed.lastOnScreen, false, 'the bottom of the chat is not on screen');
    assert.equal(landed.contextLabel, 'First unread message');
    assert.equal(landed.contextVisible, true, 'the context bar says where the reader is');
    assert.equal(landed.latestLabel, 'Back to latest');

    // The chat is still unread: no whole-chat read has been posted, and the
    // badge still stands.
    let stats = await page.evaluate(async () => (await fetch('/api/_stats')).json());
    assert.equal(stats.full_reads.length, 0, 'opening an unread chat does not mark it read');
    const badgeAfterOpen = await page.$eval('#chatlist .row[data-peer="user:2"] .badge', (el) => el.textContent);
    assert.equal(badgeAfterOpen, '6', 'the badge stands while nothing new is in view');

    // Scrolling the unseen messages into view moves the partial boundary.
    await page.evaluate(() => {
      const box = document.querySelector('#messages');
      const target = box.querySelector('.msg[data-id="620"]');
      target.scrollIntoView({ block: 'center' });
      box.dispatchEvent(new Event('scroll'));
    });
    await page.waitForFunction(async () => {
      const stats = await (await fetch('/api/_stats')).json();
      return stats.partial_reads.some((r) => r.max_id >= 619);
    }, { timeout: 6000, polling: 250 });
    stats = await page.evaluate(async () => (await fetch('/api/_stats')).json());
    assert.equal(stats.full_reads.length, 0, 'a partial walk still does not clear the chat');
    const badgeMidway = await page.$eval('#chatlist .row[data-peer="user:2"] .badge', (el) => el.textContent);
    assert.equal(badgeMidway, '6', 'the badge waits for the core event, not the request');

    // The stub answers a partial read with the recounted badge, and the page
    // applies it through dialog_meta. Force one through and watch the count.
    await page.evaluate(() => handleEvent('dialog_meta', {
      peer_key: 'user:2', read_inbox: 620, unread: 20, unread_mark: true, partial_read: true,
    }));
    await new Promise((r) => setTimeout(r, 300));
    const badgeCountedDown = await page.$eval('#chatlist .row[data-peer="user:2"] .badge', (el) => el.textContent);
    assert.equal(badgeCountedDown, '20', 'the badge counts down as the core recounts');

    // Reaching the bottom is a whole-chat read and closes the context bar.
    // Puppeteer's evaluate is a separate task from the page's scroll work; a
    // short settle before asserting keeps the post from racing the poll.
    await new Promise((r) => setTimeout(r, 500));
    await page.evaluate(() => {
      const box = document.querySelector('#messages');
      box.scrollTop = box.scrollHeight;
      box.dispatchEvent(new Event('scroll'));
    });
    await page.waitForFunction(async () => {
      const stats = await (await fetch('/api/_stats')).json();
      return stats.full_reads.length === 1;
    }, { timeout: 8000, polling: 300 });
    stats = await page.evaluate(async () => (await fetch('/api/_stats')).json());
    assert.equal(stats.full_reads.length, 1, 'reaching the bottom marks the chat read');
    await page.waitForFunction(() => document.querySelector('#search-context')?.hidden === true,
      { timeout: 4000, polling: 200 });
    const contextGone = await page.$eval('#search-context', (el) => el.hidden);
    assert.equal(contextGone, true, 'the unread context bar closes at the bottom');

    // Back to latest is offered while inside the jump, and leaves cleanly.
    assert.equal(errors.length, 0, 'no page errors: ' + errors.join(' | '));
    console.log('PASS unread-jump: land on 601, badge stands, partial reads drain it, bottom clears the chat');

    // The fixture pins its clock, so the unread divider always sits directly
    // above the first unseen message. A person sees the other case every
    // midnight: the day boundary falls between the last read message and the
    // first unread one, and the render is unread divider, then day divider,
    // then the message. Assert that order rather than leaving it to the hour.
    const midnight = await browser.newPage();
    await midnight.evaluateOnNewDocument(fixFixtureDates, atMidnight, 601);
    await midnight.goto(process.argv[2] || 'http://127.0.0.1:8945/#peer=user:1', { waitUntil: 'networkidle2' });
    await midnight.waitForSelector('#chatlist .row[data-peer="user:2"]', { visible: true });
    await midnight.click('#chatlist .row[data-peer="user:2"]');
    await midnight.waitForSelector('#messages .msg', { visible: true });
    await new Promise((r) => setTimeout(r, 700));
    const across = await midnight.evaluate(() => {
      const box = document.querySelector('#messages');
      const unread = box.querySelector('.divider.unread');
      const next = unread && unread.nextElementSibling;
      const after = next && next.nextElementSibling;
      return {
        unread: Boolean(unread),
        label: unread ? unread.textContent.trim() : '',
        dayAfter: Boolean(next && next.matches('.divider:not(.unread)')),
        idAfterDay: after && after.matches('.msg[data-id]') ? Number(after.dataset.id) : null,
        idDirect: next && next.matches('.msg[data-id]') ? Number(next.dataset.id) : null,
      };
    });
    assert.ok(across.unread, 'a day boundary still draws the unread divider');
    assert.ok(across.label.length > 0, 'the unread divider keeps its label across a day boundary');
    assert.equal(across.dayAfter, true, 'the day divider follows the unread divider, not the other way round');
    assert.equal(across.idAfterDay, 601, 'the unread divider leads the first unseen message across a day boundary');
    await midnight.close();
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
