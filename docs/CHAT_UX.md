# The conversation screen

How the clients Uno is measured against load history, lay out rows and fetch
media, set against what Uno does in the same place. The conversation is the part
of the app people spend their time in, so this is the screen where a wrong choice
is felt at once.

Written 1 January 2027 against Uno `6114c96` on `main`. The reference revisions
are the pinned ones in [CLIENT-AUDIT.md](CLIENT-AUDIT.md): Telegram Desktop
`2955f0e9e3`, AyuGram `faba7eebce`, Web K `1ae8c3d000`, Web A `5ccf8da819`,
Unigram `89e59151c2`.

**What was read for this note.** Telegram Desktop `history_widget.cpp` and
`history/view/history_view_list_widget.cpp`; AyuGram `history_widget.cpp` and
`ayu/ui/settings/settings_chats.cpp`; Web K `lib/appManagers/appMessagesManager.ts`;
Uno `web/static/app.js` and `internal/server/server.go`. Web A and Unigram are
cited from the existing audit, not re-read in this pass, and no row here rests on
them alone. The other six clients are Telegram Desktop forks: their history code
is the code quoted here, and the fork-specific differences are not chat-view
behaviour.

Numbers in section 4 come from the fixture in `test/ui/stub.py` in a headless
Chromium, and section 5 says how to rebuild them.

## 1. Loading history

| What it decides | The reference behaviour | Uno | Where Uno stands |
| --- | --- | --- | --- |
| What is on screen while the first page is in flight | Desktop draws the chat it already holds and asks for the rest; the list is populated from `History` items before any request completes (`history_view_list_widget.cpp:2464-2481`). | The page asks for its cached rows first and paints them as they arrive: `api('/api/messages?...&cached=1')` in `app.js:15882`, applied by `applyHistory` before the live answer. The core reads its own SQLite first (`internal/server/server.go:907`) and only then goes to Telegram (`:924`). | Met. Measured in section 4: with the live page held for 1.5s the rows were on screen in 474ms and did not move when it landed. |
| What is on screen when nothing is cached | Desktop shows the empty chat with a progress indicator until the first page arrives. | A loading shape after 150ms (`app.js:15855`), then the rows. | Met, and the same as the reference. A first open of a chat this device has never seen has nothing honest to paint. |
| Page size and cursor | Desktop asks in slices and keeps a cursor per chat (`HistoryWidget::loadMessages`, `history_widget.cpp:5401`). Web K pages by `offsetId`/`offsetDate` (`appMessagesManager.ts:6215-6250`). | 50 messages by `before`, `historyPageURL` in `app.js:14541`. Newer pages by `after` (`app.js:16333`). | Met. |
| **When the next page is asked for** | **Desktop and AyuGram load while the reader is still three screens from the edge**: `constexpr auto kPreloadHeightsCount = 3; // when 3 screens to scroll left make a preload request` (`history_widget.cpp:243`, used by `preloadHistoryByScroll` at `:5713-5729`; AyuGram the same at `:252` and `:5884-5899`). | **The next page was asked for 160px from the top** (`HISTORY_EDGE` at `app.js:15033`, used by the scroll handler at `:27233` before this change). | **Gap, fixed in the change beside this note.** On a link with a 1.2s round trip the reader waited 1219ms at the top for every page; three screens of history is what removes that wait. |
| How many rows are in the document | Desktop keeps a bounded set of rendered items and paints only what is near the viewport. | A window of 250 rows, rebuilt on each paint (`MESSAGE_DOM_CAP`, `app.js:14018`; `renderMessages`, `:14684`). | **Met for the painted document only.** Section 4 measures a 100,000-message chat at the same paint cost as a 10,000-message one because the document holds 250 rows. That is a bound on the DOM, **not on the history in memory**: `state.messages` accumulates every page the reader walks through and `ctxBefore` replays the rows before them, so a long walk holds more than one page. Nothing here measures that retention. |
| Where a chat opens | Desktop opens on the newest message unless there is an unread boundary, then on the boundary. | `openPeer` lands on the first unread (`app.js:15707-15742`), and "Back to latest" leaves the unread window instead of re-entering it. | Met. |
| The reader's place when rows are inserted above | Desktop keeps the visible item steady across a prepend. | `visibleMessageAnchors` / `restoreMessageAnchor` (`app.js:14553`, `:14565`) move the scroll by the delta of a visible row, on prepends, edits and deletions. | Met. Section 4 measures a 32px drift when the live page replaced the cached one, which is the boundary rounding of that correction. |
| Duplicates, order, and rows that vanish between pages | Desktop reconciles deletions and keeps the order it was given. | Older pages are filtered against the loaded ids and against deletions reported while the page was in flight (`noteOlderDeletion`, `app.js:16122`); `test/ui/older-history-deletion.js` and `test/ui/history-cursor.js` hold that. | Met, and covered by harnesses. |
| Rate limits and reconnects | Desktop shows the history it has and states why it cannot refresh. | The same, in words: "Telegram asked us to wait. Showing cached messages." and "Telegram is slow to answer…" (`app.js:859-860`), with the failure category logged by the core (`internal/server/server.go:943`). | Met. |

## 2. Layout and scrolling

| What it decides | The reference behaviour | Uno | Where Uno stands |
| --- | --- | --- | --- |
| Cost of a scroll | Desktop paints a bounded set of items per frame and reuses them. | The window is rebuilt as HTML on a paint (`renderMessages`, `app.js:14684`), not reused node by node. Measured: 17ms median frame and 23ms worst at 250 rows in a 20,000-message chat. | Measured, not proven inside a frame budget. A 17ms median with a 22ms maximum in the 100,000-message case is above a 16ms frame on the worst samples, so this is "close to a frame at this window size", not "fits in one". The rebuild is why a larger window would cost more, which is why the window is capped rather than grown. |
| The window's head and tail | Desktop extends in the direction the reader moves. | `loadOlder` prepends (`app.js:16138`), the scroll handler extends the bottom window one page at a time (`appendWindow` at `app.js:27240`), and `trimBottom` keeps the document bounded. | Met. |
| Row shape before the picture arrives | Desktop lays the photo out from the file's dimensions and blurs the stripped preview inside it. | The ratio comes from the message metadata before any bytes (`app.js:11862-11868`), and the stripped preview is painted under it when Telegram carried one (`:11886`). | Met. Measured layout shift on a cached open with a slow live page: 0.0009. |

## 3. Media

| What it decides | The reference behaviour | Uno | Where Uno stands |
| --- | --- | --- | --- |
| When a file is fetched | Desktop fetches what is on screen and what is about to be. | `IntersectionObserver` for inline previews and page media (`app.js:2298`, `:2340`), so a chat full of pictures does not pull every file. | Met. |
| Decoding off the paint | Desktop decodes before it draws. | The preview path decodes a detached probe image before it is revealed (`app.js:1932-1934`), with a timeout; avatars decode the same way (`:2413`). | Met. |
| Progress, cancel, retry | Desktop shows a progress ring, cancels on request, and offers a retry. | Upload and download progress with cancel (`test/ui/attachment-progress.js`), a retry on a failed preview (`data-retry-media` in the placeholder markup). | Met. |
| Which file goes first | Desktop orders downloads by visibility. | The observer fires in viewport order, which is visibility order for what is on screen; an opened photo taking the next free slot is a separate open change (#894). | Partial: the ordering is a consequence of the observer, not a queue that states a priority. |

## 4. The adverse cases, measured

Two cases the brief names and nobody had measured: a very large history, and a
network that is slow rather than absent.

Method: `python3 test/ui/stub.py <port> app-long` with `LONG_CHAT` set, headless
Chromium at 1280x800, the page opened at `#peer=user:1`. The slow link is the
live `/api/messages` request held for 1200ms (the `cached=1` read is not held,
because in the real core that read is local SQLite). Timing is from navigation
start to the first message row in the document, taken with a `MutationObserver`
installed before the page's own scripts run.

| Case | First row | Page at the edge | Frames while scrolling | DOM rows | Heap |
| --- | --- | --- | --- | --- | --- |
| 10,000 messages, fast link | 415ms | 26/16/18/18/18/17ms | p50 17ms, p95 17ms, max 18ms | 50 at open, 250 while paging | 3MB |
| 100,000 messages, fast link | 421ms | 35/31/25/25/23/27ms | p50 17ms, p95 19ms, max 22ms | 50 at open, 250 while paging | 3MB |
| 20,000 messages, 1.2s round trip, nothing cached | 1642ms, and the pane is empty until then | 1219/1221/1228ms | not measured | 50 at open | 3MB |
| 20,000 messages, 1.2s round trip, cached rows present | 474ms | not measured | not measured | 50 at open, 50 after the live page landed | 3MB |

What the numbers say:

* **History size is not a paint cost, and this is the whole of what was measured.**
  Ten times the messages changed nothing in the painted document, because the
  document holds a 250-row window. That is a claim about painting, not about
  memory: `state.messages` keeps every page the reader has walked through, and
  `ctxBefore` replays preceding rows on a repaint, so a 100,000-message chat read
  end to end holds far more than the 50 rows of one page. The table's heap column
  reads 3MB in every case because it was taken on an open and a short scroll, not
  after a walk; **the retained list is not bounded and this note does not show a
  bound for it.**
* **The network is the cost.** With a 1.2s round trip the reader waits 1.2s at
  the edge for each page, and at 50 a page a 100,000-message chat is **2,000
  pages**, not the 400 an earlier draft of this note said. That is the whole of
  the paging problem, and it is why the next page is asked for three screens out
  in the change that follows this note.
* **A cached open is already right in what it shows, not in how fast it starts.**
  474ms is navigation start to the first row, so it is not a click-to-correct-row
  figure and does not show the under-100ms a cached click is often quoted at.
  What it does show: rows appear before the live page lands, the position is kept
  within 32px, and layout shift is 0.0009 when the live page replaces the cached
  one. The blank pane
  in the 1.2s case is a chat this device has never opened, where there is nothing
  to paint and the reference clients show the same thing.

**Not measured, and not claimed:** a real Telegram connection (the fixture serves
synthetic pages through the same routes), `FLOOD_WAIT` under real throttling,
Arabic and mixed right-to-left text at scroll speed, and anything about the
Windows shell's own frame timing.

## 5. Rebuilding these numbers

    python3 test/ui/stub.py 8980 app-long            # LONG_CHAT defaults to 10000
    LONG_CHAT=100000 python3 test/ui/stub.py 8981 app-long

Two of the commands above need work that is **pending, not landed**, and this
PR does not carry it:

* `node test/ui/chat-prefetch.js` is in #944, which is open and not merged, so it
  cannot be run from this branch.
* `POST /test/messages-delay`, which holds the live `/api/messages` answer and
  never the cached read, is in #945, also open and not merged. The slow-link rows
  in section 4 were taken with it and cannot be reproduced from this branch alone.

With those two, the measurements are the three the existing fixtures separate:
what is cached and visible (`css-recalc-cost`), what the network costs (the held
live page), and what a frame costs (`LONG_CHAT` at 250 rows). Neither adds a
fixture of its own; both extend `app-long` / `LONG_CHAT`, which already exists.

## 6. What this leaves

1. **Paging at the edge** (fixed in the change beside this note): the next page is
   asked for three screens out, the distance Telegram Desktop and AyuGram use.
2. **The slow-link behaviour is held only by a pending change.** `#945` adds a
   delay knob on `/api/messages` and a harness (`test/ui/chat-slow-page.js`) that
   asserts a slow core never leaves the reader at the top with nothing; `#944`
   adds the distance harness (`test/ui/chat-prefetch.js`). Both are open and
   neither is landed, so today nothing in `main` holds either behaviour.
3. **Newer pages when walking down** from an unread landing are fetched at the
   boundary, not ahead of it (`app.js:16333`). The same distance argument applies
   downwards, and nobody has measured it.
4. **Download priority** is viewport order by accident rather than a stated queue
   (section 3). #894 gives an opened photo the next slot; a general priority is
   unstarted.
