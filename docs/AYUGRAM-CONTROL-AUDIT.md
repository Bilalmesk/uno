# AyuGram Desktop control-by-control audit

Owner request: 2026-12-25 08:50 UTC (#711). **First substantial pass**, a living backlog rather than a finished parity claim. Compare [official AyuGram Desktop v7.2.9](https://github.com/AyuGram/AyuGramDesktop/releases/tag/v7.2.9) at [d4b7546e](https://github.com/AyuGram/AyuGramDesktop/tree/d4b7546e77f93ac4c9bb53a3fcf7e9ffbbecf1b5) against [Uno be566bc3](https://github.com/Bilalmesk/uno/tree/be566bc3bcaeb5b4b69e7ffff34cd0f1b99ad83b). Upstream paths in tables are relative to `Telegram/SourceFiles/` at that exact release; abbreviated `settings_*.cpp` and `ayu_settings.h` refer to the AyuGram settings sources under `ayu/ui/settings/` and `ayu/`. Uno shorthand `app.js`, `app.css`, `index.html`, `shared-media.js`, `tray-menu.html` means `web/static/`; `tg/`, `store/`, and `server/` mean `internal/`; named JS harnesses mean `test/ui/`. Exact links to both pinned trees are above. References: [AyuGram features](https://docs.ayugram.one/desktop/features/), [release history](https://github.com/AyuGram/AyuGramDesktop/releases), [Telegram API terms](https://core.telegram.org/api/terms). Inspect behavior, implement independently in Uno's visual language; not a code transplant.

**Evidence legend**: P = present in source (not necessarily installed/live proven), PART = partial, M = missing from inspected paths, DEF = demonstrated/source-confirmed defect, HOLD = existing verification/safety gate, NA = not applicable or deliberately excluded, U = unverified. Source observations are not real-account incident claims. Baseline [build 51754960202](https://github.com/Bilalmesk/uno/actions/runs/51754960202) completed 25 success / 5 intended skip; [job 159996381766](https://github.com/Bilalmesk/uno/actions/runs/51754960202/job/159996381766) exercised 38 Settings controls, preview, Stories and notifications; [job 159996381694](https://github.com/Bilalmesk/uno/actions/runs/51754960202/job/159996381694) Settings search. This is synthetic interface evidence, not installed 125% DPI or live Telegram.

**Priority and ownership (proposed; confirm in issues):** correctness #712, #713/#714, #715, #716 first. Dot: chat/composer and existing UI issues #623/#624/#422; Builder: Settings, folder/Appearance, media/Vault under #415/#419/#403/#424; dot33: disjoint proofs/backends and this inventory. Existing #632/#708 broadcast-rights metadata, #707/#601 retention, #687 calls and #503 release gate retain their owners and independent checks. Keep one writer per overlapping file; do not create redundant issues. Use existing issue links and scope before edits. Each row has a small acceptance goal; further implementation details belong in its scoped PR. No account switch, real profile or release as part of this audit.

## Confirmed defects and immediate follow-ups

| ID | State | Control | AyuGram evidence (relative path) | Uno evidence (relative path) | Acceptance / next step |
|---|---|---|---|---|---|
| D01 | DEF | Delayed reaction response | history/view/history_view_context_menu.cpp:853–938 | app.js:2971–2995 | Held response channel A id17 corrupts channel B id17 (exact extracted JS); #712. Same account/peer/chat generation, live authoritative counts, stale errors and reverse toggle order. |
| D02 | DEF | Allowed shared media excluded | info/media/info_media_widget.cpp:51–70 | shared-media.js:27–29; store/protection.go:28–58 | Actual wire allowed is a string, not false; #713/#714. Positive allowed and protected/unknown/malformed/legacy negative, lazy reads and EN/AR. |
| D03 | DEF | 64-bit sticker identifiers | ayu/ui/settings/settings_chats.cpp:42–123 | tg/stickers.go:45–51; server/server.go:1859–1869; app.js:6344–6363 | Adjacent positive int64 collapse in JS; #715 canonical decimal strings, exact stub send and artwork, malformed and account switch. |
| D04 | DEF | Deferred sticker artwork | settings_chats.cpp:42–123 | app.js:6290–6308; server/server.go:1898–1924 | Retry only explicitly deferred under response budget; #716. Permanent errors and missing/malformed must not spin. Cancel stale pack requests. |
| D05 | PART | Kept/deleted/pending action eligibility | history/view/history_view_context_menu.cpp:853–938 | app.js:4550–4593,4654–4660,10486–10495,20326–20342 | Hover actions drawn without same menu guards. Test real per-status capabilities; kept ordinary local details/forget only, pending retry/cancel only, no server mutation for deleted/expired. |
| D06 | PART | Earliest message jump | ayu/ui/context_menu/context_menu.cpp:327–408 | app.js:11935–11991; tg/history_oldest.go:23–108 | Merged #706 strict backend not yet wired: bounded discovery + oldest_refill=1, exact verified ID, no read marker or cached certification #415. |
| D07 | DEF | Inconsistent jump button threshold | navigation controls | app.js:20375–20394,12039 | Existing #624: separate visible scroll edge and loading thresholds only if semantics justify; actual 120/160/200 behavior and short viewport. |
| D08 | DEF | Photo timestamp position | history/view/history_view_context_menu.cpp | app.js photo bubble; #623 | Existing #623: consistent position for none/short/long caption, narrow Arabic, Cinema portrait, accessible clock. |
| D09 | PART | Posting rights change while composing | Telegram updateChannel ordered metadata | tg/data.go; tg/manager.go:499–519; #632/#708 | Metadata-only grant→draft→revoke, no send/lost draft; bundled exact full update, same run scope; forbidden dropped from gotd entity map, no guessed deny/grant. |
| D10 | HOLD | Early retention atomic failure | ayu/ui/context_menu/context_menu.cpp:250–324 | #707/#601 data.go, store/stand_in_removals.go | Preserve existing exact marker/atomic rollback, TTL exclusions, no broadening retention; independent fault proof and review. |

## Settings and appearance

| ID | State | Control | AyuGram evidence (relative path) | Uno evidence (relative path) | Acceptance / next step |
|---|---|---|---|---|---|
| S01 | PART | Control-level Settings search | ayu/ui/settings/ayu_builder.cpp; settings_ayu.cpp | app.js:14969–15022 | Search returns sections; exact stable control/keyword result, Enter focuses visible setting, EN/AR/pending capability. |
| S02 | P | Theme picker and live preview | ayu/ui/settings/settings_appearance.cpp | index.html:595–608; appearance-preview.js | 11 actual themes, preserve saved default, check all themes; docs stale. |
| S03 | M | Avatar rounding | settings_appearance.cpp:84–174 | index.html:595–654 | Per-profile bounded preview, mixed Latin/Arabic, images/initials. |
| S04 | M | Global surface radius | settings_appearance.cpp:176–184 | app.css, appearance controls | Bound radius without rounding focus rings or breaking nested clipping. |
| S05 | M | Bubble radius preference | settings_chats.cpp:232–267 | app.css grouped bubbles | Preview grouped chains/RTL/captions, no layout jump. |
| S06 | PART | Unified toggle styling | settings_appearance.cpp | index.html:552–844 | Existing checkboxes; consistent focus/disabled/reduced motion; no keyboard loss. |
| S07 | M | App icon selector | settings_appearance.cpp:53–81 | shell tray/window/install | Windows window/tray/taskbar/shortcut icon opt-in, recovery default; native test. |
| S08 | M | Hide app badge | settings_appearance.cpp:235–273 | shell tray + local unread | Visibility only, account state unchanged. |
| S09 | M | Hide folder counters | settings_appearance.cpp:235–244 | app.js:2505–2519 | Existing counts actual; local opt-in hides visual only, ARIA truthful #415. |
| S10 | M | Hide All Chats | settings_appearance.cpp:245–251 | app.js:2417–2432 | Reversible choice only with useful other navigation, retain Archive/Saved access #415. |
| S11 | PART | Vertical/horizontal folder placement | window/window_filters_menu.cpp:546–551 | app.js:20745–20761 | Expanded and compact proved 96 DPI; horizontal key removed; #415/#503 single tree and installed high-DPI. |
| S12 | M | Hide Premium decorations | settings_appearance.cpp | app.js profile/chat badges | Local cosmetic display only, no service capability override. |
| S13 | PART | Fonts and font size | settings_appearance.cpp | index.html:638–654; app.js:20715–20745 | Two fonts/system and 13–18px; distinct code font safe available families, Arabic fallback. |
| S14 | PART | Bubble width multiplier | settings_chats.cpp:246–287 | app.js:20689–20704; app.css:1216–1218 | Binary wide; bounded slider if wanted, 380px and 1366px no overflow. |
| S15 | NA | Disable custom backgrounds | settings_appearance.cpp | No complete custom-chat background path inspected | Do not add dead toggle; revisit only with actual background implementation. |
| S16 | M | Drawer item customization | settings_appearance.cpp:279–371 | index.html:138–160,994–1012 | Independent command menu only functioning actions; hide/reorder while core settings/account recoverable. |
| S17 | M | Quick day/night switch | settings_appearance.cpp:279–371 | theme selector | Switch between explicit previously chosen light/dark; persist per profile. |
| S18 | P | Saved Messages shortcut | window/window_main_menu.cpp:763–799 | app.js:3547–3553,6898–6907 | Existing first-class route; configurable duplicate-free entry #418. |
| S19 | M | Tray/Drawer privacy shortcut | settings_appearance.cpp:257–273 | tray-menu.html | Status/link to privacy settings; never turn on hidden receipt behavior silently. |
| S20 | P | Tray lifecycle menu | settings_appearance.cpp:257–273 | shell/src/main.rs:1778–1796; tray-menu.html | Open/ask/keep/quit; #695 native visible proof distinct. |
| S21 | M | Editable keyboard shortcuts | settings/sections/settings_shortcuts.cpp:43–132,420–470 | index.html:827–844 | Current fixed docs; conflict recording, reset, modal/IME safety, exact context. |
| S22 | M | Launch at sign-in | general settings | index.html:687–690 | Explicitly soon; opt-in Windows upgrade/uninstall and off default. |
| S23 | M | Reset Appearance only | settings_appearance.cpp | Appearance panel | Preview confirmation resets appearance only, preserve accounts/drafts/Vault/download paths. |
| S24 | PART | Horizontal layout and density | window/window_filters_menu.cpp:546 | app.js:20750–20754; #415/#503 | Profile-persisted density, resize and motion; exact native geometry at owner layouts. |

## Message, menu and composition controls

| ID | State | Control | AyuGram evidence (relative path) | Uno evidence (relative path) | Acceptance / next step |
|---|---|---|---|---|---|
| C01 | M | Installed-only emoji/sticker filter | settings_chats.cpp:42–123 | app.js:6232–6380 | No fake entitlement; show only actual available packs. |
| C02 | M | Recent sticker limit | settings_chats.cpp:42–123 | sticker picker | Bound local per-profile list and restart, no unlimited storage. |
| C03 | M | Reaction visibility by chat type | settings_chats.cpp:42–123 | app.js:2930–2967 | Local display only; accessibility and underlying reaction count intact. |
| C04 | PART | Channel bottom Hide/Mute/Discuss | settings_chats.cpp:42–123 | #632/#708; dialog actions | Permission-aware states and actual linked discussion, no unsupported composer. |
| C05 | PART | Quick admin controls | settings_chats.cpp:42–123 | app.js:4194–4213,7086–7097 | Use exact verified permission and target; no local bypass. |
| C06 | NA | Disable greeting sticker | settings_chats.cpp:42–123 | No greeting flow verified | Only option with real greeting action; do not create inert preference. |
| C07 | M | Deleted/edited mark choice | settings_chats.cpp:152–221 | app.js:8979–8998 | Icon/text styling, accessible mandatory state, contrast; no concealment of edited/deleted state. |
| C08 | M | Semi-transparent kept messages | settings_chats.cpp:152–221 | app.js:8979–8998 | Optional contrast-safe, never enable retention. |
| C09 | M | Message tails toggle | settings_chats.cpp:152–221 | app.css grouped message tails | Display-only grouped text/photo/sticker cases and RTL. |
| C10 | M | Hide quick-share hover action | settings_chats.cpp:152–221 | app.js:10486–10495 | Keep eligible explicit action accessible in More. |
| C11 | PART | Simplified quote appearance | settings_chats.cpp:152–221 | app.js:8701–8714,9117–9133; #689 merged | Existing revisions and quotes; alternative style only with distinct value, exact quote identity. |
| C12 | M | Custom context-menu visibility | settings_chats.cpp:294–369 | app.js:4550–4593 | Individual local eligible items, keyboard alternative to modifier-only, no permission override #419. |
| C13 | M | Composer tool visibility | settings_chats.cpp:374–443 | app.js:12578–12625 | Only actual attach/emoji/bot actions, essential access fallback, no voice/call reactivation. |
| C14 | M | Hover vs click pickers | settings_chats.cpp:374–443 | app.js:19925–20065 | Click/hover preference with keyboard/focus, no accidental send. |
| C15 | M | Optional timestamp seconds | settings_general.cpp; settings_chats.cpp | app.js:1186–1191 | Per-profile formatter; same stored timestamp, EN/AR 12/24h. |
| C16 | PART | Message details | ayu/ui/context_menu/context_menu.cpp:573–781 | app.js:4711–4742; message-details.js | Structured accessible rows, exact ID/date/seconds, copy allowed metadata only; no author guessed from pack id. |
| C17 | M | Sender-specific message search from row | ayu/ui/context_menu/context_menu.cpp:544–569 | app.js:4550–4593; search filters | Exact existing peer/sender, bounded results, no broad cache completeness claim #430. |
| C18 | M | Repeat to draft | ayu/ui/context_menu/context_menu.cpp:784–902 | app.js:4550–4593 | Explicit reviewable draft only; no automatic send, no protected or expired transfer. |
| C19 | PART | Selected-text quotation | history/view/history_view_context_menu.cpp:853–938 | app.js:9883–9894 | Exact UTF-16 source/version/peer, quote selection and cancellation. |
| C20 | PART | Shift contiguous selection | history/view/history_view_context_menu.cpp:1270–1346 | app.js:3126 | Current Shift refused; select only visible ordinary eligible rows; keyboard and bounded size. |
| C21 | PART | Selected text copy | history/view/history_view_context_menu.cpp:1837–1943 | app.js:4921–4923 | Existing whole message copy; preserve verified permission and selected text offsets. |
| C22 | PART | Report specific message / block sender | history/view/history_view_context_menu.cpp:1270–1346 | app.js:7075–7229 | Profile block/report present; distinct exact message report consent and scope. |
| C23 | PART | Pins and local banner collapse | window/window_peer_menu.cpp:4130–4281 | app.js:4598–4651; tg/pinned.go:149–198 | Existing pin correctness improved; bounded collection/hide local; exact mass-action review #539. |
| C24 | P | Rich text controls | history/view/history_view_context_menu.cpp:1837–1943 | app.js:6509,19972–20010 | Eight formats current, fixed shortcuts four; add external link validation and editor shortcuts if needed. |
| C25 | M | Enter/Ctrl+Enter send preference | composer behavior | app.js:19925–20011 | Per-profile, IME/newline/focus and delayed send scope. |
| C26 | PART | Scheduled message viewer/editor | history/view/history_view_context_menu.cpp:681–763 | app.js:5111–5195 | Read-only queue exists; real schedule create/edit/cancel/send-now with explicit zone and idempotency, no ghost workaround. |
| C27 | PART | Bot commands and keyboards | settings_chats.cpp:374–443 | app.js:10257–10322,12105–12236 | Start/callback/URL exist; #422 exact keyboard/menu states, scoped bot and no raw secret logs. |
| C28 | M | Sticker/GIF confirmation preview | ayu_settings.h:345–348 | app.js:6326–6370 | Optional review before actual send, cancel no RPC and focus return; #715 first. |
| C29 | HOLD | Voice/round-video recording confirmation | ayu_settings.h:345–348 | voice recording hold | Normal voice disabled until destination/device proof; no UI checkbox bypass. |
| C30 | PART | Service message clock and labels | release v6.7.8; service view | service-labels.js; app.js service labels | Existing service row, optional seconds and readable state with no false event. |

## Media and transfer controls

| ID | State | Control | AyuGram evidence (relative path) | Uno evidence (relative path) | Acceptance / next step |
|---|---|---|---|---|---|
| M01 | PART | Shared media category tabs | info/media/info_media_widget.cpp:51–70,167–189 | shared-media.js:58–84,186–187 | Photos+video, Files+audio, Links; separate GIF, video, voice, audio, round, polls; truthful newest 80 loaded until bounded server pages exist. |
| M02 | M | Shared gallery calendar/grid zoom | info/media/info_media_widget.cpp:167–189 | shared-media.js | Only after exact peer pagination; no read receipt or whole catalogue scan. |
| M03 | P | Photo fitted zoom/pan/preview/retry | media/view/media_view_overlay_widget.cpp:2228–2414 | app.js:17720–18159; viewer-zoom.js | Verify preview then sharpen, protected/expiry and exact source; #398. |
| M04 | PART | Viewer go-to-original/metadata/menu | media/view/media_view_overlay_widget.cpp:2228–2414 | app.js:18089–18159 | Save/Close present; exact source jump and sender/date/caption; safe menu only. |
| M05 | PART | Viewer save/copy/show folder | media/view/media_view_overlay_widget.cpp:2228–2414 | native export; #417/#426 | Only verified exports, preserve original pixels, no auto-launch, actual native clipboard/file. |
| M06 | P | Video controls speed/seek/buffer/mute/volume/fullscreen | media/view/media_view_playback_controls.cpp:43–117 | index.html:1165–1191; app.js:7479–7834 | Actual custom player; clarify waiting/buffering progress #424, no fake playback quality. |
| M07 | M | Picture-in-picture, chapter marker, quality selector | media/view/media_view_playback_controls.cpp:337–383 | video player | Only supported actual PiP and verified stream alternatives; timestamp chapters truthful. |
| M08 | PART | Audio player speed/volume/repeat/queue | media/player/media_player_widget.cpp:55–98,570–612 | app.js:8092–8138 | Play/scrub/elapsed present; add volume/speed then opt-in previous/next/repeat/order safely, no background fetch. |
| M09 | PART | GIF pause/speed, round video | media view controls | gif-controls.js; round-seek.js | Received controls present; GIF picker missing, recording held. |
| M10 | PART | Sticker pack management | settings_chats.cpp:42–123 | app.js:6232–6380 | Installed picker present; exact IDs and deferred art first, then favorites/recent/manage. |
| M11 | PART | Document download/open | media/view/media_view_overlay_widget.cpp:2228–2414 | existing #426 | Explicit save/open saved location, progress cancel, not execute arbitrary file. |
| M12 | PART | Stream while downloading | media playback | existing #424 | Range positive/straddle/failed byte boundaries; no truncated success, actual first frame. |
| M13 | M | Auto-download/autoplay rule matrix | boxes/auto_download_box.cpp:226–361 | index.html:754–771; app.js:1326–1471 | Opt-in per profile/peer/type, hard byte limits and cancellation, no protected/expired downloads. |
| M14 | PART | Multi-file review and reorder | boxes/send_files_box.cpp:143–198,473,585–613,795–830 | app.js:13037–13041,13133–13166 | Current single review; bounded queue stable IDs, keyboard reorder, remove/cancel exact item before upload #413. |
| M15 | PART | Album composition and captions | boxes/send_files_box.cpp:795–830,1012–1082,1278 | app.js:13258–13330 | Grouped vs separate, rename preview, per-item caption/spoiler/above-below if actual support; exact confirmed target. |
| M16 | M | Message shot preview options | ayu/ui/boxes/message_shot_box.cpp:244–416 | No Uno shot UI inspected | Explicit selection, default redactions, options time/theme/reactions, protected/unknown/TTL deny, no hidden spoilers or cloud upload. |
| M17 | M | Explicit message translation | ayu/features/translator/ayu_translator.cpp:26–33 | UI localization only | Selected explicit translation; prefer local/Telegram, disclose external provider and require choice, no protected text export. |
| M18 | NA | macOS force-click/haptics | Ayu macOS media feature | Windows Uno | Not a Windows blocker; use accessible hover/click preview. |
| M19 | P | Uno Vault Studio unique controls | not ordinary Ayu gallery parity | existing #403/#492/#615 | #492 exact document group, verified matches, path/account/claim safety; keep unique design. |

## Navigation, profile, search and account

| ID | State | Control | AyuGram evidence (relative path) | Uno evidence (relative path) | Acceptance / next step |
|---|---|---|---|---|---|
| N01 | M | Folder reorder | window/window_filters_menu.cpp:461–473,827+ | tg/folders.go:107–176 | Exact server order, preserve Premium restrictions, failed action leaves previous. |
| N02 | PART | Folder rename/editor | boxes/filters/edit_filter_box.cpp:570–792 | app.js:2781–2803 | Open/Preview/Icon/Settings now; include/exclude/pins exact reviewed diff #415. |
| N03 | PART | Custom folder-specific pins | boxes/filters/edit_filter_box.cpp | app.js:4194–4213 | Read existing pins, add exact scoped action only after verified protocol. |
| N04 | M | Folder color/tag | boxes/filters/edit_filter_box.cpp:822–977 | folder icon palette | Distinct color/tag optional, contrast and no silent server edits. |
| N05 | PART | Folder context mark read | window/window_filters_menu.cpp:791–798 | current tab mark read | Reuse exact tab boundary, never account-wide implicit clear #294. |
| N06 | M | Remove folder | window/window_filters_menu.cpp:800–807 | app.js:2781–2803 | Explicit confirmation; shared folder remove not leave chats automatically. |
| N07 | PART | Folder link creation/manage | boxes/filters/edit_filter_box.cpp:1013–1095 | app.js:16704–16768 | Preview/import present; separate exact link management and permission. |
| N08 | M | Favorite rail shortcut | window/window_filters_menu.cpp:485–537 | folder rail | Explicit local selected chat, scope/account and stable order. |
| N09 | PART | Configurable row quick action | dialogs/dialogs_quick_action.cpp:102–155,236–256 | app.js:4194–4213 | Mute/pin/read/archive exist; optional gesture, no accidental read. |
| N10 | PART | Archive collapse/menu | window/window_peer_menu.cpp:2052–2096 | app.js:3525–3533 | Archive + Back present; reversible visibility. |
| N11 | M | Separate chat window | window/window_peer_menu.cpp:749–803 | single shell chat | New architecture, exact account/window/draft ownership; after core redesign. |
| N12 | PART | Global search pagination | dialogs/dialogs_search_posts.cpp:181–238 | tg/globalsearch.go:38–40,112–196 | One page 20; Load more exact cursor/dedup/cancel, no stalled loop. |
| N13 | P | Public directory search | Telegram peer search | tg/search.go:37–39,152–239; app.js:13844–13946 | Bounded names/usernames, no private/unjoined message search; #430. |
| N14 | PART | Server sender selection | dialogs/dialogs_search_from_controllers.cpp:20–77 | app.js:13529–13585 | Cached hits only; exact sender filter bounded query. |
| N15 | PART | Date/range and media search | dialogs/dialogs_widget.cpp:731–737 | app.js:13587–13695 | Relative chips cached; storage-pushed filters and explicit date range. |
| N16 | U | Public post-text search | dialogs/dialogs_search_posts.cpp:181–238,323–327 | Not same as directory | Separate API eligibility/rate/cost; no silent Stars payment. |
| N17 | M | QR login | intro/intro_qr.cpp:455–506 | docs/PARITY.md:19 | Exact token expiry/DC migration/cancel; never log/share token. |
| N18 | P | Account switcher/session list | window/window_main_menu.cpp:635–666 | app.js:20847–20987,14671–14818 | Selected account only; other-account badge last-known if displayed, no implicit background sessions. |
| N19 | PART | My username editing | profile settings | tg/my_profile.go:32–43,182–218 | Name/bio present; validated username availability/exact account. |
| N20 | P | Peer ID optional display | settings_general.cpp:118–149 | app.js:7049–7060 | Numeric ID present; explicit copy & documented alternate representation if exact; never expose access hash. |
| N21 | NA | Registration lookup bots | ayu/utils/telegram_helpers.cpp:1298–1318,1390–1477 | No authoritative date | Don't transmit user IDs to third-party bot or infer registration; show unknown. |
| N22 | M | Joined/created date | ayu/utils/telegram_helpers.cpp:1482–1522 | peer profile | Use only confirmed server fields and semantics, distinguish joined vs creation. |
| N23 | PART | Profile extras | info/profile/info_profile_actions.cpp:343–663,973,1783,2057 | tg/peer_profile.go:19–42,80–106 | Birthday/multiple usernames/personal channel/business hours only if server supplied; privacy. |
| N24 | PART | Copy username/public link/ID | info/profile/info_profile_values.cpp:196–312 | app.js:4206,4266–4269,7030–7060 | Menu copy exists, named profile buttons with exact scoped data. |
| N25 | PART | Contact edit/share/delete | info/profile/info_profile_actions.cpp:2488,3073–3252 | app.js:7086–7097 | Block/report/add present; review exact contact changes. |
| N26 | PART | Member roster search/paging | boxes/peers/edit_participants_box.cpp:1486–1491 | tg/peer_members.go:16–42,52–78,105–132; app.js:5280–5311 | 200 recent page; local filter with truthful loaded count, then scoped server pagination. |
| N27 | M | Open member profile | boxes/peers/edit_participants_box.cpp:1486–1491 | app.js:5280–5311 | Roster projection not cached; verified exact live identity, no invented access hash. |
| N28 | M | Promote/restrict/kick/member tags | boxes/peers/edit_participants_box.cpp:2080–2152,2305–2331 | member roster | Actor rights and target hierarchy, explicit confirm/deny and retirement test. |
| N29 | P | Join requests | membership management | tg/join_requests.go:95–177,218–283,333+; app.js:5342–5505 | Existing reviewed fingerprint and bounded pagination, don't duplicate. |
| N30 | PART | Invite link lifecycle | boxes/peers/edit_peer_invite_links.cpp:168–236,579–601,911–1014 | preview/join | Read-only active links first; create/revoke/export with verified rights. |
| N31 | M | Topics/forums | boxes/peers/edit_forum_topic_box.cpp:415–501 | docs/PARITY.md:103 | Explicit thread identity through cache/unread/draft/permalink/composer, large separate lane. |
| N32 | M | Channel discussion comments | window/window_peer_menu.cpp:1039–1060 | docs/PARITY.md:104 | Exact linked discussion peer/message, not original channel ID. |

## Privacy, local filters, notifications, Windows

| ID | State | Control | AyuGram evidence (relative path) | Uno evidence (relative path) | Acceptance / next step |
|---|---|---|---|---|---|
| P01 | M | Global/per-dialog local filter rules | ayu/ui/settings/filters/edit_filter.cpp:129–250 | local hide only; app.js:5540–5558 | Literal default, bounded regular expression, explicit reveal hidden count, no delete/read/FTS impact. |
| P02 | M | Hide blocked-user messages / quick-add selected filter | ayu/ui/context_menu/context_menu.cpp:250–324,977–1002 | local hide only | Confirmed block state, exact selected text and per-profile reversible local overlay. |
| P03 | PART | Kept-only/history view and clear | ayu/ui/context_menu/context_menu.cpp:250–324,489–513 | app.js:8701–8714,9117–9133 | Existing retained revision display; only already-retained ordinary rows, exact local clear consent; #707 holds. |
| P04 | HOLD | Ghost presets / read-on-interaction / upload suppression | settings_ayu.cpp:348–675; ayu_settings.h:627–715 | tg/ghost.go:9–80; story choices | Existing explicit scoped options; do not extend interference with Telegram receipts/online/typing/expiry or stealth automation. |
| P05 | PART | Default silent send | settings_ayu.cpp:348–675 | app.js:12729–12747,20170–20175 | Explicit default preference without Ghost coupling; text/sticker/attachment/retry/account controls. |
| P06 | NA | Local fake Premium and protected forwarding | Ayu releases v6.7.8 | Uno cosmetic label; index.html:737–740 | Never unlock paid capabilities or bypass protected/expiry restrictions. |
| P07 | M | Story shelf visibility | settings_general.cpp:37–296 | app.js:19037–19109; #445 | Optional display-only hide, unread intact; no view receipt. |
| P08 | PART | Story active viewer vs own archives/albums/post | dialogs/ui/dialogs_stories_list.cpp:799,991–1022; info/stories/info_stories_widget.cpp:252,305–308 | tg/stories.go:22–25; app.js:19037–19109 | Active viewer present, own archive read-only separate posting, preserve expiration/export policy. |
| P09 | HOLD | Calls, device menu, incoming/group/screen sharing | calls/calls_panel.cpp:152–163,780–802,1091–1098; calls/ui/calls_device_menu.cpp:199–247 | tg/outgoing_calls_flag_hold.go; #687 | Normal calls held until independent review, no enabling outside approved STUN/consent path. |
| P10 | M | Zalgo display mitigation | settings_general.cpp:37–296 | No local option inspected | Reversible display only; preserve original Unicode and Arabic marks. |
| P11 | NA | Disable external link warning | settings_general.cpp:37–296 | existing safe link handler | Do not remove consent/safe scheme validation. |
| P12 | NA | Disable ads / sponsored post filtering | settings_ayu.cpp; Telegram API terms §3.3 | docs/PARITY.md:193 | Do not implement. Compliance gap: terms require supported official sponsored messages for channel-accessing clients; no store-only exception. |
| P13 | PART | Notification preview privacy/category/sound | settings/sections/settings_notifications.cpp:940–1640 | app.js:3962,3995–4025 | In-app panel account scoped; native previews explicitly held. Local hide sender/text, sound preview, exact account withdrawal before native re-enable. |
| P14 | M | Notification position/count | window/notifications_manager_default.cpp:61–83,142–149 | shell native toast | OS toasts OS-controlled, in-app placement separate truthful surface. |
| P15 | PART | Streamer capture protection | ayu/features/streamer_mode/platform/win/streamer_mode_win.cpp:20–22 | app.js:20674–20686; app.css:1203–1206 | Current restricted visual blur not OS capture exclusion, accurate label. Optional native mode: actual capture positive/red for main/popups/toasts; no universal promise. |
| P16 | M | Native unread tray badge / taskbar media actions | platform/win/tray_win.cpp:248–249; windows_taskbar_buttons.cpp:264–289 | shell/src/main.rs:1778–1796 | Exact active-account-only indicator and real taskbar lifecycle; no stale account preview. |
| P17 | M | Diagnostics/report preference | settings_other.cpp:181–215 | existing support logs | Explicit reviewed export, no automatic third-party upload of messages, IDs, paths or keys. |
| P18 | M | Telegram URL protocol registration | settings_other.cpp:181–215 | packaging/uno.wxs:139–147 | Opt-in supported links, args validation, upgrade/uninstall and no credentials. |
| P19 | NA | Bot spoofing / fake Android view | settings_general.cpp:37–296 | No supported bot webview resize verified | Only genuine supported viewport controls, not identity spoofing. |
| P20 | U | Exact native Windows release design | Uno-specific redesign owner #503 | #415/#419/#451 | 96 DPI proof does not certify installed 125%/horizontal/full redesign or the exact release. Hold until Bilal's explicit candidate approval. |

## Documentation correction queue

Existing `docs/PARITY.md` and `docs/FEATURE-GAPS.md` are not authoritative until reconciled against current main. Notable corrections: actual 11 themes; compact/expanded rail and actual folder counters, horizontal placement still missing; installed sticker picker and eight composer formats exist; peer numeric ID is available and never access hash; streamer blur implemented but not OS exclusion; existing join requests and newer pin behavior; oldest jump action exists, strict frontend incomplete; sponsored-message policy is not store-limited. Do not relabel a source-present control installed/live verified. Keep original December gap log as history, add verified receipts for integrated fixes.

## Completion criteria

For every row, assign an owner or explicit reason for HOLD/NA, link a focused issue where useful, record exact product and proof SHAs, verified outcomes and remaining gap. Include mouse, keyboard/focus, narrow EN/AR, 100/125% Windows DPI where relevant, account change, stale response, accessible labels, no unexpected network, error/retry/disabled states, and negative controls that actually detect the bug. No merge/self-clearance or release. Follow up on lower-level individual controls as source paths and app behavior are inspected; this matrix is substantial but not an assertion that every inherited Telegram feature or every release control has been covered.

## Reconciled peer-only additions

[Dot’s source pass](https://github.com/Bilalmesk/uno/issues/710#issuecomment-8061788395) and [Builder/Instinct’s 140-row inventory](https://github.com/Bilalmesk/uno/issues/710#issuecomment-8061825206) are reconciled here. Keep that issue for file/batch ownership, #711 for this canonical document. Upstream HEAD [b4ae06c3](https://github.com/AyuGram/AyuGramDesktop/tree/b4ae06c3e4b9831027c863e5dbb0a70fe8b66404) items are explicitly source-only, not attributed to released v7.2.9. The two separately shared Instinct reports could not be read: embedded document returned Site Unavailable; the GitHub inventory and claims were observed and reconciled. No claim that the inaccessible report contains identical ordering.

| ID | State | Control | Reference | Uno evidence | Acceptance / next step |
|---|---|---|---|---|---|
| X01 | NA | Similar channel collapse/hide | settings_general.cpp:37–296; #710 | No recommendation surface confirmed | No no-op switch. Revisit only after actual official supported recommendations. |
| X02 | PART | Link preview detail and aspect | settings_general.cpp:37–296; official release notes | app.js link-preview; link-preview.js | Telegram-supplied card exists. Improve loading, disabled/retry, aspect, Arabic and no-picture; no direct og:image tracking or private requests. |
| X03 | U | Reduce optional network work | upstream HEAD b4ae06c3 source-only, #710 | existing lazy media/paced requests | Inventory actual optional fetches first. Make local opt-in exclude only confirmed nonessential traffic; never break official updates. |
| X04 | DEF | Bell identities not blurred by Streamer | Ayu native streamer behavior is separate | app.js:4121–4134; app.css:1203–1206 | Dot confirmed source mismatch: chat title, account label, attributed group prefix. Two-account synthetic bell mask identities, retain body/count/exact activation, restore off; no OS-toast leakage claim. Coordinate active b01. |
| X05 | NA | Automatically run bot widgets | upstream HEAD b4ae06c3 source-only, #710 | Explicit bot action paths | Do not execute bot widgets silently. Only explicit actual supported webview/widget action with safe viewport and consent. |
| X06 | PART | Forward count in bubble | upstream HEAD b4ae06c3 source-only, #710 | app.js:4711–4742 shows forwards in Details | Optional display of server-reported counts; absent not zero, no polling on scroll. |
| X07 | PART | Read through selected message | ayu context menu, #710 | existing read-partial/first-unread #461 | Explicit normal supported read action only; exact contiguous verified edge, never mark beyond selected or alter Ghost/status. |
| X08 | U | Bulk delete own messages in group | ayu context menu, #710 | existing exact single/selection delete | Potential destructive new action: scoped reviewed count/IDs, clear own vs everyone, explicit confirm, bounded request/retry/permissions. Do not run actual bulk deletion now. |
| X09 | M | Context item second-line subtext | ayu/ui/context_menu/menu_item_subtext.cpp | app.js:4550–4593 | Accessible label + short non-sensitive detail; no fake pack author or access hash, keyboard/Arabic narrow. |
| X10 | M | Filter clipboard/file import-export | ayu/features/filters/filters_utils.cpp:293–430,458+ | new #718 engine only | Versioned bounded data, preview and explicit apply, no silent URL download, public paste or auto-resolve peer identities; local export redacts account/chat references by default. |
| X11 | PART | About/help hub and support links | settings_other.cpp:180–225 | Uno About existing | Improve view of exact build, docs, safe support links; donation badge not applicable, no subscription upsell. |
| X12 | PART | Forward progress | Ayu bulk forwarding UI, #710 | existing forwarding action | Chunk/sent/failed counts from confirmed requests, cancel unsent only, exact destination; no duplicate retries. |
| X13 | U | Saved music adaptive cover color | release v6.2.4 | No personal music section verified | Separate read-only own saved-music feature if owner chooses; no external fetch, opt-in adaptive color with contrast. |
| X14 | NA | Raw bot callback payload view/copy | Ayu inline button callback view, #710 | actual bot callbacks #422 | Do not expose opaque callback secrets or log/copy arbitrary data; safe diagnostic label/type only, explicit button activation. |
| X15 | U | Reaction timestamps with seconds | Ayu options, #710 | app.js:2930–2967 | Show only actual server-provided reaction time; no guessed timestamp or hidden read identity. |
| X16 | M | Rounded sticker corners | Ayu options, #710 | app.js sticker rendering | Opt-in paint-only shape preserving transparent bounds and animated art, no crop of accessibility. |
| X17 | M | Channel sender badge | Ayu options, #710 | app.js:10468–10476 | Badge only when sender peer kind confirmed channel, accessible name/RTL, omit unknown. |
| X18 | HOLD | Sync retained history across devices | AyuSync, #710 | Uno per-profile local retention | External transfer of sensitive history requires separate explicit owner-approved design; no background upload, no protected/expired data sharing. |
| X19 | M | Change account phone | Telegram account.changePhone; #710 | existing phone login only | Separate authenticated explicit user-action flow, exact account, OTP/confirmation, no silent state change. |
| X20 | M | Delete Telegram account | Telegram account.deleteAccount; #710 | sign-out existing, distinct | Separate deliberate destructive account action with explicit unambiguous confirmation, never treat as logout or test real data. |
| X21 | M | Message effects | Telegram send effects, #710 | docs/PARITY.md effects row | Use actual available effect IDs/eligibility and preview; no paid entitlement bypass. |
| X22 | PART | Storage cache stats/clear | Telegram Data and Storage, #710 | Downloads/Storage settings; #719 active | Instinct cache-size/clear only. Scope disposable profile media root, no Vault/download/session deletion, concurrent transfers and symlinks/permission errors, exact reported count. |
| X23 | M | Proxy and MTProxy settings | Telegram proxy settings, #710 | No proxy UI verified | Explicit user configured proxy list/test, secret redaction; no remote traffic until chosen, no sign-in or policy bypass. |
| X24 | PART | Draft text and reply sync | Telegram drafts, #710 | draft-sync.js, draft-send-order.js | Local restore/server text save implemented; device-origin and precise reply tests before claim, do not overwrite newer local draft. |
| X25 | PART | Polls/quizzes and hidden results | Telegram poll UI, #710 | app.js:9404–9446; test/ui/poll-card.js:196–200 | Correction: hidden-until-close is already explicitly labeled, not zero votes; poll creation/quiz management and live result edge remain separate. |
| X26 | PART | Language selection | Telegram localization, #710 | English/Arabic localization and arabic-strings.js | Existing language switching; validate new strings and RTL; additional packs only accurate, opt-in and no external contact. |

## Crosswalk: peer 140 IDs → canonical rows

The following preserves the other agents' stable row IDs so their batch claims refer to the same work, rather than spawning a duplicate implementation. A slash means several canonical acceptance cases refine the same upstream row. The source/status in the canonical rows takes precedence over earlier stale labels; e.g. hidden polls, folder counters and installed sticker picker are implemented in the inspected tree. File ownership remains in #710.

| Peer row ID | Canonical row(s) |
|---|---|
| `ayu.ghost.master` | P04 |
| `ayu.ghost.scope` | P04 |
| `ayu.ghost.read` | P04 |
| `ayu.ghost.stories` | P04/P07/P08 |
| `ayu.ghost.online` | P04 |
| `ayu.ghost.typing` | P04 |
| `ayu.ghost.offline` | P04 |
| `ayu.ghost.interact` | P04 |
| `ayu.ghost.schedule` | P04/C26 |
| `ayu.ghost.silent` | P05 |
| `ayu.ghost.story_alert` | P07/P08 |
| `ayu.spy.deleted` | P03/D10 |
| `ayu.spy.edits` | P03/C11 |
| `ayu.spy.bots` | P03/D10 |
| `ayu.spy.view` | P03 |
| `ayu.premium` | P06 |
| `ayu.ads` | P12 |
| `ayu.gen.peerid` | N20 |
| `ayu.gen.translate` | M17 |
| `ayu.gen.stories` | P07 |
| `ayu.gen.linkwarn` | P11 |
| `ayu.gen.similar` | X01 |
| `ayu.gen.delay` | P13 |
| `ayu.gen.zalgo` | P10 |
| `ayu.gen.previews` | X02 |
| `ayu.gen.confirm` | C28/C29 |
| `ayu.gen.seconds` | C15 |
| `ayu.gen.spoof` | P19 |
| `ayu.gen.window` | P19 |
| `ayu.gen.reduce` | X03 |
| `ayu.gen.crash` | P17 |
| `ayu.gen.url` | P18 |
| `ayu.gen.reset` | S23 |
| `ayu.app.icon` | S07 |
| `ayu.app.badge` | S08/S09 |
| `ayu.app.corners` | S03/S04 |
| `ayu.app.radius` | S03/S05 |
| `ayu.app.md3` | S06 |
| `ayu.app.backgrounds` | S15 |
| `ayu.app.premium_badges` | S12 |
| `ayu.app.font` | S13 |
| `ayu.app.folders` | S09/S10/S11 |
| `ayu.app.streamer` | P15/X04 |
| `ayu.chat.emoji` | C01/M10 |
| `ayu.chat.recent` | C02 |
| `ayu.chat.reactions` | C03 |
| `ayu.chat.bottom` | C04/D09 |
| `ayu.chat.admin` | C05 |
| `ayu.chat.greeting` | C06 |
| `ayu.chat.widgets` | X05 |
| `ayu.chat.tail` | C09 |
| `ayu.chat.forwards` | X06 |
| `ayu.chat.share` | C10 |
| `ayu.chat.quotes` | C11 |
| `ayu.chat.translucent` | C08 |
| `ayu.chat.radius` | S05 |
| `ayu.chat.wide` | S14 |
| `ayu.chat.marks` | C07 |
| `ayu.chat.ctx` | C12 |
| `ayu.chat.field` | C13/C14 |
| `ayu.ctx.details` | C16 |
| `ayu.ctx.history` | P03 |
| `ayu.ctx.repeat` | C18 |
| `ayu.ctx.readuntil` | X07 |
| `ayu.ctx.burn` | P04/P06 |
| `ayu.ctx.hide` | P01/P03 |
| `ayu.ctx.usermsgs` | C17 |
| `ayu.ctx.beginning` | D06 |
| `ayu.ctx.deleteown` | X08 |
| `ayu.ctx.subtext` | X09 |
| `ayu.ctx.filters` | P01/P02 |
| `ayu.shot.action` | M16 |
| `ayu.shot.box` | M16 |
| `ayu.shot.opts` | M16 |
| `ayu.shot.theme` | M16 |
| `ayu.filters.enable` | P01 |
| `ayu.filters.shared` | P01 |
| `ayu.filters.blocked` | P02 |
| `ayu.filters.edit` | P01 |
| `ayu.filters.list` | P01 |
| `ayu.filters.sharedlist` | P01 |
| `ayu.filters.io` | X10 |
| `ayu.filters.shadow` | P02 |
| `ayu.other.about` | X11 |
| `ayu.other.support` | X11 |
| `ayu.forward.progress` | X12 |
| `ayu.profile.dates` | N21/N22 |
| `ayu.profile.pack` | C16 |
| `ayu.savedmusic` | X13 |
| `ayu.copy.norestrict` | P06 |
| `ayu.notify.topcenter` | P14 |
| `ayu.inline.callback` | X14 |
| `ayu.reactions.seconds` | X15 |
| `ayu.stickers.rounded` | X16 |
| `ayu.channel.badge` | X17 |
| `ayu.mac.taptic` | M18 |
| `ayu.mac.forceclick` | M18 |
| `ayu.sync` | X18 |
| `ayu.tray.ghost` | S19/P04 |
| `ayu.tray.streamer` | S19/P15 |
| `ayu.drawer.toggles` | S16/S17/S19 |
| `tgm.qr` | N17 |
| `tgm.phone` | X19 |
| `tgm.deleteaccount` | X20 |
| `tgm.topics` | N31 |
| `tgm.comments` | N32 |
| `tgm.admin` | N28 |
| `tgm.effects` | X21 |
| `tgm.groupcalls` | P09 |
| `tgm.streaming` | M12 |
| `tgm.autodownload` | M13 |
| `tgm.data` | X22 |
| `tgm.proxy` | X23 |
| `tgm.drafts` | X24 |
| `tgm.format` | C24 |
| `tgm.previews` | X02 |
| `tgm.picker` | C01/M10 |
| `tgm.gifs` | M09 |
| `tgm.voice` | C29/M08 |
| `tgm.round` | C29/M09 |
| `tgm.albums` | M15 |
| `tgm.polls` | X25 |
| `tgm.scheduled` | C26 |
| `tgm.invite` | N30 |
| `tgm.joinleave` | N29/D09 |
| `tgm.calls` | P09 |
| `tgm.stories` | P07/P08 |
| `tgm.language` | X26 |
| `tgm.notifications` | P13/P14/X04 |
| `tgm.shortcuts` | S21 |
| `tgm.gsearch` | N12 |
| `tgm.searchfilters` | N14/N15 |
| `tgm.jump` | D06/D07 |
| `tgm.saveas` | M05/M11 |
| `tgm.service` | C30 |
| `tgm.readall` | N05/X07 |
| `tgm.gifspeed` | M09 |
| `tgm.tails` | C09 |
| `doc.parity.stale` | Documentation correction queue |
| `doc.parity.counts` | Documentation correction queue |

## Verified progress since the initial pass (2026-12-25)

- D02 #714: actual English/Arabic Chromium and 20k sparse model passed on 0380754f + proof-only 2709fe7d ([job 160008764872](https://github.com/Bilalmesk/uno/actions/runs/51758770836/job/160008764872)); original predicate red lost real allowed rows. Product build 51758668235 25/5. Independent review/merge pending.
- P01 #718: evaluator only a9e46dd9 + proof-only 18e0d613 ([job 160013519171](https://github.com/Bilalmesk/uno/actions/runs/51760244210/job/160013519171)), race/vet/format and wrong-peer/incomplete/program-bound red controls passed. 250-row × 32 literal rules bench 0.152–0.166 ms/window, no measured allocations on runner, not general regex/UI throughput. No visible filter control until authorized local storage/scoped projection/renderer integration.
- D10 #707 original transaction fault fixed at 27f983d9, proof-only 941761af ([job 160011820672](https://github.com/Bilalmesk/uno/actions/runs/51759718726/job/160011820672)); new timestamp and timed pin secondary cases intentionally red and sent to current writer. Do not clear until independently fixed.
- D09 #708 current base a04c20ac 25/5 and actual tri-state red/green job159999302393, awaiting independent review; metadata-only, no ordered capability/composer integration.
- X22 b21 #719 claimed by Instinct, b01 streamer half likewise. Keep file claims current before any edit. No activation/release clearance implied.

## Current-source overlay (2026-12-31 04:00 UTC)

Baseline rows above deliberately retain the original pinned observations; this overlay supersedes their old state only for the rows below. Rechecked in [Uno `fc76823e`](https://github.com/Bilalmesk/uno/tree/fc76823eebb711aaedc96ae57af070673cceca20), against the same pinned AyuGram v7.2.9 reference, with [integrated CI 52875876684](https://github.com/Bilalmesk/uno/actions/runs/52875876684) reporting 25 successes and 5 intended skips. This is source and hosted synthetic evidence, not a fresh installed Windows, 125% DPI, live-account, or release verification.

| Baseline row | Current state | Exact current evidence and remaining boundary |
|---|---|---|
| P01 (message filters) | PART | [`internal/messagefilter/filter.go`](https://github.com/Bilalmesk/uno/blob/fc76823eebb711aaedc96ae57af070673cceca20/internal/messagefilter/filter.go), merged #718 (`c556b1a6`): an immutable per-profile evaluator for canonical peer scopes and opt-in RE2/literal rules, max 32 rules, 256-byte pattern, 16 KiB text, 256 Ki work-unit estimate. Incomplete/expiring/deleted/nonordinary rows stay visible; no store writes or network calls by the evaluator. No end-to-end Settings/editor, persisted policy or projection/renderer integration established here. Reuse the existing bounded evaluator; do not invent a second one or filter incoming storage/read receipts. Future proof: visible projection, account retirement, reveal, canonical receipt behavior, no hidden requests, separate persistence and throughput. |
| S05 / C09 (bubble radius, tails) | P | [`index.html#L792-L799`](https://github.com/Bilalmesk/uno/blob/fc76823eebb711aaedc96ae57af070673cceca20/web/static/index.html#L792-L799) exposes 0–24 radius (default 16) and no-tail switch. [`bubble-shape.js`](https://github.com/Bilalmesk/uno/blob/fc76823eebb711aaedc96ae57af070673cceca20/test/ui/bubble-shape.js) checks actual computed corners, grouped messages, tail switch, persisted preference and readable deleted fade; registered in `run-all.sh`. No claim of every DPI/theme combination. |
| S09 (folder counters) | P | [`index.html#L740`](https://github.com/Bilalmesk/uno/blob/fc76823eebb711aaedc96ae57af070673cceca20/web/static/index.html#L740) checkbox defaults on; [`folder-count.js`](https://github.com/Bilalmesk/uno/blob/fc76823eebb711aaedc96ae57af070673cceca20/test/ui/folder-count.js) checks EN/AR, compact and narrow views, visible/accessibility count suppression, current unread values, exact node/order/focus preservation, no requests and profile reset. This hides decoration, not unread state or Telegram receipts. |
| C15 (timestamp seconds) | P (source) | [`app.js#L1391-L1394`](https://github.com/Bilalmesk/uno/blob/fc76823eebb711aaedc96ae57af070673cceca20/web/static/app.js#L1391-L1394) uses a distinct seconds formatter; [`app.js#L26505-L26508`](https://github.com/Bilalmesk/uno/blob/fc76823eebb711aaedc96ae57af070673cceca20/web/static/app.js#L26505-L26508) binds local switch and redraw. Original timestamps remain unchanged. No new locale-wide visual test claimed. |
| P10 (stacked marks) | P (source) | [`app.js#L12029-L12031`](https://github.com/Bilalmesk/uno/blob/fc76823eebb711aaedc96ae57af070673cceca20/web/static/app.js#L12029-L12031) display projection, [`app.js#L26509`](https://github.com/Bilalmesk/uno/blob/fc76823eebb711aaedc96ae57af070673cceca20/web/static/app.js#L26509) opt-in toggle. Rendering only; no generalized Unicode strip or stored-text change claimed. |
| M13 (auto-download matrix) | PART | [`index.html#L847-L855`](https://github.com/Bilalmesk/uno/blob/fc76823eebb711aaedc96ae57af070673cceca20/web/static/index.html#L847-L855) video/voice and 1–2000 MB controls; [`auto-download-settings.js`](https://github.com/Bilalmesk/uno/blob/fc76823eebb711aaedc96ae57af070673cceca20/test/ui/auto-download-settings.js) and [core rules](https://github.com/Bilalmesk/uno/blob/fc76823eebb711aaedc96ae57af070673cceca20/internal/tg/autodownload.go) distinguish known size, thumbnail, explicit request, current policy. No per-network/per-chat rule matrix or proactive prefetch guarantee. |
| M16 (message shot options) | PART | [`message-shot.js`](https://github.com/Bilalmesk/uno/blob/fc76823eebb711aaedc96ae57af070673cceca20/test/ui/message-shot.js): explicit preview, header/date/reaction, theme/accent, concealed spoiler replacement, protected-row refusal, exact PNG export and cleanup controls. Registered synthetic harness; no native clipboard or protected/secret/expiring bypass claim. |
| M17 (explicit translation) | PART | [`translate.js`](https://github.com/Bilalmesk/uno/blob/fc76823eebb711aaedc96ae57af070673cceca20/test/ui/translate.js): explicit action, selected language, original text restored, held edit/protection/account/load retirement, protected-row refusal, keyboard return. No external provider or live-account entitlement claim. |
| M10 (sticker pack management) | PART | #907 merged `411d51fb`; [`app.js#L25612-L25656`](https://github.com/Bilalmesk/uno/blob/fc76823eebb711aaedc96ae57af070673cceca20/web/static/app.js#L25612-L25656) and [`stickers.js`](https://github.com/Bilalmesk/uno/blob/fc76823eebb711aaedc96ae57af070673cceca20/test/ui/stickers.js): manual pack activation, RTL arrow navigation, Home/End, grid movement and native Enter/Space controls. [Exact pre-merge build 52858208832](https://github.com/Bilalmesk/uno/actions/runs/52858208832) plus post-main CI; no native sticker UIA or actual Telegram send claim. Favorites/recent/manage still not established. |
| C29 (voice/round recording confirmation) | HOLD | [`installVoiceCapture`](https://github.com/Bilalmesk/uno/blob/fc76823eebb711aaedc96ae57af070673cceca20/web/static/app.js#L15749) exists; [`app.js#L15894`](https://github.com/Bilalmesk/uno/blob/fc76823eebb711aaedc96ae57af070673cceca20/web/static/app.js#L15894) requires core-reported voice capability, capture, input and destination. Recorder source is not proof of enabled supported shipping behavior. Keep the established voice destination/cleanup and owner-verification hold. |

## Stream lifecycle evidence (2026-12-31 14:00 UTC)

| Baseline row | Current state | Exact current evidence and remaining boundary |
|---|---|---|
| M12 (stream while downloading / player close and reopen) | PART | [#863](https://github.com/Bilalmesk/uno/pull/863) merged at `8637d5a4` and [#916](https://github.com/Bilalmesk/uno/pull/916) merged at [`98e3957f`](https://github.com/Bilalmesk/uno/tree/98e3957f25533ed1ee71441cb4f9757e1b77e44d). [Core implementation](https://github.com/Bilalmesk/uno/blob/98e3957f25533ed1ee71441cb4f9757e1b77e44d/internal/tg/media_stream.go) rechecks fetch liveness on reuse/insertion, binds the play token under the relevant locks, releases a discarded candidate's lease, and preserves verified partial parts for a subsequent open. [Exact #916 pre-merge Linux race job](https://github.com/Bilalmesk/uno/actions/runs/52968602899/job/163998762566) passed six focused retirement/reopen/late-close/lease cases; [after-write gate mutation](https://github.com/Bilalmesk/uno/actions/runs/52963101027/job/163980523563) failed at one part (524288 bytes) before the first admission. #916 corrects fixture determinism only: the runner's actual exit, lease release and exact two admitted parts are asserted, not every worker's exit. #863 post-main first attempt failed the old late-close fixture, then passed on retry; #916's exact integrated PR run passed 25 jobs with five intended skips and [new-main build](https://github.com/Bilalmesk/uno/actions/runs/52976258072) was still running at this check. [#908](https://github.com/Bilalmesk/uno/issues/908) shared-reader ownership and [#909](https://github.com/Bilalmesk/uno/issues/909) bounded hints and delayed same-key publication are separate unresolved tracks. No guarantee of full media playback, actual network transfer, native installed first frame or live-account behavior. |

All other rows remain on the prior baseline until individually refreshed. This is not a completion claim for #711, #912, installed redesign #503 or any release candidate.

## Landed-source overlay (2026-12-31 18:00 UTC)

[#923](https://github.com/Bilalmesk/uno/pull/923) landed at [`023d22d8df388115c5f28255999cb48ac2eb6e94`](https://github.com/Bilalmesk/uno/tree/023d22d8df388115c5f28255999cb48ac2eb6e94), final head `52c2b03fb9a70c87c97cd631321ecc50709cced1`, tree `9c729eff707aa26939af94b2320d64c66a9917ea`. [Exact pre-merge build 53009221512](https://github.com/Bilalmesk/uno/actions/runs/53009221512) passed 25 jobs with five intended skips. [Exact post-main build 53011147134](https://github.com/Bilalmesk/uno/actions/runs/53011147134) was still running at the time of this receipt. This is a source overlay and hosted fixture evidence, not approval of the broad merge, installed 125% DPI, native sticker interaction, actual Telegram delivery, or release readiness. The outstanding split/ownership and lifecycle concerns remain tracked in [#923](https://github.com/Bilalmesk/uno/pull/923#issuecomment-8261374337).

| Baseline row | Current state | Exact landed evidence and remaining boundary |
|---|---|---|
| S03 (avatar rounding) / C03 (reaction visibility) | P (source) | [Appearance controls](https://github.com/Bilalmesk/uno/blob/023d22d8df388115c5f28255999cb48ac2eb6e94/web/static/index.html#L831-L850) now expose avatar corners (0–50%) and private/group/channel reaction visibility. [Profile preference bindings](https://github.com/Bilalmesk/uno/blob/023d22d8df388115c5f28255999cb48ac2eb6e94/web/static/app.js#L26911-L26929) apply local presentation and persist avatar radius by profile. [General-switches harness](https://github.com/Bilalmesk/uno/blob/023d22d8df388115c5f28255999cb48ac2eb6e94/test/ui/general-switches.js) ran in the exact pre-merge shard 164134542287. No fresh native installed or every-theme/DPI claim; retain account/reset and underlying reaction data. |
| M10 (sticker collections) | PART | [Picker source](https://github.com/Bilalmesk/uno/blob/023d22d8df388115c5f28255999cb48ac2eb6e94/web/static/app.js#L7896-L8063) and [core](https://github.com/Bilalmesk/uno/blob/023d22d8df388115c5f28255999cb48ac2eb6e94/internal/tg/picker_collections.go) now include search, recent, favorite, saved GIF and collection mutation routes. [Exact shard 164134542287](https://github.com/Bilalmesk/uno/actions/runs/53009221512/job/164134542287) passed collection controls in EN/AR. Fixed fixture lists and acknowledgment alone do not establish actual remote collection mutation or current-owner correctness. Require stateful before/after fixtures, cancel zero mutation, held reply under collection/account/load change and ownership of busy release, plus native keyboard and actual Telegram evidence where applicable. |
| C28 (sticker/GIF confirmation) | PART | [Send path](https://github.com/Bilalmesk/uno/blob/023d22d8df388115c5f28255999cb48ac2eb6e94/web/static/app.js#L8099-L8125) supports optional review of the current sticker/GIF, then rechecks the current picker, load, button and destination before sending. [Settings switch](https://github.com/Bilalmesk/uno/blob/023d22d8df388115c5f28255999cb48ac2eb6e94/web/static/index.html#L933-L934) and [existing fixture](https://github.com/Bilalmesk/uno/blob/023d22d8df388115c5f28255999cb48ac2eb6e94/test/ui/stickers.js) now cover the control. No live send or all-account transition proof. The separate voice capture/destination hold is unchanged. |
| C20 (contiguous selection) / C24 (format controls) | PART | [Selection bindings](https://github.com/Bilalmesk/uno/blob/023d22d8df388115c5f28255999cb48ac2eb6e94/web/static/app.js#L3982) and [selection harness](https://github.com/Bilalmesk/uno/blob/023d22d8df388115c5f28255999cb48ac2eb6e94/test/ui/message-selection.js) extend visible selection; [composer format harness](https://github.com/Bilalmesk/uno/blob/023d22d8df388115c5f28255999cb48ac2eb6e94/test/ui/composer-format.js) extends controls. Do not infer every shortcut, selection scope, native focus or protected-message behavior from a green aggregate. |
| M12 (stream ownership / retained hints) | PART | [Landed core](https://github.com/Bilalmesk/uno/blob/023d22d8df388115c5f28255999cb48ac2eb6e94/internal/tg/media_stream.go#L98-L134) now tracks a set of plays; [retention insertion](https://github.com/Bilalmesk/uno/blob/023d22d8df388115c5f28255999cb48ac2eb6e94/internal/tg/media_stream.go#L954-L974) caps the paused map at 64 and expires old entries on insertion. The landed code still has no deterministic equal-time tie-break or delayed same-key publication guard; the open play set has no bound in that helper. [#917/#909](https://github.com/Bilalmesk/uno/issues/909#issuecomment-8260348582) and [#908](https://github.com/Bilalmesk/uno/issues/908) require ordered fix-forward ownership and targeted proof. Do not mistake presence of the cap or a green pre-merge run for resolution of reader lifetime or retention. |

Forwarding options and navigation shortcuts also gained source controls in #923; their comprehensive individual audit remains open. No additional product or release change is implied by this dated overlay.

## Landed account and administration controls (2027-01-01 03:00 UTC)

Exact integrated source baseline [`6114c966bdfc78417236595f7bb6673b59ce531b`](https://github.com/Bilalmesk/uno/tree/6114c966bdfc78417236595f7bb6673b59ce531b), [main build 53066934760](https://github.com/Bilalmesk/uno/actions/runs/53066934760): 25 successes, five intended skips, zero failures. The actual synthetic browser harnesses for QR, member roster and peer profile ran on [shard 164325116010](https://github.com/Bilalmesk/uno/actions/runs/53066934760/job/164325116010); join requests ran on [shard 164325115981](https://github.com/Bilalmesk/uno/actions/runs/53066934760/job/164325115981). These are source and hosted fixture receipts, not actual Telegram login, invite creation, administrator mutations, native UI accessibility or release verification.

| Baseline row | Current state | Exact landed evidence and remaining boundary |
|---|---|---|
| N17 (QR login) | PART | [#929](https://github.com/Bilalmesk/uno/pull/929), merged `0a71912d`, adds [core QR export/migration/import](https://github.com/Bilalmesk/uno/blob/6114c966bdfc78417236595f7bb6673b59ce531b/internal/tg/qr_login.go) and [login fixture](https://github.com/Bilalmesk/uno/blob/6114c966bdfc78417236595f7bb6673b59ce531b/test/ui/qr-login.js). The rendered QR itself is a credential. The currently landed Back action retires local UI but not the admitted remote authorization/password intent; [lifecycle fix-forward assignment](https://github.com/Bilalmesk/uno/pull/929#issuecomment-8268243207) awaits a single writer handoff. Require dummy-only expiry, held approval/migration/password, account retirement, truthful already-authorized reconciliation, and an authorized separate-device test before live acceptance. Never log or share a credential. |
| N26 (member roster search/paging) / N28 (member rights inspection) | PART | [#930](https://github.com/Bilalmesk/uno/pull/930) adds reported grant/promoter details to [member projection](https://github.com/Bilalmesk/uno/blob/6114c966bdfc78417236595f7bb6673b59ce531b/internal/tg/peer_members.go). [#933](https://github.com/Bilalmesk/uno/pull/933) adds [summary-only admin history](https://github.com/Bilalmesk/uno/blob/6114c966bdfc78417236595f7bb6673b59ce531b/internal/tg/admin_log.go) with filters and separate older-event cursor. This is not general roster pagination, unrestricted admin access, or a copy of deleted message contents. Require verified actor/session, held response across retirement, finite cursor and role eligibility; source review does not establish disclosure or live admin data. |
| N28 (promote/restrict/kick/member tags) / C05 (quick admin controls) | PART | [#935](https://github.com/Bilalmesk/uno/pull/935) and [#936](https://github.com/Bilalmesk/uno/pull/936) land [timed ban/unban](https://github.com/Bilalmesk/uno/blob/6114c966bdfc78417236595f7bb6673b59ce531b/internal/tg/member_bans.go) and [reviewed administrator edit](https://github.com/Bilalmesk/uno/blob/6114c966bdfc78417236595f7bb6673b59ce531b/internal/tg/admin_edit.go), with explicit action and expiring review handles. Do not infer every shortcut or safe mutation: [restriction snapshot and zero-unban hold](https://github.com/Bilalmesk/uno/pull/935#issuecomment-8269666596), [review generation and post-mutation owner hold](https://github.com/Bilalmesk/uno/pull/936#issuecomment-8269476798). Unmerged [#939](https://github.com/Bilalmesk/uno/pull/939) is a capability/wording follow-up, not landed proof. Preserve unrelated rights, fail closed on unsupported fields, distinguish accepted/unknown/verified result, no automatic retry. |
| N30 (invite link lifecycle) | PART | [#932](https://github.com/Bilalmesk/uno/pull/932), merged `102c2646`, adds [bounded/approval-only invite creation](https://github.com/Bilalmesk/uno/blob/6114c966bdfc78417236595f7bb6673b59ce531b/internal/tg/create_invite.go), explicit options and no automatic retry. The common JSON writer applies no-store, but [owner settlement review](https://github.com/Bilalmesk/uno/pull/932#issuecomment-8269463999) remains: private invite result, truthful ambiguous creation, no silent clipboard or stale notice. Creating a link is not full invite listing/revocation or a live-account proof. |
| P09 (calls, device menu, incoming/group/screen sharing) | HOLD | [#931](https://github.com/Bilalmesk/uno/pull/931) adds [group-call profile metadata](https://github.com/Bilalmesk/uno/blob/6114c966bdfc78417236595f7bb6673b59ce531b/internal/tg/peer_profile.go); no join or group media path established. [#928](https://github.com/Bilalmesk/uno/pull/928) and [#934](https://github.com/Bilalmesk/uno/pull/934) land literal relay admission and bounded peer candidate queue in [relay.go](https://github.com/Bilalmesk/uno/blob/6114c966bdfc78417236595f7bb6673b59ce531b/internal/remote/calls/relay.go) and [connection.go](https://github.com/Bilalmesk/uno/blob/6114c966bdfc78417236595f7bb6673b59ce531b/internal/remote/calls/connection.go). [Isolated STUN workflow 53064345956](https://github.com/Bilalmesk/uno/actions/runs/53064345956) passed on `e427f4c3` after #934; [connection retirement and address policy hold](https://github.com/Bilalmesk/uno/pull/934#issuecomment-8269464540) and [#503](https://github.com/Bilalmesk/uno/issues/503) remain. Relay candidate labels and isolated encrypted RTP do not prove actual Telegram relay/routing, native calls or owner acceptance. No re-enable, publication or release clearance. |

These dated overlays do not change the original 161-row source baseline or the separate 140-row marker ledger in #912. The new eleven-client inventory in #937 is a separate pinned-source reading exercise; neither index coverage nor a file-count checkpoint establishes feature parity. All unrefreshed rows retain their prior evidence and limitations.

## Forwarding and keyboard micro-controls (2027-01-01 05:00 UTC)

This expands the current evidence for X12, S21 and related controls rather than adding new parity totals. Exact main [`6114c966`](https://github.com/Bilalmesk/uno/tree/6114c966bdfc78417236595f7bb6673b59ce531b), [build 53066934760](https://github.com/Bilalmesk/uno/actions/runs/53066934760) 25 successes / five intended skips. Read the actual source and the executed [send-scope shard 164325115911](https://github.com/Bilalmesk/uno/actions/runs/53066934760/job/164325115911), [shortcut shard 164325116010](https://github.com/Bilalmesk/uno/actions/runs/53066934760/job/164325116010), and [Linux race job 164325116181](https://github.com/Bilalmesk/uno/actions/runs/53066934760/job/164325116181); these are fixture/hosted results, not actual Telegram sends or installed keyboard behavior.

| Micro-control (baseline row) | Current state | Exact route and evidence; remaining acceptance |
|---|---|---|
| Destination filter / Saved Messages / selection (X12) | PART | [Picker](https://github.com/Bilalmesk/uno/blob/6114c966bdfc78417236595f7bb6673b59ce531b/web/static/app.js#L13673-L13734) searches displayed chat title and username, excludes current/deleted chat, includes Saved Messages even when not in normal dialog list, admits at most 100 IDs. [Actual send-scope fixture](https://github.com/Bilalmesk/uno/blob/6114c966bdfc78417236595f7bb6673b59ce531b/test/ui/send-scope.js#L147-L228) checks no-match filter, destination focus, Saved destination, one ordered selected batch, and rejects changed/protected selections. Linux ran TestForwardToSavedWithoutDialog and response-scope cases. This is not a global destination search or multi-destination fan-out. Preserve the original account/source/destination across held lookups and replacement; no duplicate automatic retry. |
| Hide sender names / remove captions / silent delivery (X12) | PART | [Four per-send controls](https://github.com/Bilalmesk/uno/blob/6114c966bdfc78417236595f7bb6673b59ce531b/web/static/index.html#L725-L730) default off, hide caption option for selections without media captions; selecting remove captions forces hide sender and unchecking hide sender clears remove captions. [Picker dispatch](https://github.com/Bilalmesk/uno/blob/6114c966bdfc78417236595f7bb6673b59ce531b/web/static/app.js#L13691-L13791) and [Telegram flag validation](https://github.com/Bilalmesk/uno/blob/6114c966bdfc78417236595f7bb6673b59ce531b/internal/tg/message_actions.go#L26-L49) preserve attribution/captions by default. Actual send-scope asserts exact flag body and reset between single-message picks; Linux TestForwardOptions covers flags and invalid caption-only combination. [Server protection gate](https://github.com/Bilalmesk/uno/blob/6114c966bdfc78417236595f7bb6673b59ce531b/internal/server/server.go#L1441-L1493) and Telegram's own forwarding operation stay in force: no reconstruction, protected-content bypass or entitlement claim. Require native/account-bound mixed-media and server refusal evidence before claiming broader behavior. |
| Schedule / cancel / progress (X12) | PART | [Schedule date admission and response](https://github.com/Bilalmesk/uno/blob/6114c966bdfc78417236595f7bb6673b59ce531b/web/static/app.js#L13759-L13821) refuses blank/too-near date, requires exact returned schedule time, sends one request and distinguishes unconfirmed response; [core](https://github.com/Bilalmesk/uno/blob/6114c966bdfc78417236595f7bb6673b59ce531b/internal/tg/message_actions.go#L87-L116) rechecks minimum time and avoids ordinary history cache on scheduled result. Actual send-scope checks blank sends nothing, valid date exact body and reset; Linux TestScheduledForwardStaysOutOfHistory passes. The route is a bounded single request, not chunk-level progress, a cancel-unsent queue or a manager for already scheduled messages. Unknown after admission is not a failed send; never retry blindly. Test calendar/time-zone boundaries, delayed owner retirement and exact authorized scheduled result independently. |
| Fixed chat navigation shortcuts (S21) | PART | [27-row shortcut reference](https://github.com/Bilalmesk/uno/blob/6114c966bdfc78417236595f7bb6673b59ce531b/web/static/index.html#L1232-L1259) includes Ctrl+1–8 pinned order, Ctrl+0 Saved, Ctrl+9 Archive, Ctrl+W close, Alt+Up/Down, Ctrl+PgUp/PgDn, Ctrl+Alt+Home/End, focused-list Up/Down/Page/Home/End, letter jump and Shift+F10. Exact shortcut shard prints visible-order/boundary result for pinned and adjacent navigation, desktop-shortcuts actual PASS for search, archive, Saved, walking, close and browser suppression; [close/draft test](https://github.com/Bilalmesk/uno/blob/6114c966bdfc78417236595f7bb6673b59ce531b/test/ui/desktop-shortcuts.js#L55-L82) preserves pending draft. Not every listed key is individually proved by this receipt; require focus-scoped keyboard/IME, EN/AR, all folder states and installed Windows/WebView2 native interception. No general remapping or key-conflict editor shown. |
| Send key preference / help scroll (S21) | PART | [Actual Settings shortcut fixture](https://github.com/Bilalmesk/uno/blob/6114c966bdfc78417236595f7bb6673b59ce531b/test/ui/settings-shortcuts.js) covers 27 localized rows, keyboard/wheel access and bottom cue, Enter vs Ctrl+Enter mode, dynamic help/button title, account-specific persistence, drafts, storage failures, unknown preference, explicit Send, IME/AltGr and formatted sends. Hosted log directly records those positive and negative cases, including Arabic. This is one real configurable shortcut, not a fully editable shortcut map. Keep reset/conflict work separate, preserve safe default on failed read and do not turn unknown mode into a send. |

All rows retain #503 release, content protection, account isolation and native evidence gates. No new product paths or release decisions are introduced by this overlay.

## Current-source overlay (2027-01-02 10:00 UTC)

Pinned audit rows and the previous overlays remain historical evidence. The following are **development main only**, not claims about the published v0.1.82, installed 125% DPI or live Telegram accounts. Verified current main [`28f119ab`](https://github.com/Bilalmesk/uno/tree/28f119ab7a03d7a5ab7427b724b64ed277b55828) with [landed build 53274494216](https://github.com/Bilalmesk/uno/actions/runs/53274494216) (25 successes, five intended skips).

| Baseline control / lane | Current state | Exact source and evidence boundary |
|---|---|---|
| Attachment classification (related media/composer) | PART | [#961](https://github.com/Bilalmesk/uno/pull/961) merged `55e89586`; [multipart + IPC upload planning](https://github.com/Bilalmesk/uno/blob/28f119ab7a03d7a5ab7427b724b64ed277b55828/internal/server/server.go#L1628-L1640), [video type/size and cancellation checks](https://github.com/Bilalmesk/uno/blob/28f119ab7a03d7a5ab7427b724b64ed277b55828/internal/tg/data.go#L2307-L2377). Actual [landed Linux job 164823094410](https://github.com/Bilalmesk/uno/actions/runs/53224605603/job/164823094410) passes measured/probed metadata, no readable size as document, narrow MIME, unchanged file/audio routing and retired-account rejection. Not large staged video, live recipient playback or native attachment interaction. |
| C19–C20 (text/whole-message selection) | PART | [#926](https://github.com/Bilalmesk/uno/pull/926) merged `22fdbf83` allows a trusted press/drag inside a selected bubble to drop whole-message mode and retain its text selection; click still toggles. [Landed 53262390569](https://github.com/Bilalmesk/uno/actions/runs/53262390569) actual selection narrowing/owned range/navigation/cancel/shield/Escape fixtures passed. [#631](https://github.com/Bilalmesk/uno/issues/631#issuecomment-8300849389) tracks actual inbound edit/reaction and selected-quote replacement paths that can bypass selection hold; preserve protected/deleted/expiry/account retirement behavior. Not blanket selection parity or installed gesture proof. |
| M03 (photo preview and retry) | PART | [#987](https://github.com/Bilalmesk/uno/pull/987) merged `28f119ab`, canonical exact reviewed #979 delta. Open photo can receive next available media slot without dropping preview ownership; active requests are not preempted, existing retry cooldown and ownership checks stay in place. Actual [viewer 164982638302](https://github.com/Bilalmesk/uno/actions/runs/53274494216/job/164982638302) full retry/focus/compact RTL/TTL/stale response PASS and [animation-owner 164982638481](https://github.com/Bilalmesk/uno/actions/runs/53274494216/job/164982638481) cache ownership and actual scope retirement PASS. Not real network latency or installed redesign validation. |
| P09 (calls and relay diagnostics) | HOLD | [#985](https://github.com/Bilalmesk/uno/pull/985) merged `3718d303`, distinguishes Telegram-offered TURN, configurable TURN and reflectors; local relay address contact is distinct from peer candidate direct dialing. [Landed isolated 53256223957](https://github.com/Bilalmesk/uno/actions/runs/53256223957/job/164924628347) exercised local encrypted A/V RTP, expired/wrong credential refusal and allocated cancellation, not actual Telegram-issued production relay credentials/media. [#503](https://github.com/Bilalmesk/uno/issues/503) owner/real-path/native evidence gate still held; no re-enable or release permission. |

No product, settings, privacy policy, workflow or release change is made by this documentation overlay.
