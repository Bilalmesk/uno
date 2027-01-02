# Uno client comparison

The inventory counts 55,442 text files and 17,618,372 lines in eleven pinned snapshots. The [operation references](CLIENT-OPERATIONS.md) link 25 related actions across the clients. The [search table](CLIENT-COVERAGE.csv) compares 180 terms across ten areas with Uno. Each number counts matching source lines. Generated files, tests and shared Desktop code can inflate counts. Different terms and indirect calls can hide real features. A zero calls for inspection before drawing a conclusion.

The review follows selected behaviors across source files. It does not certify every line or feature, and the reference clients were not executed. The search table uses Uno at `55bde103c6` before these docs.

The [line comparison](CLIENT-LINES.csv) covers each indexed text file. The scanner verified file hashes and line counts, stripped surrounding ASCII whitespace and compared every nonblank line with both Uno and Telegram Desktop. The two match counts overlap. Common braces and repeated strings count too. The distinct count sums unique lines within each file. The last five columns count the first matching interaction marker on each eligible source line. Comments and disabled code can match. These counts cannot measure feature parity.

## Forwarding across all eleven clients

Each repository link opens the code handling attribution and captions. The eight Desktop variants carry separate flags in their API wrappers. Web A and Web K also pass independent flags. Unigram explicitly combines copy mode with caption removal. In Uno, removing captions now selects hidden senders. Restoring the sender restores captions. A new picker starts with attribution, captions and notifications enabled.

| Source | Revision | Text files | Lines | Forwarding lines |
| --- | --- | ---: | ---: | --- |
| [TDesktop-x64/tdesktop](https://github.com/TDesktop-x64/tdesktop/blob/a7dab9ad88712f4a649b8b87d2273b0d18ff8a5a/Telegram/SourceFiles/apiwrap.cpp#L4228-L4231) | `a7dab9ad88` | 4,991 | 1,896,496 | 4228–4231 |
| [AyuGram/AyuGramDesktop](https://github.com/AyuGram/AyuGramDesktop/blob/faba7eebce033a27b06187059898a612373ceb6d/Telegram/SourceFiles/apiwrap.cpp#L4355-L4358) | `faba7eebce` | 5,195 | 2,251,982 | 4355–4358 |
| [materialgram/materialgram](https://github.com/materialgram/materialgram/blob/bb524b361d206c9cb2e8b25c4770e003775363e4/Telegram/SourceFiles/apiwrap.cpp#L3977-L3980) | `bb524b361d` | 3,901 | 1,492,673 | 3977–3980 |
| [Ajaxy/telegram-tt](https://github.com/Ajaxy/telegram-tt/blob/5ccf8da8192c3013ef64609d4624dc94b33a3c6a/src/api/gramjs/methods/messages.ts#L2439-L2448) | `5ccf8da819` | 4,198 | 680,427 | 2439–2448 |
| [morethanwords/tweb](https://github.com/morethanwords/tweb/blob/1ae8c3d000d58329e23e92a64edfe5a7ca48c83e/src/lib/appManagers/appMessagesManager.ts#L6725-L6736) | `1ae8c3d000` | 7,596 | 1,261,324 | 6725–6736 |
| [UnigramDev/Unigram](https://github.com/UnigramDev/Unigram/blob/89e59151c249b160d495b2c07eabbf183c20960d/Telegram/ViewModels/ChooseChatsViewModel.cs#L814-L814) | `89e59151c2` | 3,204 | 931,771 | 814–814 |
| [kotatogram/kotatogram-desktop](https://github.com/kotatogram/kotatogram-desktop/blob/4561e1a33bb55feb692282d8ae5ba1bf6f7a72f3/Telegram/SourceFiles/apiwrap.cpp#L3918-L3921) | `4561e1a33b` | 3,596 | 1,272,294 | 3918–3921 |
| [telegramdesktop/tdesktop](https://github.com/telegramdesktop/tdesktop/blob/2955f0e9e3a079d3a89d0793d8c99cfd9746e921/Telegram/SourceFiles/apiwrap.cpp#L4278-L4281) | `2955f0e9e3` | 5,165 | 1,939,070 | 4278–4281 |
| [eltavine/SereinGram](https://github.com/eltavine/SereinGram/blob/49acf83edf06dba44c5d5cfe69813e9dbea957e3/Telegram/SourceFiles/apiwrap.cpp#L4152-L4155) | `49acf83edf` | 5,754 | 1,950,544 | 4152–4155 |
| [CoCisochki/exteragram-desktop](https://github.com/CoCisochki/exteragram-desktop/blob/96f90f3586540c878d387e80b69810d2c9880628/Telegram/SourceFiles/apiwrap.cpp#L4233-L4236) | `96f90f3586` | 5,516 | 1,941,586 | 4233–4236 |
| [metawka/exDesktop](https://github.com/metawka/exDesktop/blob/e5f576cd1c4a2bf0b9468828fb765582506b1b0c/Telegram/SourceFiles/apiwrap.cpp#L4292-L4295) | `e5f576cd1c` | 6,326 | 2,000,205 | 4292–4295 |

Uno uses [the native forwarding request](../internal/tg/message_actions.go) and [server validation](../internal/server/server.go). The picker filters titles and usernames, skips hidden rows during navigation, and offers Saved Messages before the first self dialog. It still sends to one destination per operation and keeps the 100-message limit. Tests cover stale selections, protected content and invalid combinations in [Go](../internal/tg/message_actions_test.go) and [Chromium](../test/ui/send-scope.js).

## Smaller behaviors traced

| Reference | Uno behavior and test |
| --- | --- |
| [Desktop shortcuts](https://github.com/telegramdesktop/tdesktop/blob/2955f0e9e3a079d3a89d0793d8c99cfd9746e921/Telegram/SourceFiles/core/shortcuts.cpp#L585-L606) | [Chat navigation](../test/ui/settings-shortcuts.js) follows the visible folder. Ctrl+1 through Ctrl+8 open pinned chats. Ctrl+Page Up and Ctrl+Page Down stop at the ends. Ctrl+Alt+Home and Ctrl+Alt+End jump to the first and last chats. |
| [Desktop sticker and GIF actions](https://github.com/telegramdesktop/tdesktop/blob/2955f0e9e3a079d3a89d0793d8c99cfd9746e921/Telegram/SourceFiles/api/api_toggling_media.cpp#L79-L125) | [The picker](../test/ui/stickers.js) can add and remove favorites, clear recent stickers and remove saved GIFs. The [API tests](../internal/tg/picker_collections_test.go) cover the collection requests. Sticker search sends an explicit query and returns up to 50 results. |
| [Web A scheduling](https://github.com/Ajaxy/telegram-tt/blob/5ccf8da8192c3013ef64609d4624dc94b33a3c6a/src/api/gramjs/methods/messages.ts#L2450) | [Forwarding](../test/ui/send-scope.js) accepts a local time at least one minute ahead. Uno checks the returned scheduled message and keeps scheduled IDs separate from delivered history. |
| [Desktop selection](https://github.com/telegramdesktop/tdesktop/blob/2955f0e9e3a079d3a89d0793d8c99cfd9746e921/Telegram/SourceFiles/history/view/history_view_list_widget.cpp#L4331) | [Shift navigation](../test/ui/message-selection.js) expands or contracts a range of rendered messages without clearing earlier individual choices. Shift+click also works. |
| [Web A rich text](https://github.com/Ajaxy/telegram-tt/blob/5ccf8da8192c3013ef64609d4624dc94b33a3c6a/src/components/middle/composer/helpers/richEditorKeyboardShortcuts.ts#L28-L40) | [Formatting](../test/ui/composer-format.js) preserves both ends of a partially cleared style. Keys cover underline, strike, spoiler, quote and clear. Creating arbitrary links, dates, subscripts and superscripts remains outside this composer. |
| [AyuGram chats](https://github.com/AyuGram/AyuGramDesktop/blob/faba7eebce033a27b06187059898a612373ceb6d/Telegram/SourceFiles/ayu/ui/settings/settings_chats.cpp#L67-L82) and [menu visibility](https://github.com/AyuGram/AyuGramDesktop/blob/faba7eebce033a27b06187059898a612373ceb6d/Telegram/SourceFiles/ayu/ui/settings/settings_chats.cpp#L322-L353) | [Reaction counts](../test/ui/general-switches.js) can be hidden separately for people, groups and channels. [Menu preferences](../test/ui/message-context-menu.js) offer ordinary, extended and hidden actions. Ctrl+right-click and Shift+F10 open the extended menu. Select remains available. |
| [AyuGram appearance](https://github.com/AyuGram/AyuGramDesktop/blob/faba7eebce033a27b06187059898a612373ceb6d/Telegram/SourceFiles/ayu/ui/settings/settings_appearance.cpp#L88-L114) | [Avatar corners](../test/ui/general-switches.js) range from square to circular. Sticker rounding is independent. Appearance reset clears these local choices. |
| [AyuGram confirmations](https://github.com/AyuGram/AyuGramDesktop/blob/faba7eebce033a27b06187059898a612373ceb6d/Telegram/SourceFiles/ayu/ui/settings/settings_general.cpp#L245) | Optional approval before [sticker sends](../test/ui/stickers.js) or [voice uploads](../test/ui/voice-send.js). The recorder releases the microphone before confirmation. |
| [Viewer comparison](VIEWER-AUDIT.md) | Rotation, anchored zoom, resume limits and shared playback handling. Play after a paused seek to the last frame restarts the clip. |

## Remaining work

The client comparison still leaves substantial gaps. Examples include QR login, saving a new GIF from a message, group calls and promotion or banning of group members. See [the capability table](PARITY.md) for scope. Forwarding to a topic and choosing a sender identity also appear in the Web A and Web K requests above. Uno does not expose those options here. Live service delivery and native Windows interactions require separate validation.
