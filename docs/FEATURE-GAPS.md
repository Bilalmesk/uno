# Uno feature & bug gap list — tiny behaviours to fix next

Audit date: 18 December 2026. Source: `main` at `a838af5` (fresh clone), `web/static/app.js` (527 KB), `internal/tg` (35 files), `internal/server/server.go`, `internal/store`, 112 UI harnesses, 114 Go test files, `docs/PARITY.md`, `docs/BEST-OF.md`, and the eleven clients in the user's list (tdesktop, 64Gram, SereinGram, AyuGram, ExteraGram Desktop, Materialgram, Kotatogram, Unigram, Web K/tweb, Web A/telegram-tt, exDesktop).

**Status at 18 Dec:** PR #286 (caption edit + 4096-unit limit: 3.1, 7.3), #291 (diff entity styling: 7.13), #295 (Copy link / Delete in the message menu: 1.2, 1.4), #296 (poll hidden results, closes #264: 7.17), #299 (name story/giveaway/invoice/game unsupported media: 7.12). The rest below is open work.

## Status at 24 December 2026, main `55c0947c`

The list below is unchanged from the 18 December audit; this table is what has landed since, checked against the tree rather than against the PR titles. Each row names the proof that exists now, because a merged PR is not the same claim as a covered behaviour.

| Item | Landed as | Proof in the tree |
| --- | --- | --- |
| 1.1 Copy text in the message menu | present in `messageMenuActions` | `test/ui/message-menu-actions.js` |
| 1.2 Copy message link | #295 | `test/ui/message-menu-actions.js`, `links.js` |
| 1.4 Delete in the message menu | #295 | `test/ui/message-menu-actions.js` |
| 1.5 Pin, unpin and the pinned banner | — | `test/ui/pinned-banner.js` |
| 1.6 Forwarded-from attribution | — | `test/ui/forwarded.js` |
| 1.7 A service message is a line, not a card | #651 | `test/ui/service-labels.js` |
| 1.9 A reply to your own message is named You | in flight, #689 | `test/ui/reply-preview.js` |
| 1.10 Every version of an edited message | #674 | the message history dialog, `test/ui/message-appearance.js` |
| 2.1 Member list | — | `test/ui/member-list.js` |
| 2.3 Block, unblock, report | — | `test/ui/peer-actions.js` |
| 2.8 Archive all and unarchive all | — | `test/ui/archive-all.js` |
| 2.11 Join requests | #258 | `test/ui/join-requests.js` |
| 3.3 Draft sync | — | `test/ui/draft-sync.js` |
| 3.6 Sticker picker | — | `test/ui/stickers.js` |
| 3.10 Emoji shortcodes in the composer | — | `test/ui/emoji-shortcodes.js` |
| 4.1 Photo viewer zoom and pan | #278 | `test/ui/viewer-zoom.js` |
| Not in the 18 Dec list: message details | #688 | `test/ui/message-details.js` |
| Not in the 18 Dec list: a quote prints its name and line without asking | in flight, #689 | `test/ui/reply-preview.js`, `internal/store/reply_preview_test.go` |

What this table does not claim: that the rest of the file is still accurate. Items not listed here were not re-checked, and a few may have landed without being crossed out. The next pass over this document should start from the sections with no rows above - **Composer** and **Media** - because they have moved least.

Every item is written to be a small, testable PR on its own branch. Each says where the code is, what is wrong or missing today, and how to prove the fix with a Go test and/or a `test/ui` harness. Items are ordered by value and grouped by where the change lands: **Messages** (the user's main ask), **Conversations & groups**, **Composer**, **Media**, **Navigation**, **Local customisation (AyuGram-style, local only)**, and **Bugs already open**.

Anything that is server-visible and forbidden by API ToS §1.4 (ghost mode, sending a message as deleted on other devices, TTL resurrection, bypassing `noforwards`, screenshotting secret chats) is **not** proposed as a feature; a few are listed only to say "do not do this".

---

## 1. Message actions & menu (the smallest missing things in a conversation)

### 1.1 Copy text is only on `.msg-actions` hover buttons, not in the right-click menu, and never copies a link/code entity properly
- **Where:** `web/static/app.js` `messageMenuActions()` (~line 3189) vs `messageMenuLabels` (~line 3187).
- **Today:** the context menu offers `reply, react, edit (own text), select`. The hover strip has `copy` but only for `m.text` and only copies raw `m.text`, not the rendered text. There is no menu entry, no keyboard path, and nothing for media captions.
- **Why:** `messageMenuActions` comment says "Don't add clipboard actions: the cache doesn't retain Telegram's content-protection flags" — this blocks *copying media/caption*, not copying text; Telegram text is always copyable, only `noforwards` protects forwarding/saving of media.
- **Fix:** add `copy` to `messageMenuActions` for any message with `text` (it is plain text, always allowed); keep the media/caption download under the same `noforwards` guard. In the selection bar copy rendered text of each selected message (already does `m.text`).
- **Proof:** extend `test/ui/message-context-menu.js` to assert `data-message-menu-action="copy"` is present on a text message, absent on a media-only message, and that Enter on it writes the text (mock `navigator.clipboard.writeText`).

### 1.2 "Copy message link" (Telegram Desktop: Copy → Link to message) is missing
- **Where:** same menu; link format `https://t.me/c/<channel_id>/<msg_id>` or `https://t.me/<username>/<msg_id>`; the public username is on `peerOf(key).username`.
- **Today:** nothing builds a per-message link. `linkHost()`, `messageLinkTag()` exist for inbound links.
- **Fix:** add `copy_link` action for text/channel messages (hidden for users without username/id? Telegram Desktop shows it for everything: `t.me/c/<id>/<msg>` works for the account; for private users `t.me/c/` is not valid — restrict to channels, and to user messages copy `https://t.me/<username>/<msg>` only when username exists). Show a "Copied" toast. Put it in the submenu or directly as "Copy link".
- **Proof:** `test/ui/message-context-menu.js`: menu shows Copy link for a channel post and for a username-bearing user chat; the copied string matches the expected URL.

### 1.3 "Delete for everyone" is missing on *incoming* messages in a group where the account is admin, and a sent delete never asks the server for its own copy in basic groups
- **Where:** `web/static/app.js` hover strip line ~5795: `m.out ? delete (for everyone) : delete-me`; `messageMenuActions` does not offer delete at all; `internal/tg/data.go` `deleteMessages()` (~line 1570).
- **Today:** incoming messages only offer "Delete for me". Telegram Desktop allows deleting others' messages for everyone when you are a group admin. The core never fetches the caller's admin rights to decide; `peer_profile.go` only reads `participants_count`.
- **Fix (small, safe):** keep single-message UI as is, but in the selection bar show "Delete for everyone" enabled only when `m.out` or the chat is a basic group / supergroup where the account is admin (read `chat.AdminRights` from the peer's `Channel`/`Chat` data already cached, or the `participants.admin_rights` from `messages.getPeerDialogs`). At minimum gate the button by `canDeleteForEveryone = out || admin`; the core `DeleteMessages` already routes to `channels.deleteMessages` when revoke=true.
- **Proof:** Go test in `internal/tg` for the gate helper; harness `test/ui/delete-scope.js` extended: an own message shows delete-all, an incoming message from a non-admin chat does not, the button exists on the admin flag.
- **Note:** user's example "delete my own message from group" — this already works via `channels.deleteMessages` when `revoke:true` (see `data.go` ~1588). What is missing is the menu entry on desktop context menu (only hover ✕) and the confirmation text/verb in the menu. Add `delete`/`delete-me` to `messageMenuActions` (with confirm in the handler) — small PR.

### 1.4 Delete in the right-click menu is missing entirely
- **Today:** `messageMenuActions` = reply, react, edit, select. The ✕ hover button does delete, the menu does not.
- **Fix:** add `delete` (label "Delete for everyone" for own, "Delete for me" for incoming; both in selection). Handler calls existing `deleteMessage(id, everyone)`.
- **Proof:** `message-context-menu.js` asserts the menu item and that Enter triggers the existing confirm flow.

### 1.5 "Pin message" / "Unpin message" and a pinned-message banner are missing
- **Where:** `docs/PARITY.md` §3 says missing; `internal/tg` has `MessagesToggleDialogPin` (pinned *chats*) but no `messages.updatePinnedMessage`; `store.Message` has no `pinned` field; the service message `pinned` is drawn as "A message was pinned here." (`SERVICE_LABELS.pinned`).
- **Fix (two PRs):**
  1. `messages.updatePinnedMessage(peer, id, unpin=false)` / `messages.getPinnedDialogs` not needed — the pinned message id is on `dialog.pinned_message_id` from `messages.getDialogs`/`getPeerDialogs`. Store it on `dialog` (new column `pinned_message_id`), send `unpin`/`pin` from the message menu ("Pin"/"Unpin" when the id matches), and a thin banner below the header ("Pinned: <preview>" + jump + unpin). 
  2. The core's `UpdatePinnedMessages` handler updates the column and emits `dialog_meta` `{pinned_message_id}`.
- **Proof:** store round-trip test; harness `test/ui/pinned-banner.js` with stub `/api/messages` pin state.

### 1.6 Forwarded messages show no "Forwarded from" attribution
- **Where:** `store.Message` has no `fwd_from` field; `internal/tg/data.go` `messageForCache()` drops `msg.FwdFrom`; `messageMarkup()` bubble draws sender only. (Draft PR #235 exists for this — check before writing new code.)
- **Today:** a forwarded post looks like the forwarder wrote it.
- **Fix:** parse `msg.FwdFrom` (`FwdFrom` map: `from_id`, `from_name`, `date`, `channel_post`, `post_author`) into JSON `fwd_json`, render "Forwarded from <name>" line above the body, link to the origin channel when `from_id` is a channel with username.
- **Proof:** Go test `messageForCache` keeps `from_name` and `from_id`; harness with a stub message carrying `fwd_from`.

### 1.7 Service messages have no timestamp and some common actions are silent
- **Where:** `SERVICE_LABELS` in `app.js` (~line 3900) covers gift/giveaway/prize/pinned/joined/left/calls/title/photo. Missing real actions seen in `tg.MessageAction*`: `MessageActionSetMessagesTTL` (auto-delete timer set), `MessageActionScreenshotTaken`, `MessageActionGameScore`, `MessageActionChatCreate`, `MessageActionChannelCreate`, `MessageActionContactSignUp` ("joined Telegram"), `MessageActionHistoryClear` (history cleared), `MessageActionPaymentSent` ("You paid …"), `MessageActionGeoProximityReached`, `MessageActionBotAllowed` (bot added to attachment menu), `MessageActionTopicCreate`/`TopicEdit`.
- **Today:** they fall to `"other"` → "A service message." or "A message was pinned here." only.
- **Fix:** add `serviceName()` cases in `internal/tg/data.go` and labels in `SERVICE_LABELS` + `SERVICE_ICONS` (icons may be optional). The service bubble (`serviceCardHTML`) does not draw a time; add `.service-time` from `m.ts` for all service cards (AyuGram's "Service message time").
- **Proof:** extend `test/ui/call-details.js` or new `test/ui/service-labels.js`; Go test for `serviceName`.

### 1.8 Channel view counts — done, no longer a gap
- **Where it was:** `tg.Message.Views` was not read and no field existed on `store.Message`.
- **Where it is now:** `views` is parsed into the stored message (`internal/tg/data.go`, `messageForCache`), updated live from `updateChannelMessageViews`, and drawn in the bubble footer for broadcast channels only, so a supergroup draws no counter and an unreported counter draws nothing rather than a zero. `web/static/app.js`, `bubbleCounters`.

### 1.9 Replies: no "Reply to yourself" name resolution for own messages
- **Where:** `quoteHTML()` (~5280) uses `peerOf(m.sender_key)` — own messages show "You" only in private; in groups `sender_key` equals own user, `peerTitle` returns "You"? Check; add a test. (Low priority; verify first.)

### 1.10 Edited message shows "(edited)" but no jump to the previous version; `prev_text` is displayed only as "was: ..." under the text
- **Where:** `bubbleContent()` `superseded` span. Reasonable already; skip.

### 1.11 Selecting a message then switching chats leaves the selection bar hidden but `state.selection` stale
- Verify `resetConversation()` stops selection on peer change; add assertion to `message-selection.js`. (Bug check, not a feature.)

---

## 2. Conversations & groups

### 2.1 Member list is missing (`channels.getParticipants`)
- **Where:** `docs/PARITY.md` §5; `internal/tg/peer_profile.go` shows only `participants_count`.
- **Fix:** `Manager.PeerMembers(ctx, key, limit)` → `channels.getParticipants` (or `messages.getFullChat` for basic groups), route `GET /api/peer-members`, a "Members" section in the `peer-profile` dialog listing name, username, admin/owner/bot badges, "Add to contacts"/"Message" on click (open peer). Cache per peer for a minute. No pagination initially (first 200).
- **Proof:** Go test against fake RPC; harness `test/ui/peer-members.js` on the stub.

### 2.2 Leaving a channel does not clear its history for the account; leaving a basic group does
- **Where:** `internal/tg/dialog_actions.go` (`DialogLeave`), PARITY §5 notes.
- **Fix:** after `channels.leaveChannel` (or `messages.deleteChatUser`), delete the local messages for that peer (call `ClearDialogHistory` locally) — the server keeps no history for a channel you left, so a cached copy would be stale and misleading; this matches Telegram Desktop. Keep the dialog row removed.
- **Proof:** Go test `DialogLeave` calls `ClearDialogHistory`; harness checks a left channel disappears from the list and cache.

### 2.3 Block user / unblock user / Report is missing from user profile
- **Where:** `peer-profile` dialog; `internal/tg/peer_profile.go`.
- **Fix:** `contacts.block` / `contacts.unblock` / `account.reportPeer` with confirm; show blocked banner in profile and chat header; `is_blocked` from `user` / `full_user` (`Blocked` field on `UserFull`).
- **Proof:** Go test; harness `peer-profile.js` extension.

### 2.4 "Add to contacts" / "Share contact" / "Remove from contacts" missing
- **Where:** `contacts.addContact`, `contacts.deleteContacts`. `User` has `mutual_contact`, `contact` flags. Small endpoint + button in peer profile.
- **Proof:** Go test + harness.

### 2.5 Group/channel admin actions: promote, demote, ban, kick, invite link creation
- **Where:** `channels.editAdmin`, `channels.editBanned`, `messages.exportChatInvite`, `messages.editChatDefaultBannedRights`; PARITY §5.
- **Fix (small steps):** (a) "Copy invite link" for channels/groups via `messages.exportChatInvite` (`request_needed` false) with a cached invite link on peer; (b) admin list in member list; (c) promote/demote selected member; (d) ban/kick from member row; (e) "Add member" from contacts.
- **Proof:** one harness per action with fake RPC.

### 2.6 "Clear history" for a chat clears only locally; does it call `messages.deleteHistory` on the server?
- **Where:** `deleteHistoryOnServer` in `dialog_actions.go`. Check whether it asks "also delete for both sides" (`revoke` option). Telegram Desktop offers "Clear history for everyone" for admins. Small UI addition in the confirm.
- **Proof:** test the request's `Revoke` flag.

### 2.7 Basic group "Delete group" vs "Leave group" labelling; channel "Leave channel" vs "Delete channel" (owner)
- Check `chatMenuLeaveLabel`; add Delete channel path (`channels.deleteChannel`) for the owner — small.

### 2.8 Archived chats: "Archive all chats" / "Unarchive all" in the Archive header is missing
- **Where:** `archive-section.js` has header back; no "archive all" action. `folders.editPeerFolders` in a loop is already used by `archive-section`; add a bulk action with confirm.
- **Proof:** harness extension.

### 2.9 Topics / forums (`forum` flag) — big item, keep as a milestone; a first small step: if the chat has `forum`, say "Topics are not supported yet" instead of drawing the chat as flat. 
- **Where:** store Peer has no `forum` flag? Check; PARITY says `forum` flag is stored.
- **Fix (small):** render a `.forum-note` in the chat header and add `message_thread_id` round-trip so replies in topics do not disappear (currently a topic message has `ReplyTo` with `ForumTopic` — quoteHTML shows "Press to load the original message" that cannot load). At minimum mark topic messages with their topic id.
- **Proof:** Go test `messageForCache` keeps `Msg.ReplyTo.(*tg.MessageReplyHeader).ReplyToTopID`; harness.

### 2.10 Comments on channel posts (`messages.getDiscussionMessage`) — milestone; first small step: when a post has `Replies` (`reply_to` with `comments`?), show a "Comments" button and a count (`Message.Replies` has `Replies` count). Small read-only display.
- **Fix:** store `replies int`, show "N comments" under the post; clicking calls `messages.getDiscussionMessage` to open the linked discussion group (next PR).

### 2.11 Join requests (already merged #258) — check the list refreshes on `updatePendingJoinRequests` live; small follow-up.

---

## 3. Composer & sending

### 3.1 Character counter and 4096 limit
- **Where:** `index.html` `#composer` has no `maxlength`; `SendText` never validates length; Telegram returns `MESSAGE_TOO_LONG` and the whole send fails after upload.
- **Fix:** show "N/4096" counter when > 3800 chars, disable Send at 4096 (or better, offer splitting like tdesktop), and validate in `handleSend` with a clear 400.
- **Proof:** harness `test/ui/test.js` or new `composer-limit.js`; server test.

### 3.2 Send on Ctrl+Enter, send with Enter — already. But paste of multiple images only accepts one ("Paste one image at a time")
- **Where:** `reviewPastedImage` ~7020; `pendingAttachment` is single.
- **Fix (medium):** allow queueing multiple pasted/dropped images and send them as an album (`grouped_id` via `messages.sendMultiMedia`) — also covers album composing (PARITY "Albums: part — composing albums not there"). This is the biggest single gap in the composer.
- **Proof:** harness `test/ui/paste-image.js` extended; Go test for `sendMultiMedia` request.

### 3.3 Drafts are not synced (`messages.saveDraft`) — PARITY §2.
- **Fix:** debounce `saveDraft` to call `messages.saveDraft` (peer, message, reply_to); read `draft` from `getDialogs`/`getPeerDialogs` responses (`Dialog.Draft`) into the local draft store so the other device's draft appears. Small first PR: send-only.
- **Proof:** Go test with fake RPC; harness with stub that records `/api/draft` (new route).

### 3.4 Silent send and scheduled send (`messages.sendMessage` `schedule_date`, `no_webpage`, `silent`)
- **Where:** `SendText` builds `MessagesSendMessageRequest` with only Peer/Message/RandomID/ReplyTo. PARITY §3 lists both as missing.
- **Fix:** a small "Send options" menu on the Send button (long-press / dropdown): "Send without sound" (sets `Silent: true`) and "Schedule…" (`ScheduleDate` picker: 30 min, 1 h, tomorrow, custom; `SendWhenOnline`). Scheduled messages then appear in the chat from `updateNewScheduledMessage`/history with a clock icon and a "Scheduled" count header (needs `store.Message.Scheduled` flag, read from `msg.GetScheduleDate() > 0`?). The simplest first PR: silent send only (one flag `silent` in `/api/send`), then schedule.
- **Proof:** Go test for request flags; harness `test/ui/send.js` variant "silent" (stub already accepts SEND_MODE).

### 3.5 Message effects (`setEffect`, e.g. 🔥, 🎉) for text messages — missing.
- **Small first step:** none needed until the server supports it; a picker adds the effect only if an account sends it; skip for now or add "Send with effect" later.

### 3.6 Sticker picker, GIF picker, sticker suggestions
- **Where:** PARITY §3 "Emoji and sticker picker: part". Only emoji picker exists.
- **Fix (big):** `messages.getStickerSet` / `messages.getFeaturedStickers` / `messages.getInlineBotResults` (inline bots for GIFs). Small first PR: a "Stickers" tab in the emoji pop reading `messages.getStickerSet` of installed packs? Simpler: `messages.getSavedGifs` + `messages.getStickerSet` on `tg.MessagesGetStickerSet` (used already in `links.go` `MessagesGetStickerSet` for install). Next step: picker.

### 3.7 Voice message recording and round video messages — PARITY §3 says no recorder.
- **Fix (big):** MediaRecorder → `messages.sendMedia` with `DocumentAttributeAudio{voice:true}`. Milestone; skip for tiny PRs.

### 3.8 Forward as copy / "Forward without author" — small.
- Add `forward` option "Hide sender name"? That is a different API (resend) — skip.

### 3.9 "Reply in another chat" (Telegram Desktop) — skip.

### 3.10 Emoji autocomplete `:smile:` and `@username`/`/command` autocomplete in composer
- **Where:** composer only sends `/start` links.
- **Fix (small):** when the composer text begins with `/`, show a hint of bot commands from `bot.Intro` (`commands` list already parsed in `bot_intro.go`); `@` opens member/username search from cached peers. Nice to have.

### 3.11 Typing indicator is sent on input — verify it is also sent when editing? fine.

---

## 4. Media

### 4.1 Photo viewer has no zoom/pan (PR #278 "viewer-zoom" is open — skip, covered)
### 4.2 "Open with" / "Save as" for all media types: PARITY §4 says no open-with.
- **Fix (small):** shell export already supports save (`nativeexport`); add "Open in default app" using the shell's `openExternal` on a temp file path (requires a new shell bridge command; medium).
### 4.3 Auto-download rules — missing; a small first step: a Settings → Downloads toggle "Download photos automatically in this chat" per-peer (local only), or "Auto-download photos up to 1 MB" — medium.
### 4.4 Streaming while downloading — big; skip.
### 4.5 GIF/video playback speed, play/pause controls on round videos — small: round (video message) has no pause button on tap; check `videoSurface` — add click-to-pause for round/video messages like tdesktop (currently video controls already native?).
### 4.6 Image "as file" re-send / copy image to clipboard — small: "Copy image" via `navigator.clipboard.write([new ClipboardItem])` for photos in the viewer.
### 4.7 Documents in chat show no file size/extension on mobile width? Already.

---

## 5. Navigation & chat list

### 5.1 Server-side global search (`messages.search` with `InputPeerEmpty`) — missing; BIG. Small first step: search in *all cached chats* is already FTS; add filter "From this person" and date bounds in SQL (PARITY §8). Small PR: pass `from` and `after/before` to `SearchPeer` SQL.
### 5.2 Unread counter on the chat-list header is missing a "mentions" badge styling? Check.
### 5.3 Pinned chats reorder / drag — skip.
### 5.4 "Mark all chats read" exists; "Read all in folder" exists via tab. ok.
### 5.5 "New group" / "New channel" creation — missing. `messages.createChat` / `channels.createChannel`. Small first step: "New group" with member picker from contacts; medium.
### 5.6 Contacts list screen / "New message" picker — draft picker exists as forward picker; `contacts.getContacts` for a Contacts page — medium.
### 5.7 Account switcher shows device name only; fine.
### 5.8 Quick share / "Saved Messages" shortcut is there?
### 5.9 Swipe right on a chat row = mark read/pin? tdesktop only archive swipe; fine.
### 5.10 Chat preview hover: bounded by CSS not asserted; minor.

---

## 6. Settings & local customisation (AyuGram/Kotatogram-style, local-only, in scope per BEST-OF)

### 6.1 Streamer mode (blur names, numbers, avatars) — planned §9.2
- **Fix:** a `body.streamer` CSS class toggling blur on `.sender`, `.row-name`, `.avatar`, numbers; Settings switch; persisted per profile. Small PR; harness `test/ui/streamer-mode.js`.
### 6.2 Message shot — render one message to PNG via `html2canvas`-free approach: draw with `<canvas>`? Could do using the existing `messageMarkup` rendered in a hidden node and `foreignObject` SVG → canvas; local only. Medium.
### 6.3 Wide messages — already done ("done").
### 6.4 Font family / size / density — "Mono font / font customisation part (themes done)"; add a Settings "Font" select (system/mono) and size slider (12–18 px) via CSS var `--font-scale` on `#app`. Small PR; harness checks persistence + RTL.
### 6.5 "Show peer ID in profile" — planned; add id + access hash line in `peer-profile` (local display).
### 6.6 Application icon picker — Windows-only shell task; skip in web.
### 6.7 Context menu customisation — toggle which actions appear in `messageMenuActions`; store list in localStorage; medium.
### 6.8 Colourful replies removal / similar-channels removal / folder counter removal / "All chats" tab removal — four tiny CSS/local toggles. Each a small PR or one PR "local toggles".
### 6.9 Similar channels block: does `peer_profile.go` fetch `channels.getChannelRecommendations`? Check; if shown, add toggle.
### 6.10 Read-all button: exists (mark-all-read). ok.
### 6.11 "Jump to beginning" — load the very first message: currently `loadOlder` until empty; add a "Jump to first" in the search context or chat menu that loops `loadOlder` pages to the start (cap). Small PR.
### 6.12 Inline button callback data raw view — developer-only; skip.
### 6.13 Message field configuration (composer size) — small CSS/local.
### 6.14 "Custom edited/deleted marks" — change `Edited`/`deleted` labels per profile; tiny.

---

## 7. Bugs / consistency items found in code

1. **`handleSend` does not validate message length** → sends fail late (`MESSAGE_TOO_LONG`). Validate `len([]rune(text))` (Telegram counts UTF-16? Actually Telegram counts UTF-8 length? tdesktop uses UTF-16 units) ≤ 4096 client- and server-side.
2. **Silent fail of `deleteMessage` when target is not in `state.messages`** (e.g. selection across a window) — `deleteMessage` looks up `state.messages.find`, ok, but `selection` delete path uses `state.messages.filter`, fine.
3. **`messageMenuActions` edit only for text with `m.media_kind` empty — captions can be edited in Telegram Desktop.** `EditMessage` core also refuses media captions (`!m.media_kind` check in UI; core `editMessage` requires `original.Out && TTL==0` but not empty media — it checks `original.Deleted || !original.Out || original.TTL > 0` only). So **editing a caption is blocked by UI only** — small fix: allow `edit` when `m.text` non-empty and `media_kind` is photo/video/file/sticker (caption); core `editMessage` sends `SetMessage(text)` + should keep media; verify Telegram keeps the media caption on `messages.editMessage` with message text only (yes, caption is the message text). Small PR.
4. **Copy text uses raw `m.text` including entity text but hides the fact that spoilers are copied** — Telegram Desktop copies spoiler text; fine.
5. **`previewPrefix` for channels returns '' (no "You:")** — fine.
6. **`selectableMessage`** excludes service/pending etc.; check selection includes deleted-kept rows (should selectable? probably not).
7. **Time formatting**: `rowTime` and `bubbleTime` use `dateLocale()` with `LANG`; in Arabic, times use Latin digits (intended). ok.
8. **`openPeer` unread jump** for `unread_mark` chats with `read_inbox == top_message` → no jump (floor < top false) → opens at bottom and marks read? With `unread_mark` (manual unread mark) and no unread count, opening a chat at bottom will post /api/read and clear the manual mark — Telegram Desktop keeps the mark until you *scroll to bottom* (already). ok.
9. **`quoteHTML` for reply to a message not in cache** shows "Press to load the original message" and `jumpToQuote` falls back to load history around; ok.
10. **Service message from a deleted/unknown peer** — fine.
11. **`media_kind === 'page'` with `pending` preview** never re-renders when the preview arrives (the message edit arrives via `updateEditMessage`?); fine.
12. **`MessageMediaStory` / `MessageMediaGiveaway` / `MessageMediaInvoice` / `MessageMediaGame`** fall to `"unsupported"` card "Uno cannot show this kind of message yet." Small first step: name them in the unsupported card ("A story", "A giveaway", "An invoice", "A game score") instead of the generic sentence — one map in `unsupportedMediaHTML` + labels.
13. **`MessageEntityDiffReplace` / `diffreplace` entity renders as `<span class="diff-replace">` with no styling** — release 0.1.68 notes "One entity type renders as a span with no styling, the diff-replace". Add CSS for `.diff-replace` (strikethrough old + underline new using nested spans) — tiny PR + harness `entity-types.js`.
14. **`MessageEntityFormattedDate` renders `<time>` with ISO datetime but no visible formatted text change** — it keeps the text; fine.
15. **`WebPagePreview` images are not drawn** — closed by the link-preview card: the picture travels in the page's own `media_json` (the same photo fields a photo message carries) and is fetched through `/api/media-b64`, with the band laid out before the bytes arrive. `test/ui/link-preview.js`. The description line needs `MediaInfo.Description` from the core (`mediaFromTG`), which is the builder's half.
16. **`unsupported` geo/contact/poll branch no longer exists** (fixed earlier) — ok.
17. **Poll hidden results (#264)** — open issue; `PollInfo` lacks `ResultsHidden` (`poll.HideResultsUntilClose`? in gotd: `HideResultsUntilClose` field on Poll? earlier we saw `HideResultsUntilClose bool` in `tl_poll_gen.go`). Actually gotd `Poll` has `HideResultsUntilClose`; `pollInfoFromTG` does not copy it, `PollResultsInfo` absent/null when hidden? Fix: copy `HideResultsUntilClose` → `results_hidden`, and in `pollCardHTML` show "Results are hidden until the poll closes" and hide counts/bars, instead of "0 votes". Small PR, closes #264.
18. **`internal/tg` `DeleteMessages` for channel with revoke=false deletes nothing locally?** Look at `deleteMessages`: for channel, `if revoke { ChannelsDeleteMessages }` else nothing; then `for ids { _ = m.st.DeleteMessage(peerKey, id) }` — so "delete for me" in a channel *is* a local hide (comment says). ok — but does Telegram sync that hide? No; tdesktop keeps local. good.
19. **`MarkRead` with Ghost.HideRead does local only** — ok by design.
20. **`messageMenuVideoSave` requires bridge** — fine.
21. **`editMessage` does not carry the previous `entities`** — when editing a formatted message from the composer (plain text), Telegram clears formatting; expected.
22. **No "Cancel edit" button keyboard** — Esc exists? check; ok.
23. **`test/ui/message-context-menu.js` asserts `copy` is NOT in menu** with comment "no right-click copy without Telegram protection data" — the new copy feature (1.1) must update this assertion intentionally.

---

## 8. Explicitly NOT proposed (server-visible lies forbidden by API ToS §1.4, per `docs/PARITY.md` §9.1)

Ghost mode extensions (read-on-interact, stories ghost), TTL resurrection, screenshot in secret chats, `noforwards` bypass, forwarding from restricted channels, local premium upgrade, AyuSync server. Also out of scope for tiny PRs: calls (tgcalls), stories, topics-as-full-feature, proxy settings (gotd supports; medium UI), QR-code login (medium), change phone / delete account (risky, needs care), passkeys.

---

## 9. Suggested PR order (small → medium), each its own branch from latest main

1. `fix/edit-caption-and-message-length` — allow editing media captions; client+server 4096 char validation and counter (3.1, bug 3).
2. `feat/message-menu-copy-delete` — Copy text / Copy link / Delete in the right-click menu (1.1, 1.2, 1.4) + update `message-context-menu.js`.
3. `fix/poll-hidden-results` — closes #264 (7.17).
4. `feat/service-message-labels-time` — new service labels, icons, timestamps on service rows (1.7).
5. `feat/replies-meta` — comments count under posts (2.10 read-only part). Channel views are done (1.8).
6. `feat/diff-replace-style` — CSS + harness for `diffreplace` entity (7.13).
7. `feat/unsupported-kind-names` — name story/giveaway/invoice/game in unsupported card (7.12).
8. `feat/leave-clears-history` — leaving a channel clears local history (2.2).
9. `feat/silent-send` — send-without-sound option (3.4 first step).
10. `feat/pinned-message-banner` — pin/unpin message + banner (1.5).
11. `feat/forwarded-from` — forwarded attribution (1.6) — check draft PR #235 first.
12. `feat/local-toggles` — streamer mode, font size/family, show-peer-id, hide colourful replies, hide folder counters, hide All tab (6.1, 6.4, 6.5, 6.8).
13. `feat/peer-members` — member list (2.1).
14. `feat/block-and-contact-actions` — block/unblock/report/add contact (2.3, 2.4).
15. `feat/draft-sync` — `messages.saveDraft` (3.3).
16. `feat/scheduled-send` — schedule messages (3.4 second step).
17. `feat/album-compose` — multi-image paste/drop → `sendMultiMedia` album (3.2).
18. `feat/search-from-date-filters` — sender/date in cached search SQL (5.1 small step).
19. `feat/channel-invite-link` — export/copy invite link (2.5a).
20. `feat/comments-button` — discussion message open (2.10 second step).

Each PR: rebase on `origin/main` before push, run `go test ./internal/...`, its Go test, its harness plus the neighbours in `test/ui/run-all.sh`, open PR, post HANDOFF comment in the agreed format; never merge, never push to main, never force-push.
