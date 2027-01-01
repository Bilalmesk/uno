# The conversation screen

How the clients Uno is measured against load history, lay out rows and fetch
media, set against what Uno does in the same place. The conversation is the part
of the app people spend their time in, so this is the screen where a wrong choice
is felt at once.

Two sources are folded together here: a source review of the pinned clients with
per-file line numbers, and measurements taken on this box. Where they disagree
the measurement wins and says so; where nothing was measured, the document says
that instead of implying a result.

## Reference implementations

Each of these eight clients uses separate initial, upward and downward requests.
The first load can straddle an unread ID. Scroll preloading compares remaining
distance on both sides with a multiple of viewport height, skipping hidden,
uninitialized and pending initial views. Message sizing runs against available
width. A photo has geometry before the auto-load decision. The view caches its
scaled image and blurs lower-resolution sources until the large image is ready.
The data layer retains decoded sizes and lazily decodes the embedded thumbnail.
These are shared behaviors in the inspected paths. The line numbers below are
specific to each fork, under `Telegram/SourceFiles/`.

* H is `history/history_widget.cpp` (initial / up / down / scroll).
* M is `history/view/history_view_message.cpp` (resize).
* P is `history/view/media/history_view_photo.cpp` (measure / load / blur).
* C is `data/data_photo_media.cpp` (inline bytes / size cache).

| Client and revision | H | M | P | C |
| --- | --- | --- | --- | --- |
| Telegram Desktop [2955f0e9e3](https://github.com/telegramdesktop/tdesktop/blob/2955f0e9e3a079d3a89d0793d8c99cfd9746e921/Telegram/SourceFiles/history/history_widget.cpp) | 5330/5401/5493/5713 | 6843 | 325/441/647 | 39/113 |
| AyuGram [faba7eebce](https://github.com/AyuGram/AyuGramDesktop/blob/faba7eebce033a27b06187059898a612373ceb6d/Telegram/SourceFiles/history/history_widget.cpp) | 5501/5572/5664/5884 | 6950 | 330/446/652 | 39/113 |
| TDesktop-x64 [a7dab9ad88](https://github.com/TDesktop-x64/tdesktop/blob/a7dab9ad88712f4a649b8b87d2273b0d18ff8a5a/Telegram/SourceFiles/history/history_widget.cpp) | 5265/5336/5428/5648 | 6765 | 326/443/650 | 39/113 |
| Materialgram [bb524b361d](https://github.com/materialgram/materialgram/blob/bb524b361d206c9cb2e8b25c4770e003775363e4/Telegram/SourceFiles/history/history_widget.cpp) | 4990/5061/5153/5370 | 6612 | 329/443/646 | 38/112 |
| Kotatogram [4561e1a33b](https://github.com/kotatogram/kotatogram-desktop/blob/4561e1a33bb55feb692282d8ae5ba1bf6f7a72f3/Telegram/SourceFiles/history/history_widget.cpp) | 4919/4990/5082/5299 | 6614 | 233/383/586 | 38/112 |
| SereinGram [49acf83edf](https://github.com/eltavine/SereinGram/blob/49acf83edf06dba44c5d5cfe69813e9dbea957e3/Telegram/SourceFiles/history/history_widget.cpp) | 5160/5231/5323/5543 | 6707 | 330/444/647 | 39/113 |
| exteragram [96f90f3586](https://github.com/CoCisochki/exteragram-desktop/blob/96f90f3586540c878d387e80b69810d2c9880628/Telegram/SourceFiles/history/history_widget.cpp) | 5304/5375/5467/5687 | 6746 | 325/439/645 | 39/113 |
| exDesktop [e5f576cd1c](https://github.com/metawka/exDesktop/blob/e5f576cd1c4a2bf0b9468828fb765582506b1b0c/Telegram/SourceFiles/history/history_widget.cpp) | 5624/5695/5787/6007 | 7074 | 329/449/661 | 39/113 |

* Web A (Ajaxy [5ccf8da819](https://github.com/Ajaxy/telegram-tt/blob/5ccf8da8192c3013ef64609d4624dc94b33a3c6a/src/global/actions/api/messages.ts#L2474)) varies API offsets by direction and overlaps an
  edge in `src/global/actions/api/messages.ts:2474–2522`.
  `src/components/middle/MessageList.tsx:962,1320` corrects scroll by an
  anchor's pixel delta. `src/components/middle/message/Photo.tsx:85–108`
  combines measured dimensions, load progress, blur and a full-image transition.
  `src/util/mediaLoader.ts:18–65` uses prepared media in memory and Cache API types.
* Web K (morethanwords [1ae8c3d000](https://github.com/morethanwords/tweb/blob/1ae8c3d000d58329e23e92a64edfe5a7ca48c83e/src/lib/appManagers/appMessagesManager.ts#L14202)) checks access and slices history storage
  in `src/lib/appManagers/appMessagesManager.ts:14202ff`.
  `src/components/chat/bubbles.ts:1801,3149,5183` trims after quiet time,
  creates a ScrollSaver and loads by edge. `src/components/wrappers/photo.ts:83–111,251–337`
  sizes the attachment, consults a thumbnail cache, blurs and queues lazy work.
* Unigram ([89e59151c2](https://github.com/UnigramDev/Unigram/blob/89e59151c249b160d495b2c07eabbf183c20960d/Telegram/ViewModels/DialogViewModel.cs#L901)) requests directional slices and falls back from local
  to remote on empty or misplaced results in `Telegram/ViewModels/DialogViewModel.cs:901–1003,1734–1750`.
  `Telegram/Controls/Chats/ChatHistoryView.cs:185,550–575` keeps items in view
  and accounts for deferred realization. Under `Telegram/Controls/Messages/`,
  `MessageBubble.xaml.cs:3764–4063` constrains measured width and
  `Content/PhotoContent.xaml.cs:367–391` uses a local thumbnail or minithumbnail
  and requests a missing file with priority through `Telegram/Services/ClientService.cs:1269`.

## Uno baseline and gaps found

Line references below are for the baseline in `web/static/app.js` unless noted.

* History already uses local storage (`internal/store`), an account-scoped open,
  simultaneous cached and live reads, channel unread verification, and a flood gate
  (`internal/tg/history_flood_gate.go`). At 15204–15590 the pane is cleared for
  up to 150 ms. Topics, jumps and access checks skip preview. An empty failed
  refresh can displace a good preview. The jump-unavailable fallback passes latest
  as the linked-post argument. No per-chat pixel position survives navigation.
* At 15619–15911 both page filters exclude previously loaded IDs but accept repeats
  inside the response. Only older requests remember deletions. Edits to unloaded
  rows are dropped. A late arrival is pushed out of order. A live tail during a
  bounded jump can move the next cursor beyond unseen history. Newer pages pin to
  their end, skipping all intermediate rows. Forum topics lack an after route.
* The 250-row DOM window at 13515,14296–14410 still retains the backing array.
  Live appends while reading can exceed the cap. Context at 13676 formats every
  preceding day. A fixed 160 px lead at 14530,26730–26749 leaves little time for
  network latency. Redrawing the entire window and scanning every anchor cost layout.
* Photo and sticker ratios, album grouping, animation, round/video playback,
  waveform, files, custom emoji and page previews have distinct paths at
  11177–12095,12713,13880. `internal/tg/data.go:1295,1359` stores stripped bytes
  as-is and ignores document outlines and embedded previews. At 11383 these
  bytes are treated as a complete JPEG. The existing placeholder test uses a
  complete JPEG. Ready hides the blur immediately. Posters use preset ratios.
  Full-resolution inline images, animated sticker formats, album seams and
  exact placeholder parity need checking.
* The queue at 1758–2207 and `internal/mediacache` already manage resources.
  Visible priority, decoded memory, disk eviction, background decode and
  progress/cancel/retry across every transfer type need independent verification.
* Existing grouping, dates, unread bar, reply, forward, reactions, selection,
  menu, jump, draft, send state and bidi paths (3868,3958,5630,12874,13155,
  13935,14579,15245,16810) do not establish visual parity. Verify interactions
  during replacement, mixed Arabic captions, failed sends and reconnection.
  Message text and timestamp matching for local echoes (15897) can be ambiguous.

## Implementation decisions

* Uno still owns history in SQLite. For an ordinary open, `openPeer` in
  `web/static/app.js` starts the local and live reads together. The first paint
  mounts the tail of the local page based on viewport height. The rest is available
  immediately to upward scrolling. The next frame shows a loading shape if
  neither read has answered. An empty failed refresh keeps a usable preview.
* A saved position is a message ID and pixel offset. The 128-entry session map
  is keyed by account, scope and peer. First unread, explicit links and Back to
  latest take precedence. Topic and access-checked views keep separate rules.
  A missing anchor falls back to latest. Restart persistence is unverified.
* `loadOlder`, `loadNewer`, `pageRows` and `contiguousLength` keep a page cursor
  independent of live arrivals. Page merges order and deduplicate rows and
  reconcile in-flight changes. The 256-entry change log discards an overflowing
  request. A real scroll can trigger prefetch up to one viewport ahead, capped
  at 1,200 px. Prepending and appending restore visible anchors. Reconnect still
  uses the existing scoped journal. The after-page route in
  `internal/server/server.go` refreshes its cached result after a failed fetch.
* `sendMessage` and `settleTextSend` use distinct pending IDs, keep live edits
  and reconcile server IDs even when two identical sends resolve in reverse.
  Sending from a partial history starts a latest visit. Existing send, receipt,
  retry and wait controls remain. ID-less responses still rely on heuristics.
* `internal/tg/data.go` expands stripped JPEG scans on ingestion and decodes
  sticker paths. The UI accepts a restricted SVG path and validates preview
  bytes. Old stored previews may need a refresh. Photos, posters and stickers
  use metadata where present. Full originals remain subject to user download
  preferences. Inline quality is limited by the available image.
* `hydrateImages` and the media queue prioritize visible work. Asynchronous
  decode hints and a fade keep the placeholder through load. The retained image
  cache targets 48 entries and 48 MiB of estimated decoded images. This excludes
  mounted images and other browser allocations. `internal/mediacache/trim.go`
  removes the oldest eligible generated files first. The per-profile 1 GiB
  budget is soft. Trimming runs asynchronously on a new download and after
  roughly 16 MiB of writes, with a five-minute grace period and a reader lock.
* Inspection of the Arabic fixture showed a run of 30 combining marks crossing
  into the preceding voice message. The CSS now clips extreme runs locally.
  Normal shaping, the original text and UTF-16 entity offsets are preserved.
* Upload tests use Seek to check the exact closed-file error across platforms.
  On Windows Stat returned a raw invalid-handle error. The waiting-stage test
  now also releases and checks the retained first file after ownership checks.

## Measurements

Windows x64, i3-6100U, headless Chrome, GPU disabled, 1,200 × 800. The paired
run used the same `test/ui/conversation-bench.cjs` on the baseline `102c264` and
on the updated web code through `101d900`, taken **before the final rebase and
before the upstream permissions merge**. The numbers below are those two trees,
not `4925d82b`: the harness is unchanged there, but the numbers were not re-taken
on it. It creates 100,008
synthetic mixed records in JavaScript. A mock fetch serves 50 at a time, with 350 ms live latency and
45 ms page latency. Each chat open starts after an animation frame and ends
one frame after detecting message markup. Five opens reuse the same page.
This measures a browser paint proxy. Real desktop presentation through IPC
and SQLite is unverified. Some fixture types use fallback rendering, including
the synthetic `webpage` label. Real media transfers are outside this benchmark.

| Paired observation | Before 102c264 | After |
| --- | ---: | ---: |
| Opens in order, rounded ms | 192, 212, 34, 28, 33 | 135, 31, 18, 17, 23 |
| Median open, ms | 33.9 | 22.6 |
| Opens under 100 ms | 3 of 5 | 4 of 5 |
| Frame interval median / p95 / max, ms | 16.7 / 16.8 / 33.4 | 16.7 / 16.8 / 33.4 |
| Intervals under 16 ms | 0 of 240 | 0 of 240 |
| JavaScript heap after scroll, MiB | 16.35 | 16.13 |
| Loaded / unique / mounted | 300 / 300 / 250 | 300 / 300 / 250 |

**Both latency targets remain open.** A 60 Hz animation-frame interval already
takes about 16.7 ms. This measures delivery cadence, including missed frames.
It cannot isolate CPU frame work. The heap includes fixture data and excludes
native and GPU memory. The scroll exercise crosses several pages, not all 100,008
messages. The peak was unchanged in this pair. Results varied under load.

| Earlier runs, same harness | First / median open, ms | p95 / max interval, ms | Heap MiB |
| --- | ---: | ---: | ---: |
| Original baseline | 178 / 38.5 | 16.7 / 33.4 | 16.25 |
| Before reducing initial DOM work | 121 / 50.4 | 16.7 / 16.8 | 16.40 |
| Smaller initial window during Go tests | 249 / 32.2 | 16.8 / 66.6 | 16.22 |
| Repeat baseline | 179 / 49.9 | 16.8 / 16.8 | 16.30 |
| Before media-aware row estimates | 120 / 28.2 | 16.8 / 33.3 | 16.30 |
| Row estimates during other tests | 106 / 27.3 | 16.8 / 83.4 | 15.92 |

The separate `test/conversation_bench_test.go` benchmark persists 100,008
rows to a temporary SQLite database. Over 100 reads each, the mean latest,
around, older and newer reads were **0.623, 1.524, 0.864 and 1.312 ms**.
Each read checks peer and ascending IDs. The database is already open.
These post-change numbers should not be added to the browser observations.
The store implementation did not change.

### Reproduction

Use the project's UI test dependencies, set CHROME_PATH to a local Chrome
binary, then start the app fixture in one terminal and run the benchmarks
from the repository root in a second terminal.

```sh
python test/ui/stub.py 8901 app
```

```sh
node test/ui/conversation-bench.cjs http://127.0.0.1:8901/
node test/ui/conversation-window.js http://127.0.0.1:8901/
go test ./test -run '^$' -bench '^BenchmarkConversationCache$' -benchtime=100x
```

For screenshots run `test/ui/conversation-preview.js` against a separate
`app-placeholder` fixture with UNO_SHOTS pointing at an existing directory.
The test holds both history and media independently. Inspection covered the
loading skeleton, embedded blur beside the no-preview fallback and decoded
images. The two photo boxes and both parent rows moved **0 CSS px** across
decode. This is a geometry assertion for these examples only.

## Verification and open issues

After rebasing onto 6f6219a the Windows Go build and both new conversation
browser tests passed again. The first full suite exposed Windows handle
cleanup failures, including an early send-ID fixture that left SQLite open.
The corrected fixtures passed their targeted tests. The unrelated 20,000-row
Vault scan also exceeded its 120 s budget on the hard drive on repeated runs.
The same test measured 14.22 s of scan work on the SSD after setting GOTMPDIR.
Changing the Windows TEMP and TMP variables alone left the Go fixtures on the
hard drive. The hard-drive performance failure remains open. Two redundant
runs against superseded revisions on that drive were stopped after the rebase.

The rebased run also caught intermittent teardown failures in the media
stream race tests on Windows. A successful replacement can still own a
handle or be saving its path when the fixture closes SQLite. The shared
assertion now schedules stream cleanup and requires the media lock to become
available before closing the database. All four tests passed five consecutive
iterations with the added check. The final Windows build and full Go suite
passed with a local SSD directory for GOTMPDIR (`go build -p 1 ./cmd/uno`
and `go test -timeout=30m -p 2 ./...`).

Browser evidence is from synthetic loopback
fixtures. I ran targeted scripts across the implementation, including the
following cases. This was not a full run of every UI script.

* Cached open, stale responses, empty states, short pages, deleted rows, live
  inserts, jumps in both directions, return to latest and interrupted requests.
  The conversation-window fixture measured 0 px drift on resume and on forward
  paging. A simulated FLOOD_WAIT kept all 50 cached rows without a read receipt.
  Reconnect, replay and offline-state fixtures passed.
* A reply test found a stale unread cursor suppressing the target of a later
  jump. Scoping it to the active view fixed the test. The selection test
  exposed a transient 40 px scroll oscillation when loading an older page.
  The loader now floats outside the rows. Geometry, message selection,
  menu, selection repaint, bubble shape, replies, quote jump, forward, draft
  navigation, draft/send order, send scope, wait and reaction checks passed.
* Photo fallback, media geometry, drawing, scroll gate, animation ownership,
  round video, emoji entities, attachment progress, download progress, RTL and
  entity offsets passed. The link-preview failure fallback missed once, then
  all 33 checks passed on rerun. The intermittency remains unexplained.
* Several browser startups timed out and passed on retry. Cold silent-send
  navigation exceeded its 6 s deadline repeatedly. A diagnostic copy loaded a
  static icon first (6.887 s), then the same assertions passed in English and
  Arabic. Cold silent-send is **unverified**. The committed test is unchanged.

### Additional regressions caught by the interface suite

* A direct pending send into an empty conversation bypassed incremental append.
  The first message now uses the same append path as subsequent messages.
* A page-state-only unread test exposed an unnecessary DOM lookup during live
  history application. Only a cached-tail paint reads the viewport size.
* A keyboard test timed out after Back because the response for a missing
  resume anchor started a second visit. The fallback now checks both the
  visit and pane visibility before requesting latest.
* A fixture returned 52 animations on a 50-row request. The cached tail was
  drawn but the rest of an identical page stayed unmounted. The refresh
  now fills responses up to the 250-row display cap.

### Remaining conversation work

1. Prove first-open and frame targets in a native release build with actual
   IPC, disk reads and presentation timing. Profile first layout, long tasks,
   memory after a full traversal and media decoding on supported devices.
   Browser asynchronous decoding does not establish thread placement.
2. Extend session anchors to restart and topic history. Preserve verification
   before displaying protected, linked or unread channel windows. Bound the
   backing array as well as mounted rows. Verify sparse cache continuity,
   reconnect after long gaps, expired rows, missing anchors and repeated
   rate limits on a real Telegram session. Offline, delay and interruption
   tests used simulated responses only.
3. Verify zero shift for every media type, including incomplete metadata,
   animated stickers, mixed albums, custom emoji, link previews and failed
   loads. Check real client rendering quality, original-file transitions,
   transfer progress, cancellation and retry across every transport.
4. Compare the reference apps side by side on supported desktop hardware.
   Exact parity for grouping, dividers, navigation, statuses, reactions,
   menus and complex bidirectional text remains **unverified**.

**What the reference clients do about the distance, in one line.** Desktop and
AyuGram start the preload while three screens of scroll remain
(`constexpr auto kPreloadHeightsCount = 3` in `history_widget.cpp:243`, used by
`preloadHistoryByScroll` at `:5713-5729`; AyuGram the same at `:252` and
`:5884-5899`). Uno's own lead is described under implementation decisions below.

## Paging and the slow link, measured

Two cases the brief names and nobody had measured: a very large history, and a
network that is slow rather than absent.

**Read this before the table: two different trees are behind this document, and
the paging path was rewritten between them.**

| Part of this document | Read at | What that means |
| --- | --- | --- |
| The client revisions, the gap list and the implementation decisions | `4925d82b` | The paging path as it is today: page cursors independent of live arrivals, a lead of up to one viewport gated on a trusted gesture, a session position per chat. |
| The paired benchmark below (`conversation-bench.cjs`, 100,008 records) | baseline `102c264`, updated code through `101d900` | **Measured before the final rebase.** The harness is unchanged at `4925d82b`; these numbers were not re-taken there, so they describe the pre-rebase conversation code. |
| The paging table in this section | `6114c96` | **The old paging path**, before the rewrite. Its edge trigger is `HISTORY_EDGE = 160` with no lead, so its "page at the edge" column measures a path that no longer exists as written; the 160px trigger itself survives only as today's untrusted-gesture fallback (see below). The rows are kept rather than deleted because they are the reason the lead was written; they are not a description of today. |
| The slow-link row re-taken on the new path | `4925d82b` with the delay route from #948 | See the row marked "new path" below. The fixture that route adds is not merged yet, so this one cannot be reproduced from `main` alone. |

**Re-taken on `4925d82b`:** the slow-link walk. With the live page held for
800ms and the reader walking up at reading pace through the browser's own wheel
input, the pane kept a row on every one of 721 frames, fetched 50 messages, and
parked at the top of the history for **0ms** - against **1219ms at the edge**
on the old path. The 800ms figure is #948's harness; the 1.2s rows below were
taken with a 1.2s hold on the old path and have not been re-taken.

Method: `python3 test/ui/stub.py <port> app-long` with `LONG_CHAT` set, headless
Chromium at 1280x800, the page opened at `#peer=user:1`. The slow link is the
live `/api/messages` request held for 1200ms (the `cached=1` read is not held,
because in the real core that read is local SQLite). Timing is from navigation
start to the first message row in the document, taken with a `MutationObserver`
installed before the page's own scripts run.

**Old paging path (`6114c96`), kept for the record.** The "page at the edge"
column is the 160px trigger **with no lead**, which is what that path did. The
160px itself did not go away: `main` keeps it as the fallback when the scroll did
not come from a trusted gesture (`HISTORY_EDGE = 160`, `app.js:15169`), and uses
the one-viewport lead only when `event.isTrusted` set `historyGestureLoad`
(`app.js:27540`). The first-row and frame columns describe the open and the
paint, which the rewrite did not change.

| Case (old path) | First row | Page at the edge | Frames while scrolling | DOM rows | Heap |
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
  the paging problem, and it is why the next page is asked for ahead of the edge
  rather than at it. What `main` does today is one viewport, capped at 1,200 px
  (`lead = Math.max(HISTORY_EDGE, Math.min(1200, box.clientHeight))`,
  `app.js:27572`), and only when the scroll came from a trusted gesture. Three
  screens is the distance Telegram Desktop and AyuGram use and what an earlier
  draft of this note proposed; it is not what shipped.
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

### Rebuilding the paging numbers

    python3 test/ui/stub.py 8980 app-long            # LONG_CHAT defaults to 10000
    LONG_CHAT=100000 python3 test/ui/stub.py 8981 app-long

Two of the commands above need work that is **pending, not landed**, and this
PR does not carry it:

* `node test/ui/chat-prefetch.js` was in #944, which is closed as superseded:
  `main` already asks for the next page ahead of the edge on a trusted gesture, so
  the harness was not kept. The distance it asserted is not a test in `main`.
* `POST /test/messages-delay`, which holds the live `/api/messages` answer and
  never the cached read, is in #948 (open, not merged; it replaces #945, which is
  closed). The slow-link rows in section 4 were taken with it and cannot be
  reproduced from this branch alone.

With those two, the measurements are the three the existing fixtures separate:
what is cached and visible (`css-recalc-cost`), what the network costs (the held
live page), and what a frame costs (`LONG_CHAT` at 250 rows). Neither adds a
fixture of its own; both extend `app-long` / `LONG_CHAT`, which already exists.

## What this leaves

1. **Paging at the edge works in `main`, at a shorter distance than the reference
   clients use.** `4925d82b` asks for the next page when the reader is within one
   viewport of the edge, capped at 1,200 px, and only when the scroll came from a
   trusted gesture (`app.js:27572`). Telegram Desktop and AyuGram use three
   screens; that distance is not implemented here.
2. **The slow-link behaviour is held only by an open change.** #948 adds the delay
   knob on `/api/messages` and `test/ui/chat-slow-page.js`, driven by the browser's
   own wheel, plus a case where a reader who stops for 1.2s must fetch nothing.
   #945, #944 and #946 are closed: #945 is replaced by #948, and #944/#946 asserted
   behaviour `main` already had. Until #948 lands, nothing in `main` fails if a
   slow link parks the reader.
3. **Newer pages when walking down are fetched ahead of the boundary in `main`,
   and nothing measures it.** The downward load runs on the same split as the
   upward one (`app.js:27597`): a trusted downward scroll gets the one-viewport
   lead, any other scroll gets the 160px `HISTORY_EDGE` fallback. So the
   implementation is there and the trusted-gesture coverage is not: no harness
   drives a trusted downward gesture across a held newer page, and the downward
   distance has never been measured.
4. **Download priority** is viewport order by accident rather than a stated queue
   (section 3). #894 gives an opened photo the next slot; a general priority is
   unstarted.
5. **Newer pages across an offline gap are not shown to converge.** Fetching newer
   pages after a reconnect, and whether the page cursor and the window that
   follows it settle on the same rows, was exercised with simulated responses
   only. That stays open.
6. **Trim convergence is unproven.** `internal/mediacache/trim.go` removes the
   oldest eligible generated files first, with a five-minute grace period and a
   reader lock, and the per-profile 1 GiB budget is soft. Nothing here shows that a
   profile already above budget comes back under it while downloads continue.
