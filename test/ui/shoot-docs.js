// Captures the three pictures the site shows, from the real interface served by
// the stub, so the demo conversations are the ones in test/ui/stub.py.
const puppeteer = require('puppeteer-core')
const OUT = process.argv[2] || '/tmp/shots-docs'
const BASE = process.argv[3] || 'http://127.0.0.1:8840'
const sleep = ms => new Promise(r => setTimeout(r, ms))

;(async () => {
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1'],
    defaultViewport: { width: 1440, height: 900 },
  })
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))

  // The site shows a conversation, not a test fixture: the stub's own messages
  // exist to exercise hostile links, so this replaces them with an ordinary
  // exchange between the same four people, and leaves everything else alone.
  const people = {
    'user:1': { key: 'user:1', kind: 'user', id: 1, access_hash: 0, title: 'Karim El Yaagoubi', username: 'karimel', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: 0 },
    'user:6': { key: 'user:6', kind: 'user', id: 6, access_hash: 0, title: 'Hamza Amrani', username: 'hamzaamrani', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: 0 },
    'user:4': { key: 'user:4', kind: 'user', id: 4, access_hash: 0, title: 'Youssef Bouziani', username: 'youssefb', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: 0 },
    'channel:2': { key: 'channel:2', kind: 'channel', id: 2, access_hash: 0, title: 'Bilal Meskine', username: 'bilalmesk', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: true, updated_at: 0 },
    'channel:5': { key: 'channel:5', kind: 'channel', id: 5, access_hash: 0, title: 'Hamza Amrani', username: 'hamzaamrani', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: true, updated_at: 0 },
    'chat:3': { key: 'chat:3', kind: 'chat', id: 3, access_hash: 0, title: 'Bilal, Karim & Hamza', username: '', photo_id: 0, photo_dc: 0, bot: false, self: false, verified: false, updated_at: 0 },
  }
  const now = Math.floor(Date.now() / 1000)
  const lines = [
    [1, 'user:1', 'the new build is up, can you look at it tonight?', false],
    [2, 'user:1', '', true],
    [3, 'user:1', '', true],
    [4, 'user:1', 'good. what about sending a photo?', false],
    [5, 'user:1', '', true],
    [6, 'user:1', 'nice. and scrolling back through the history?', false],
    [7, 'user:1', '', true],
    [8, 'user:1', 'perfect. ship it when you are happy with it', false],
  ]
  const outgoing = [
    'downloading it now',
    'the chat list is quick, no stutter scrolling back',
    'thumbnails first, the full size one when you open it',
    '50 at a time as I scroll, cached after that',
    'shipping it tonight',
  ]
  let sent = 0
  const messages = lines.map(([id, peer, text, out], index) => ({
    peer_key: peer, msg_id: 400 + id, sender_key: out ? 'user:1' : peer,
    ts: now - (lines.length - index) * 90, text: out ? outgoing[sent++] : text,
    media_kind: '', media_json: '', out, reply_to: 0, edit_ts: 0,
  }))
  await page.setRequestInterception(true)
  page.on('request', request => {
    if (request.url().includes('/api/messages')) {
      request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ messages, peers: people, read_outbox: 404, read_inbox: 404 }),
      })
      return
    }
    request.continue()
  })

  // The chat list with nothing open, at twice the density like the site's own
  // picture of it.
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 })
  await page.goto(BASE + '/', { waitUntil: 'networkidle2' })
  await page.waitForSelector('.peer, .chat-row, [data-peer]', { timeout: 10000 }).catch(() => {})
  await sleep(700)
  await page.screenshot({ path: OUT + '/chats.png' })
  const list = await page.$$eval('.peer, .chat-row, [data-peer]', els => els.map(e => e.textContent.trim().slice(0, 40)))
  console.log('rows:', JSON.stringify(list))

  // One conversation open: the row is clicked, the way a person opens it.
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 })
  await page.goto(BASE + '/#peer=user:1', { waitUntil: 'networkidle2' })
  await sleep(1200)
  if (!(await page.$('.msg'))) {
    const row = await page.$$eval('.peer, .chat-row, [data-peer]', els => {
      const hit = els.find(e => /Karim/.test(e.textContent))
      return hit ? (hit.getAttribute('data-peer') || hit.className) : null
    })
    if (row && !row.includes(' ')) {
      await page.click('[data-peer="' + row + '"]')
    } else {
      const rows = await page.$$('.peer, .chat-row, [data-peer]')
      if (rows.length) await rows[0].click()
    }
  }
  await page.waitForSelector('.msg', { timeout: 10000 })
  await sleep(800)
  await page.screenshot({ path: OUT + '/chat.png' })

  // The forward picker.
  const id = await page.$$eval('.msg', els => {
    for (const el of els) if (el.dataset.id) return el.dataset.id
    return null
  })
  if (id) {
    await page.hover('.msg[data-id="' + id + '"]')
    await page.click('.msg[data-id="' + id + '"] [data-act="forward"]')
    await page.waitForSelector('#palette-results .hit', { timeout: 6000 }).catch(() => {})
    await sleep(1500)
    await page.screenshot({ path: OUT + '/forward.png' })
    const hits = await page.$$eval('#palette-results .hit', els => els.map(e => e.textContent.trim().slice(0, 40)))
    console.log('forward rows:', JSON.stringify(hits))
  } else {
    console.log('no message id found for the forward picture')
  }
  if (errors.length) console.log('page errors:', errors.join(' | '))
  await browser.close()
})()
