# Conversation review

Baseline [102c264](https://github.com/Bilalmesk/uno/tree/102c264). I treated
the eleven entries in [Uno's inventory](docs/CLIENT-AUDIT.md) as the reference set.
It includes Desktop and AyuGram. I checked the Git blob IDs of 46 pinned source
files and inspected the relevant paths. This is a source comparison, not a
runtime comparison or a complete audit of every file.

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
| Telegram Desktop 2955f0e9e3 | 5330/5401/5493/5713 | 6843 | 325/441/647 | 39/113 |
| AyuGram faba7eebce | 5501/5572/5664/5884 | 6950 | 330/446/652 | 39/113 |
| TDesktop-x64 a7dab9ad88 | 5265/5336/5428/5648 | 6765 | 326/443/650 | 39/113 |
| Materialgram bb524b361d | 4990/5061/5153/5370 | 6612 | 329/443/646 | 38/112 |
| Kotatogram 4561e1a33b | 4919/4990/5082/5299 | 6614 | 233/383/586 | 38/112 |
| SereinGram 49acf83edf | 5160/5231/5323/5543 | 6707 | 330/444/647 | 39/113 |
| exteragram 96f90f3586 | 5304/5375/5467/5687 | 6746 | 325/439/645 | 39/113 |
| exDesktop e5f576cd1c | 5624/5695/5787/6007 | 7074 | 329/449/661 | 39/113 |

* Web A (Ajaxy 5ccf8da819) varies API offsets by direction and overlaps an
  edge in `src/global/actions/api/messages.ts:2474–2522`.
  `src/components/middle/MessageList.tsx:962,1320` corrects scroll by an
  anchor's pixel delta. `src/components/middle/message/Photo.tsx:85–108`
  combines measured dimensions, load progress, blur and a full-image transition.
  `src/util/mediaLoader.ts:18–65` uses prepared media in memory and Cache API types.
* Web K (morethanwords 1ae8c3d000) checks access and slices history storage
  in `src/lib/appManagers/appMessagesManager.ts:14202ff`.
  `src/components/chat/bubbles.ts:1801,3149,5183` trims after quiet time,
  creates a ScrollSaver and loads by edge. `src/components/wrappers/photo.ts:83–111,251–337`
  sizes the attachment, consults a thumbnail cache, blurs and queues lazy work.
* Unigram (89e59151c2) requests directional slices and falls back from local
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

