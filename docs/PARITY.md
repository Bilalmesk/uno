# Uno against Telegram Desktop

This comparison tracks features across eleven pinned Telegram clients.
`done` means the stated scope was exercised. `partial` means work remains.
`missing` means the behavior is absent. `unverified` marks a required
test still outstanding. `blocked` points to a dependency or safety limit.

**Main branch · latest published release: [Windows v0.1.82](../releases/v0.1.82.md).**
The rows below describe this checkout and may include unreleased changes. These checks use synthetic conversations and a stub Telegram
client, not a live account.

## Manual evidence across eleven clients

| Feature | Client and pinned source lines | Uno status | Test or remaining check |
| --- | --- | --- | --- |
| Staged channel changes, stable media kinds, codec and extension intersection | Web A `src/lib/calls/p2p/channelTranslator.ts:27-70,73-145,147-207,209-251,254-376` | partial | Uno validates one exchange. Test rollback, camera restarts, inactive sections, 128 cumulative channels, unsupported codecs and abandoned extension IDs before enabling dynamic renegotiation. |
| Search members, contacts, private chats and public results in order | Unigram `Telegram/Collections/SearchMembersAndUsersCollection.cs:17-49,53-87,91-132` | partial | Uno member filter covers loaded rows. Test deduplication by user ID and late responses across four sources with synthetic identities. Keep public search separate from admin eligibility. |
| Login email setup and edit phone | Web K `src/pages/cards/EmailSetupCard.tsx:13-41` | missing | Test setup challenge binding, expiry, reload and returning to phone input with a fixture. No email sent. |
| Remote ICE and DTLS setup validation | Web A `src/lib/calls/p2p/messages.ts:92-143,263-278`, `src/lib/calls/sdp/sdpValidation.ts:68-85,137-141` | unverified | `TestRemoteSetupAdmission` checks malformed credentials, roles, fingerprints and untouched relay queues in both directions. Require SHA-256, SHA-384 or SHA-512. No live peer or legacy hash interoperability test. |
| Crossing offers, early answers, rollback and bounded renegotiation | Web A `src/lib/calls/p2p/negotiator.ts:11-39,84-193,195-266,268-309`, `src/lib/calls/p2p/exchangeIds.ts:5-41` | partial | Uno matches one exchange with a nonzero ID. `TestNegotiatorOfferAnswer` and `TestNegotiatorRemoteOffer` cover ordinary paths. Test 16 pending messages, stale IDs, 10-second hold and three failures before enabling retries. |
| Channel IDs, SSRC groups, codecs, RTX links and extension checks | Web A `src/lib/calls/p2p/messages.ts:145-240` | partial | `TestChannelAdmissionIsAtomic` checks duplicate streams, IDs, groups, RTP extensions, feedback, parameter separators, RTX forward and invalid references, and replay after rejection. Uno requires nonempty channels and string IDs. Numeric JSON IDs and live interoperability remain outstanding. |
| Candidate batches and peer mute, rotation, video, presentation and battery state | Web A `src/lib/calls/p2p/messages.ts:76-104,242-261,280-286` | partial | `TestRemoteRelayAdmissionBeforeAndAfterSetup` checks individual endpoints. Uno ignores incoming media state. Test batch limits and bad rotations before displaying state. |
| Numeric login code editing, localized digits and completion | Web K `src/components/codeInputField.tsx:9-61,74-188,190-275,277-298` | partial | Uno uses a required left-to-right native field with one-time-code autocomplete, verified by numeric submission in `test/ui/qr-login.js`. Keep explicit submit for now. Local digit normalization, segmented selection and automatic completion remain missing. |
| Connection loss, failure deadline and caller restart throttle | Web A `src/lib/calls/p2p/connectionMonitor.ts:5-10,47-85,87-123` | partial | Uno now uses 5 s disconnected plus 15 s failed for consent loss. `TestLosingTheRelayNeverProducesADirectCandidate` waits for both callbacks and inspects both candidate streams after shutting down loopback TURN. Live handover unverified. No restart or reconnect indicator yet. |
| Small-group refresh, member identity and role-filtered search | Unigram `Telegram/ViewModels/Supergroups/SupergroupMembersViewModelBase.cs:28-34,44-110,112-160` | partial | `test/ui/member-list.js` covers current-page filtering and stale replies. Check count-triggered reload for 1–200 members, basic groups, bots and restricted filters separately. |
| Login code input and alternative delivery selection | Web K `src/pages/sentCode.ts:14-45,47-84,86-118` | partial | See delivery deadline tests. Uno respects the supplied timeout even for Fragment. Email verification routing, setup and type-specific resend labels remain gaps. |
| Session and media SDP parsing, directions, codec parameters and serialization | Web A `src/lib/calls/sdp/sdpModel.ts:1-67,68-113,115-204,206-272` | partial | Uno negotiates structured messages. Test media overrides, rejected vs bundle-only sections, directional extensions, bare parameters and line break rejection before enabling a text bridge. |
| Code delivery deadline, replacement and duplicate prevention | Web K `src/pages/cards/AuthCodeCard.tsx:89-111,311-390,487-565,576-595` | partial | `TestResendDeadlineFollowsChallenge` checks server enforcement on both routes. EN and AR `test/ui/qr-login.js` covers countdown, changing delivery, concurrent submissions, flood wait and field cleanup. Uno retains the deadline across page reloads within one process. Edit-number cancellation and restart restoration missing. Live delivery unverified. |
| Login words, phrases, prefixes and channel-specific instructions | Web K `src/pages/cards/AuthCodeCard.tsx:149-211,229-281,505-557,597-630` | partial | Uno accepts words and phrases. `TestSMSWordAndPhraseHints` checks delivery changes, optional prefixes and scope. EN and AR `test/ui/qr-login.js` exercises local rejection, composition, switching, internal spaces and retention after refusal. Require the full supplied prefix to save attempts. Live delivery, expiry and Fragment access unverified. |
| Login email reset, server clock and pending reset delay | Web K `src/pages/cards/AuthCodeCard.tsx:392-485` | missing | Test with synthetic clock offsets and stale responses. No email reset attempted. |
| Tracking and Fragment login animations | Web K `src/pages/cards/AuthCodeCard.tsx:283-309,568-595` | missing | Check reduced motion and deferred cleanup with original assets. |
| ICE candidate syntax and bounds | Web A `src/lib/calls/sdp/sdpValidation.ts:1-15,27-50,109-131,143-149` | unverified | `TestRemoteRelayGrammar` checks 512 bytes, 32 foundation characters, 16 extension pairs and malformed fields. `TestRelayRelatedAddressPrivacy` checks emitted IPv4 and IPv6 round trips. Keep Uno's tighter UDP relay policy and optional SDP attribute prefix. Live interop needs test peers. |
| ICE credentials, DTLS fields, codec and stream parameters | Web A `src/lib/calls/sdp/sdpValidation.ts:17-39,52-107,133-141` | partial | Compare structured setup and negotiation fields separately. Test invalid lengths, token separators, fingerprint byte counts and numeric boundaries before accepting remote setup. |
| Keyboard and assistive technology support for password visibility | Web K `src/tests/passwordInputFieldAccessibility.test.ts:20-51,53-61` | done | Uno always uses a native button. EN and AR `test/ui/qr-login.js` checks Tab, Space, Enter, stable localized name, pressed state and reset on submit. Actual screen reader speech unverified. |
| SCTP signaling handshake, retransmission and teardown | Web A `src/lib/calls/signaling/sctpAssociation.ts:132-161,189-357,359-414,545-582,584-729` | missing | Use a fake clock and paired endpoints for cookie retry, cumulative acknowledgments, abort with pending writes and cancellation on destroy. No SCTP signaling exercised in Uno. |
| SCTP queue limits, out-of-order delivery and reassembly | Web A `src/lib/calls/signaling/sctpAssociation.ts:63-85,163-187,416-543` | missing | Test 256 entries and 1 MiB before establishment, sequence gaps over 1024, duplicates, wraparound and fragmented payloads over 128 KiB or 256 parts. Uno V2 admission tests cover a different queue. |
| Two confirmations for destructive account reset and feedback on waiting periods | Web K `src/pages/resetForgottenAccount.ts:8-32,33-51`, `src/tests/emailRecoverCard.test.tsx:10-25,45-71` | missing | Reference uses mocks. Test both cancellations and a single approved request with a fake only. No account deletion attempted. |
| Compressed call messages and length validation | Web A `src/lib/calls/signaling/messageCodec.ts:5-20,23-38` | partial | Uno limits whole V2 packets to 1 MiB. See `internal/remote/calls/protocol_test.go`. No gzip support here. Test declared size mismatch and inflated output over 2 MiB before enabling compressed messages. |
| Inbound signaling packet size and call identity | Web A `src/api/gramjs/methods/phoneCallState.ts:132-157` and `src/lib/calls/signaling/signalingChannel.ts:7,65-82` | unverified | Uno caps the entire wire packet at 1 MiB before retention and decoding. `TestCallSignalQueueAdmission` checks boundary, buffer reuse and overflow. `TestOversizedSignalNeverReachesDecoder` covers both directions. Pinned module reconstruction matched locally. Live interoperability remains unverified. |
| Activation, teardown and bounded SCTP requests | Web A `src/api/gramjs/methods/phoneCallState.ts:13-14,63-72,90-130,159-188`, `src/lib/calls/signaling/signalingChannel.ts:22-63` | partial | Uno uses V2 direct signaling messages over Telegram with a 64-entry receive queue. Its relay-only media policy is independent of this framing. `internal/remote/calls/protocol_test.go` checks the advertised protocol. SCTP signaling, ordering through teardown and timeout configuration need separate fixtures. |

Use the [file ledger](AUDIT_PROGRESS.md) for pins and read coverage. The
clients named here are those inspected so far. Omission means unknown.
The older Desktop rows without pinned source lines are leads for manual
review. Their test descriptions are inherited from the earlier comparison.

| Feature | Client and pinned source lines | Uno status | Test or remaining check |
| --- | --- | --- | --- |
| TURN admission and relay-only ICE for outgoing calls | Web A `src/lib/calls/p2p/peerConnectionHost.ts:36-52,180-187` accepts policy from its caller. Always requiring a relay is an Uno rule. | done | `internal/remote/calls/relay.go`, `connection.go:181-195`. [Linux race suite](https://github.com/Bilalmesk/uno/actions/runs/53051449609/job/164274585750) and [isolated network proof](https://github.com/Bilalmesk/uno/actions/runs/53051449552) passed. Malformed addresses, mixed offers, refusal, signaling redaction, loopback media and relay loss. Live service unverified. |
| ICE restart and bounded candidate queues | Web A `src/lib/calls/p2p/peerConnectionHost.ts:102-143` | partial | Uno caps each one-to-one connection at 64 unique remote UDP relay addresses and ports before and after setup. `internal/remote/calls/relay_only_test.go` exercises both call directions, repeated messages, direct candidates, oversized input and related address removal. Restart and generation replacement remain missing. Live interoperability with relay-only peers is unverified. |
| Group media and presentation SDP | Web A `src/lib/vibecalls/sdp/common.ts:16-57,91-105` and `src/lib/vibecalls/sdp/buildSdp.ts:28-85,105-143,159-179` | blocked | Remote descriptions can contain raw or structured candidates including related addresses. Source inspection found no local TURN allocation in these helpers. Require a separate proof of local relay-only routing and no peer IP disclosure before enabling group media. |
| QR token display, instructions and return to phone | Desktop `Telegram/SourceFiles/intro/intro_qr.cpp:238-254,285-287,323-373,493-496`, Web A `src/components/auth/AuthQrCode.tsx:74-108,148-180`, Web K `src/pages/cards/SignQRCard.tsx:52-62,71-90,261-272` | unverified | [QR implementation](https://github.com/Bilalmesk/uno/pull/929) passed English and Arabic Chromium fixture checks for back, late replies and expiry. Live scan pending. |
| Refresh, migration and two-step challenge | Desktop `Telegram/SourceFiles/intro/intro_qr.cpp:260-283,449-543,556-568`, Web K `src/pages/cards/SignQRCard.tsx:141-163,202-209` | unverified | QR change includes synthetic migration, wakeup and password tests. Live migration needs a second test device. |
| Server-time adjustment, near-expiry suppression and account exclusions | Web K `src/pages/cards/SignQRCard.tsx:134-146,171-196` | partial | Uno checks local expiry. Test clock skew, an almost expired code and an existing second profile. |
| Ban, search banned members and lift a ban | Unigram `Telegram/ViewModels/Supergroups/SupergroupBannedViewModel.cs:20-54,56-104`, `Telegram/Views/Supergroups/SupergroupBannedPage.xaml.cs:33-55,61-83,89-113`, `Telegram/Views/Supergroups/SupergroupBannedPage.xaml:12-25,26-62` and `Telegram/ViewModels/Supergroups/SupergroupEditRestrictedViewModel.cs:37-47,536-553` | partial | Members → Manage bans lists eligible users in the first 200 recent or banned entries. One hour, one day, one week, 30 days or permanent. Unban sends no invite. `internal/tg/member_bans_test.go` tests live authority, stale targets and one-use reviews. `internal/server/member_bans_test.go` rejects ambiguous writes. `test/ui/member-list.js` passed English and Arabic confirmation, filtering and refusal checks. Live edits unverified. Pagination, live updates and readmission remain missing. |
| Individual restrictions by media type, previews, reactions, topics and titles | Unigram `Telegram/ViewModels/Supergroups/SupergroupEditRestrictedViewModel.cs:109-154,159-255,446-509`, `Telegram/Views/Supergroups/Popups/SupergroupEditRestrictedPopup.xaml:11-104` | partial | `TestRestrictionCannotRemoveMemberOrOverrideDefaults` covers explicit denials, defaults and replay. `test/ui/member-list.js` covers EN and AR selection. Existing exceptions, bulk media selection, titles and live enforcement remain unverified or unavailable. |
| Passkey entry from QR screen | Desktop `Telegram/SourceFiles/intro/intro_qr.cpp:375-447`, Web A `src/components/auth/AuthQrCode.tsx:181-185` | missing | Check platform support before showing. |
| Suggested language on QR screen | Web A `src/components/auth/AuthQrCode.tsx:114-124,186-190` | missing | Verify suggested language and fallback with synthetic preferences. |
| QR approval, phone fallback, expiry and migration across Desktop forks | `Telegram/SourceFiles/intro/intro_qr.cpp` in TDesktop-x64 257–283 and 441–501, AyuGram 264–290 and 457–517, exteragram and SereinGram 260–286 and 444–504, kotatogram 261–287 and 445–505, materialgram 259–285 and 443–503, exDesktop 308–334 and 484–544 | unverified | [QR build and tests](https://github.com/Bilalmesk/uno/actions/runs/53052011373) passed. ZXing independently decoded a synthetic URL encoded with the same PNG routine. Live scan pending. |
| Passkeys with platform checks in the seven Desktop forks | `Telegram/SourceFiles/intro/intro_qr.cpp` in TDesktop-x64 372–439, AyuGram 383–455, exteragram and SereinGram 375–442, kotatogram 376–443, materialgram 374–441, exDesktop 423–482 | missing | Test unsupported platforms, cancellation and expired challenges. AyuGram distinguishes native failures at 415–416. |
| Account-aware back button and custom QR appearance | AyuGram `Telegram/SourceFiles/intro/intro_qr.cpp:297-299`, exDesktop same path 40–110 and 176–181, materialgram line 61 | missing | Test second-account navigation and scanner readability at multiple scales. |
| Group call join payload | Web A `src/lib/vibecalls/sdp/groupSdp.ts:8-76,79-93` extracts fingerprints, ICE parameters and media sources. This does not establish a relay. | blocked | See [BLOCKERS.md](BLOCKERS.md). Reject malformed SDP and verify the media and sharing transports separately. |

### Group calls and administration

Web A at `5ccf8da819` has separate paths for notifications and media.
Rows below refer to the pinned files under `src/api/`.

| Feature | Client and pinned source lines | Uno status | Test or remaining check |
| --- | --- | --- | --- |
| Scheduled group call notifications | Web A `gramjs/methods/calls.ts:241-253`, `gramjs/apiBuilders/calls.ts:102-138`, `types/calls.ts:17-42` | unverified | Live profiles offer subscription and cancellation. English and compact Arabic `test/ui/peer-profile.js` passed keyboard, pending, wrong-peer and zero capture/ICE checks. `internal/tg/call_reminder_test.go` covers replacement, rescheduling, retirement, no-op and readback. `internal/server/call_reminder_test.go` checks explicit choices. Live delivery needs test accounts. |
| Create, rename, discard and export speaker or listener invites | Web A `gramjs/methods/calls.ts:55-65,88-116,203-224` | missing | Test live management rights, a replaced call and private handling of links. Ordinary chat invites do not confer speaker rights. |
| Group roster paging, mute, volume, hands and video endpoint validation | Web A `gramjs/methods/calls.ts:67-86,118-142`, `gramjs/apiBuilders/calls.ts:44-100` | missing | Test offsets, departed peers, zero volume, explicit false values and invalid endpoint tokens. Existing profile tests require a zero-row metadata request. |
| Join as another peer, leave on unload, share and stop presenting | Web A `gramjs/methods/calls.ts:144-201,226-239,255-265` | blocked | No verified group TURN allocation. Join parameters and server updates cannot prove relay use. Keep both transports disabled. |
| One-to-one request, accept, confirm and discard | Web A `gramjs/methods/calls.ts:267-333,348-407`, `gramjs/apiBuilders/calls.ts:145-186,198-280`, `types/calls.ts:44-92` | partial | Uno rejects P2P even when offered. See `internal/remote/calls/protocol_test.go` and relay tests above. Test unload and reconnect with disposable peers. |
| Rating, debug prompts and SCTP configuration | Web A `gramjs/methods/calls.ts:334-346,409-416`, `gramjs/apiBuilders/calls.ts:17-42,187-196`, `types/calls.ts:8-15,65-69` | missing | Test explicit consent for feedback, refusal, malformed configuration and safe defaults. Do not send logs automatically. |

| Feature | Client and pinned source lines | Uno status | Test or remaining check |
| --- | --- | --- | --- |
| Reject direct candidates and strip related addresses | Web A `src/lib/vibecalls/utils.ts:26-45` defines helpers. It does not establish that they are used on every path. | done | One-to-one only. [Isolated relay proof](https://github.com/Bilalmesk/uno/actions/runs/53061792325) and [tests](https://github.com/Bilalmesk/uno/actions/runs/53061792310) exercise the product with synthetic peers. A peer offering only direct addresses cannot connect. Live interoperability unverified. |
| Group participant mute, gain, raised hands, streams and media capabilities | Web A `src/lib/vibecalls/types.ts:1-37`, `src/lib/vibecalls/index.ts:1-10`, `src/lib/vibecalls/utils.ts:3-24,47-51` | blocked | The profile has no media controls. Check signed source IDs, level calculation, gain, camera switch, speaker and noise suppression after proving routing. |
| Group transport and disabled placeholder tracks | Web A `src/lib/vibecalls/types.ts:50-73,94-126` and `src/lib/vibecalls/fallbackMedia.ts:3-18` | blocked | Verify local TURN credentials independently. Test disabled silent and black tracks without opening the microphone or camera. |
| Connectivity, speaker changes and per-endpoint video constraints | Web A `src/lib/vibecalls/group/dataChannelMessages.ts:1-45` declares the messages. | blocked | Test out-of-order speaker events, stage changes and video height limits with synthetic messages before attempting media. |
| Default permissions | Unigram `Telegram/ViewModels/Supergroups/SupergroupPermissionsViewModel.cs:22-63,97-198,435-466`, `Telegram/Views/Supergroups/SupergroupPermissionsPage.xaml:34-145` and `SupergroupPermissionsPage.xaml.cs:66-80,102-123,293-296` in the same directory | partial | Live supergroup profiles offer up to 19 individual controls. Public and linked groups omit pin and info changes. English and compact Arabic `test/ui/peer-profile.js` passed preview dependency, back, review, confirmation and refusal. `internal/tg/group_defaults_test.go` checks unrelated bits, stale policy, authority and readback. `internal/server/group_defaults_test.go` checks exact requests. Basic groups, bulk selection and live verification remain. |
| Exceptions, context menu and live restricted roster search | Unigram `Telegram/ViewModels/Supergroups/SupergroupPermissionsViewModel.cs:66-93,531-594`, `Telegram/Views/Supergroups/SupergroupPermissionsPage.xaml:246-286` and `SupergroupPermissionsPage.xaml.cs:39-60,300-325` | missing | Test rollback on refusal while searching, keyboard focus and row reuse. Full bans have separate controls. |
| Paid message price, estimated fee and booster thresholds | Unigram `Telegram/Views/Supergroups/SupergroupPermissionsPage.xaml:147-184,213-244` and `SupergroupPermissionsPage.xaml.cs:87-99,138-156,280-291` | missing | Test 1–9,000 Stars, 1–5 boosts, eligibility and explicit consent without spending real funds. |
| Slow mode, paid messages, boost exemptions and basic-group upgrade | Unigram `Telegram/ViewModels/Supergroups/SupergroupPermissionsViewModel.cs:370-433,468-525` | missing | Test authority, partial failure after a successful earlier write and explicit consent before any charge or upgrade. |
| Individual permission ceiling, custom expiry and rank preview | Unigram `Telegram/Views/Supergroups/Popups/SupergroupEditRestrictedPopup.xaml.cs:37-50,71-113,126-182,189-214`, `Telegram/Views/Supergroups/Popups/SupergroupEditRestrictedPopup.xaml:106-133` | partial | `TestRestrictionRequiresFiniteDurationAndExplicitActions` checks finite presets. Custom dates and rank preview missing. Live expiry unverified. |
| Group and channel log options, mixed selection and filtering by actor | Unigram `Telegram/Views/Supergroups/Popups/SupergroupEventLogFiltersPopup.xaml.cs:34-104,106-156,206-264,270-314` | partial | Uno filters by category. See admin log tests below. Test mixed selection, missing administrators, empty results, cursor reset and late replies when actor filters are added. |
| Role and chat-specific administrator controls | Unigram `Telegram/Views/Supergroups/Popups/SupergroupEditAdministratorPopup.xaml.cs:76-155,172-185,189-211` | partial | See grant editor tests below. Test channel title visibility, inherited permissions, guard bots, grouped counters and live rank preview separately. |

### Desktop login and account creation

| Feature | Client and pinned source lines | Uno status | Test or remaining check |
| --- | --- | --- | --- |
| Expired challenge and wrong password handling | Web K `src/pages/cards/PasswordCard.tsx:125-149,183-205`, `src/lib/appManagers/utils/account/retryWithFreshSrp.ts:3-23` | unverified | Reinvoke gotd once only on a spent challenge in the same active login. `internal/tg/password_challenge_test.go` covers direct success, expired twice, invalid password, changed password, throttling, transport failure, cancellation and retirement. Live Telegram challenge expiry requires a controlled test account. |
| Show password, prevent blank submissions and respect flood waits | Web K `src/components/passwordInputField.ts:12-48`, `src/pages/cards/PasswordCard.tsx:151-166,183-216,259-276` | done | English and Arabic Chromium `test/ui/qr-login.js` exercised native validation, masking, preserving spaces, duplicate submission, a two-second wait, translated refusal and field cleanup on exit. |
| Return from password to phone entry | Web K `src/pages/cards/PasswordCard.tsx:277-284` | unverified | English and Arabic `test/ui/qr-login.js` exercised focus, clear and remask, and refusal during submission. `internal/tg/login_back_test.go` checks local cleanup, notification and refusal after retirement. Fresh phone sign-in after leaving a live challenge remains unverified. |
| Hint refresh and email recovery | Web K `src/pages/cards/PasswordCard.tsx:63-123,218-245`, `src/pages/cards/EmailRecoverCard.tsx:30-68,71-92` and Desktop `Telegram/SourceFiles/boxes/passcode_box.cpp:1260-1388,1474-1525,1592-1636` | partial | Initial hint only. Test masked email, six-digit entry, cancellation, expiry, refusal and warning before loss of Passport data. Never interpret Back as permission to reset. |
| Local passcode, change, confirmation and throttling | Desktop `Telegram/SourceFiles/boxes/passcode_box.cpp:208-228,344-477,758-814,845-868` | missing | Test failed attempts, empty, identical and mismatched entries and secure storage failures. Keep distinct from the Telegram password. |
| Cloud password changes, email confirmation and Passport preservation | Desktop `Telegram/SourceFiles/boxes/passcode_box.cpp:598-756,815-844,871-891,998-1074,1084-1228,1638-1706` | missing | Test hint equality, email skip warning, invalid and expired codes, resend, protected data preservation and cancellation. No live mutation attempted. |
| Pending resets and ownership transfer prerequisites | Desktop `Telegram/SourceFiles/boxes/passcode_box.cpp:61-190,1708-1732` | missing | Test delay formatting, no password, recent session and recent password changes with synthetic errors. |

All paths in this table are relative to `Telegram/SourceFiles/intro/`. The
[ledger](AUDIT_PROGRESS.md) identifies the exact eight revisions. Ranges are
inclusive and refer to the matching fork.

| Feature | Client and pinned source lines | Uno status | Test or remaining check |
| --- | --- | --- | --- |
| Hint, invalid password, throttling and renewed challenges | `intro_password_check.cpp` in Telegram Desktop, TDesktop-x64, AyuGram, exteragram and SereinGram 63–70, 144–202, 367–411. Kotatogram 58–65, 139–197, 362–406. materialgram 62–69, 143–201, 366–410. exDesktop 65–72, 146–204, 369–413. | partial | `internal/tg/manager.go:1285-1298,1331-1341` and `test/ui/login.js:58-60` cover hint and submission in conjunction with the QR handoff fixture. Test flood handling and expired challenges separately. Live password unverified. |
| Masked email, recovery code expiry and Passport data loss confirmation | `intro_password_check.cpp` in Telegram Desktop, TDesktop-x64, AyuGram, exteragram and SereinGram 234–281, 298–329, 387–399. Kotatogram 229–276, 293–324, 382–394. materialgram 233–280, 297–328, 386–398. exDesktop 236–283, 300–331, 389–401. | missing | Test cancellation, invalid codes, expired recovery and confirmation before any destructive operation. No recovery request sent. |
| Name order, photo selection, sign-up errors and required terms popup | `intro_signup.cpp` in Telegram Desktop, TDesktop-x64, AyuGram and exteragram 28–74, 113–208. SereinGram 31–77, 116–211. Kotatogram 30–70, 109–203. materialgram 30–76, 115–210. exDesktop 28–76, 115–210. | partial | Uno uses first and last name in `web/static/index.html` and `internal/tg/manager.go:1300-1329`. `test/ui/login.js:39` maps the form. No live registration performed. Check required terms acceptance, localized tab order, photo choice, repeat submits and invalid name focus. |

## 1. Account and sign-in

| Feature | Status | Notes |
| --- | --- | --- |
| Phone number login | done | `auth.sendCode` → `auth.signIn`, driven step by step from the UI |
| Login code delivered in-app or by SMS | done | Whatever Telegram chooses; no fallback to a call yet |
| Two-step password (SRP) | unverified | `auth.checkPassword` through gotd's helper. See Web K challenge and form checks above. Live sign-in pending. |
| Session persistence across restarts | done | `session.json`, 0600, reused instead of re-login |
| QR-code login | unverified | Desktop `Telegram/SourceFiles/intro/intro_qr.cpp:449-568` and Web A `src/components/auth/AuthQrCode.tsx:74-108,148-180`. Uno exports and renders locally, refreshes on approval or expiry, imports after a DC switch and uses the existing password and account checks. See `internal/tg/qr_login.go`, `internal/tg/qr_login_test.go`, `internal/server/qr_login_test.go` and `test/ui/qr-login.js`. English and Arabic fixture tests cover expiry, cancellation, stale replies and two-step handoff. A live scan needs a second authorized test device. |
| Multiple accounts side by side | done | Separate session, drafts, settings, cache and download queue per profile; only the selected account connects. `internal/accountset`, the switcher on the account portrait, and `test/ui/account-switcher.js` and `test/ui/send-scope.js` |
| Active sessions list / terminate others | done | Settings → Account lists Telegram's `account.getAuthorizations` sessions (device, app, IP, last active) with this device marked, and ends any other through `account.resetAuthorization`; the current session ends through Sign out. `internal/tg/sessions.go`, `test/ui/account-sessions.js` |
| Profile editing (name, bio) | done | Settings → Edit my profile, `internal/tg/my_profile.go`, `test/ui/my-profile.js`. Editing the **username** is not there yet |
| Change phone number | missing | `account.changePhone` |
| Delete account | missing | `account.deleteAccount` |
| Log out | done | Uno asks Telegram to end the session and attempts to clear the local session, cache and cached media. This cleanup is not for files already saved to your Vault downloads folder. If offline, local cleanup does not revoke the session on Telegram. Check **Settings → Devices** in Telegram if sign-out was not confirmed. See `internal/tg/logout.go`. |

## 2. Chat list

| Feature | Status | Notes |
| --- | --- | --- |
| Chat list with last message and time | done | Sorted by activity, pinned first |
| Unread counters | done | Tabs count unread chats. **Mark all as read** applies to the current tab without a confirmation prompt. The All tab excludes archived chats. See `test/ui/mark-all-read.js`. |
| In-app notifications | done | The panel in the chat-list header keeps the latest 30 alerts, excluding muted chats and the open chat, and names the account each one came from. Selecting an entry opens that chat at the exact message, after checking the entry belongs to the signed-in account, and a switch or a sign-out empties the panel and withdraws the Windows toasts that went with it. See `test/ui/notifications.js`. |
| Folders (All / Unread / Groups / Channels) | done | Telegram's own folders are read through `messages.getDialogFilters` (`internal/tg/folders.go`), kept current by folder updates, drawn either above the chat list or in the side rail, with folder links and the Add Folder dialog (`internal/server/folder_link.go`, `test/ui/chat-folders.js`, `test/ui/folder-presentation.js`) |
| Folder icons | done | Every folder in the rail draws a mark of its own. The folders Telegram supplies (Unread, Personal, Bots, Groups, Channels) are read from the filter's own rules rather than its title, so a folder activated in Arabic draws the same icon as one activated in English, and a folder of the account's own gets a stable mark from the palette with no two folders sharing one while the palette has room. A folder with no rules yet draws a plain folder. An icon can be set per folder from the folder menu, is remembered per profile and tied to the folder's title, and **Use Telegram icon** gives the folder back its own drawing. The palette is the app's own stroke drawings: no icon font, nothing fetched. Local only - nothing here writes to the Telegram filter. `test/ui/folder-icons.js`. |
| Pinned chats | done | Displayed, ordered, and pinned or unpinned from the chat menu through `messages.toggleDialogPin` (`internal/tg/dialog_actions.go`, `test/ui/folder-context-menu.js`) |
| Avatars | done | Downloaded once, cached, initials as fallback |
| Mute / unmute | done | The chat menu changes the Telegram notification setting for that chat via `account.updateNotifySettings`. See `internal/tg/dialog_actions.go` and `test/ui/chat-actions.js`. |
| Archive | done | Uno syncs Telegram folder 1 separately so previously archived chats appear. The chat list has an Archive shortcut with a chat count and a folder tab with an unread badge. Use the back button to return. Move chats from the row or menu with `folders.editPeerFolders`. See `test/ui/archive-section.js`. |
| Drafts | partial | Uno restores per-chat drafts from local storage and sends draft text to Telegram through `messages.saveDraft` for the active account and chat. Drafts from other devices are not loaded into Uno's composer, and reply targets are not synced. |
| Chat-list right-click menu | done | Open, mark read/unread, archive/unarchive, pin/unpin outside custom folders, and mute/unmute. Clear history, delete and leave require confirmation where offered. |
| Swipe / keyboard navigation | done | Ctrl+K search and Esc; focused chat list uses arrows, Home/End, PageUp/PageDown for a screenful, Enter/Space, and type-ahead by name (letters accumulate, a repeated letter walks the matches). A horizontal drag left on a chat row with a non-mouse pointer archives that chat, through the same action the row's archive button uses; a vertical drag stays the list's, and a mouse drag is left alone because it is a selection gesture. Rows declare `touch-action: pan-y` so the browser gives a horizontal drag to the page. Verified with Chrome's touch-input pipeline in `test/ui/chat-row-swipe.js`, not on a physical touchscreen, with a pen, or in another browser |
| Chat preview on hover | done | Resting the pointer on a chat row draws a card with the name, the last message, the time, the unread count and the mute state, from data the list already holds; it fires no request and leaving hides it. The card is bounded by CSS at a narrow window, which no harness asserts. See `test/ui/chat-hover-preview.js` |
| Online / last-seen status | done | Online, last seen recently, within a week, within a month, and an absolute last-seen time, in the chat header and the list; live `status` events from `internal/tg/data.go` |

## 3. Messages

| Feature | Status | Notes |
| --- | --- | --- |
| Send text | done | Optimistic bubble, replaced by the server copy |
| Receive in real time | done | `updateNewMessage` over SSE |
| History paging | done | Scroll to the top loads 50 at a time |
| Edit a message | done | Pencil on your own text messages loads the text into the composer; Enter saves, Esc cancels. Incoming edits update in place |
| Delete a message | done | Your own messages carry a delete action that revokes for everyone; incoming deletes drop from the cache |
| Reply | done | Hover a message, press reply, the composer shows the target and the sent message carries it; quoted replies render in the bubble |
| Forward | done | Search by name or username, pick Saved Messages even before its first dialog, and forward up to 100 messages. Schedule a forward at least one minute ahead in local time. Silent delivery, hidden authors and caption removal use Telegram’s own flags. Removing captions also hides authors. See `test/ui/send-scope.js`. |
| Forwarded source on a message | done | A forwarded post says where it came from on its own line above the text, never inside it: the original channel or person's name, resolved from the local peer cache so a rename shows up, a hidden author's name as plain text, and a bare "Forwarded message" when the source cannot be named. A message that was not forwarded shows no header. See `test/ui/forwarded.js` |
| Copy text | done | Hover action copies the message text to the clipboard |
| Select multiple | done | Selection mode with Shift+click and Shift+arrows across rendered messages, a checkbox per message and a bar offering Forward, Copy and Delete for me / for everyone; `test/ui/message-selection.js` and `test/ui/delete-scope.js` |
| Message formatting (bold, italic, code, links) | partial | Rendered from the server's entities: bold, italic, underline, strike, inline code, pre, quote, spoiler, mentions, links. The composer supports bold (Ctrl+B), italic (Ctrl+I), underline (Ctrl+U), strike (Ctrl+Shift+X or Ctrl+S), inline code (Ctrl+M), code blocks (Ctrl+Shift+B), spoilers (Ctrl+Shift+P) and quotes (Ctrl+Shift+Q). Ctrl+Shift+N clears styles within the selection. Plain URLs rely on Telegram detection. See `test/ui/composer-format.js`. |
| Link previews | partial | The card is drawn inside the bubble under the text: the page's picture, its site name, its title and up to two lines of description, and the whole card opens the page through the app's own link handler. The picture's band is laid out from the page's proportions before any byte arrives, so a late picture moves nothing; a page with no picture is a card of words, a page with nothing but an address is a caption, and a page whose picture will not load loses the band rather than showing a grey box. The picture is fetched from the message's own media (`WebPage.Photo`), and a preview Telegram is still making stays a quiet line until it resolves. `test/ui/link-preview.js` |
| Emoji and sticker picker | partial | [v0.1.80](../releases/v0.1.80.md) added a sticker picker beside emoji. Browse installed packs, recent and favorite stickers. Search by word or emoji, manage favorites, clear recent stickers, round sticker corners and optionally confirm before sending. Escape closes the picker and returns focus to the composer controls. [Picker tests](../test/ui/stickers.js) cover English and Arabic. Arrow keys move between emoji, Home/End jump to the first/last one, and Enter or Space inserts it. Escape closes the picker without canceling an edit. |
| GIFs | partial | Browse saved GIF thumbnails, send a saved GIF or remove it with confirmation. Adding a GIF to the collection from chat remains open. Received GIFs play inline (`test/ui/animations.js`). A gif in the chat carries pause/play and a speed cycle (1x, 2x, 0.5x) under the picture, with its state kept when you leave the chat and come back; a video sticker is left exactly as it was. See `test/ui/gif-controls.js` |
| Voice messages | partial | Played in the bubble by the page's own player: one control on the start edge, the note's own peaks, a playhead that follows the sound, and elapsed and remaining under them. The bars are the envelope Telegram carries with the note (`documentAttributeAudio.waveform`, one byte per slice, 0..31, in `media_json.waveform`) or the peaks this device kept from its own recording, one bar per slice; a note carrying neither draws no bars at all and its slot fills in when the audio has been decoded, because a shape derived from the message id is indistinguishable from a real one. The audio element is inside the player with no chrome of its own and stays the source of truth for the length and the position: the playhead is read on an animation frame, so it moves with the sound instead of stepping four times a second. A click seeks without starting playback, a drag paints where the pointer is and writes nothing until it is released, the arrow keys move five seconds, PageUp and PageDown ten, Home and End go to either end, and the direction follows the window so a right-to-left window seeks the way it reads. The playhead sits on the progress edge, not on the fixed end, in either direction, and a cancelled pointer puts the marker back where the audio actually is. The slider is named for the note it belongs to (its sender when the bubble shows one, otherwise the chat) rather than just "audio". The microphone recorder supports confirmation before upload and discards the recording on cancel. See `test/ui/voice-send.js`. See `test/ui/audio-player.js` and `test/ui/audio-scrub.js` |
| Round video messages | partial | Received and playable; no recorder |
| Photo and file attachments | done | Multipart upload, photos sent as photos, everything else as files |
| Albums | partial | Received photos and videos with the same `grouped_id` appear together with an item count. Each keeps its own caption. This covers viewing, not composing albums. See `internal/tg/album_test.go` and `test/ui/albums.js`. |
| Polls, quizzes | partial | A poll draws its question, its answers with voter counts and shares, and says when it is a quiz, closed, multiple-choice, subscriber-only, or only partially published. You can vote from the card and retract your vote. **Gap:** a poll whose results are hidden until it closes reads as "0 votes" instead of saying the results are withheld (#264), and no real poll with withheld results has been captured. See `test/ui/poll-card.js`. |
| Location and contact sharing | done | A shared contact shows the name and number. A location shows its coordinates including a zero, says when it is a live location being shared for a while, and links to a map only when the coordinates are complete. A venue shows its title and address. A dice message shows the game and the number it landed on. A chat row draws the detail; the notification preview keeps it out and says "Attachment". See `test/ui/media-cards.js`. |
| Scheduled messages | partial | Right-click a chat header (or press Shift+F10 there) → **Scheduled messages**. Refresh to see the latest queue in local time, including reminders in Saved Messages. This [read-only snapshot](https://core.telegram.org/method/messages.getScheduledHistory) shows up to 200 entries. You can schedule forwards from the destination picker. Queue editing, sending now and scheduling new text remain open. See `test/ui/scheduled.js`. |
| Silent messages | done | The composer carries a send-without-sound mode: it shows when it is on, stays on until it is turned off, and every send while it is on asks the core for a silent message, retries included. A message sent with the mode off carries no flag. Telegram's notification behaviour for the other side is not captured here, so this is the request, not the delivered quiet. See `test/ui/silent-send.js` |
| Message effects | done | `messages.sendMessage` carries an effect id chosen from `messages.getAvailableEffects`. The picker sits beside the composer, the chip says what the next send will carry, and the effect is spent with that message rather than riding along on the next one. Text sends only: a media send does not carry one yet. `test/ui/message-effect.js` |
| Message menu preferences | done | Appearance lets a profile hide actions or reserve them for Ctrl+right-click or Shift+F10. Select stays available. Permissions still depend on the message. See `test/ui/message-context-menu.js`. |
| Reactions | done | Appearance can hide counts independently in direct chats, groups and channels. Counts shown in the bubble, a picker on the message, your own reaction marked, and custom emoji reactions gated on a premium account (`test/ui/custom-reaction-gate.js`) |
| Pinned message banner | done | The chat's pinned message shows as a bar above the history, read from `dialog.pinned_message`, with the message's text or, for media, what kind of media is pinned. Jumping to it pages back to the pin even when it sits outside the loaded window. `internal/tg/pinned.go` and `test/ui/pinned-banner.js`. Unpinning the newest pin clears the banner even when older pins remain |
| Jump to message / message links | partial | Search results and quoted replies jump to the message. Supported public and private `t.me` post links open in Uno when the account has access. See `test/ui/quote-jump.js` and `test/ui/link-navigation.js`. |
| Unread divider and "new messages" jump | done | A divider above the first unread message, and a jump button back to the newest one (`test/ui/unread-boundary.js`) |
| Typing indicator | done | `typing`, recording, uploading and sticker updates draw in the chat header and expire |
| Read receipts and ticks | done | Outgoing messages carry a tick: one for sent, two for read, updated live by `updateReadHistoryOutbox` |

## 4. Media

| Feature | Status | Notes |
| --- | --- | --- |
| Photo viewer with zoom | done | A photo opens in its own in-app viewer over the dimmed chat, with the full image, a retry when it does not arrive, its name, and a menu. [Viewer controls](VIEWER-AUDIT.md) include rotate left (Ctrl+R), zoom in, zoom out and fit. Rotation lasts for the current image only. A double-click zooms to 200%, the wheel zooms around the pointer, the + and - keys step between 100% and 400%, a zoomed photo can be dragged, and 0 fits it back. The pan is bounded per axis by the rendered photo, so a drag stops with the photo's edge on the window's edge and an axis the photo does not fill stays centred, and the bounds are re-applied after a resize or a new photo. A zoom badge says the current size and the next photo opens fitted. Pinch and trackpad gestures are not implemented. See `test/ui/viewer-zoom.js` |
| Photo gallery navigation | done | The viewer steps through the chat's own pictures: previous and next buttons, a counter that reads the position among the pictures this chat has loaded, and the left and right arrow keys. The ends stop rather than wrap, each picture opens fitted rather than where the last one was left, and a one-time, deleted or no-forwards row, a non-image payload and a video sticker are left out of the run. The run is the pictures of the open chat in the order the chat holds them, not a separate list. See `test/ui/gallery-nav.js` |
| Inline video playback | done | A video is a poster card; pressing the card opens the player window, which fills the screen with the picture, offers fullscreen, hides its bar while it plays, resumes where you left off with a chip that starts it over, offers a named next episode that plays only when it is chosen, and carries a sleep timer. The bubble keeps its own inline control for playing without the window. The next-episode offer names the candidate it has; it does not announce a countdown and does not claim the candidate is the right episode, because a matching title and year are not proof of identity. See `test/ui/video-player.js`, `test/ui/video-resume.js`, `test/ui/video-next-episode.js` and `test/ui/video-sleep-timer.js` |
| Audio playback | done | Plays in the bubble through the same player a voice note uses, with its name and length kept above the wave; nothing is downloaded until it is pressed |
| Streaming while downloading | partial | A video or audio file plays while it arrives: the playback route answers at once with the file's real length and the fetch running behind it, the loopback media server answers ranges against that length, and a range that has not arrived yet waits for those bytes instead of reporting the end of the file. The last part is fetched first, so an mp4 that keeps its index at the end can start without waiting for the front, and the card's ring and the player's poster ring fill with the bytes that are here rather than turning. A wait that fails retries the fetch three times before the reader is told, and a reader whose request has gone starts no fetch. Two limits: a media that does not report its size still downloads whole before it plays, and the percentage counts bytes here, so with the tail fetched first it can run slightly ahead of the sequential front. Seeking is answered rather than refused: a seek into bytes that have not arrived asks for them and waits, then plays from there, and a playback that stalls that way shows a ring on the player rather than a frozen picture. A fetch for a position nobody is waiting on is stopped, so scrubbing across an unarrived stretch does not leave a download behind at every place it passed. See `internal/tg/media_stream.go`, `internal/stream` and their tests |
| Save as / open with | partial | Video, photo and sticker save through the shell's native save (`internal/nativeexport`, `test/ui/video-save.js`). There is no open-with |
| Media cache with dedupe | done | One row per message, path reuse on repeat views |
| Vault All channels overview | done (main only, not v0.1.82) | Lists the current account's channels and groups with a dialog, indexed entries or retained scan record; indexed posts and variants, known bytes, unknown-size variants and scan state. Selecting a row opens that Vault; the overview itself does not start a scan. See `internal/server/vault_channels_test.go`, `internal/store/vault_channels_test.go` and `test/ui/vault-channels.js`. |
| Thumbnail-first loading | done | Small size fetched for bubbles |
| Auto-download rules | partial | Settings → Storage exposes video and voice-note switches (both on by default), with a 1–2000 MB limit (10 MB default). The core's default policy also permits photos and disables files. Automatic full-media requests must be for an enabled kind with a known positive size at or below the limit; this is an eligibility gate, not a promise to proactively fetch every eligible item. Cached copies and thumbnail requests are not refused by this gate. Per-network and per-chat rules are not exposed. See `internal/tg/autodownload.go`, `internal/tg/autodownload_gate_test.go` and `test/ui/auto-download-settings.js`. |

## 5. Groups and channels

| Feature | Status | Notes |
| --- | --- | --- |
| Group chat with sender names | done | Sender resolved from the entity cache |
| Channel posts | done | Same path as groups, `post` flag respected |
| Member list | done | The roster opens from the chat header, one page of up to 200 members from `channels.getParticipants`, with the one-page limit documented as a deliberate first cut. `internal/tg/peer_members.go` and `test/ui/member-list.js` |
| Admin actions (ban, promote, pin) | partial | See the manual ban review above. See the grant editor below for promotion. Pinning still needs its own permission and mutation tests. |
| Inspect administrator rights, titles and promoter | partial | Web A `src/components/right/management/ManageChatAdministrators.tsx:62-75,97-111` and `ManageGroupAdminRights.tsx:150-155,248-266,342-526,554-565`. Uno reads reported channel and supergroup grants for the current roster page. `internal/tg/peer_members_test.go` checks projection and `test/ui/member-list.js` checks keyboard disclosure, text safety and English/Arabic labels. Live data unverified. A dedicated admin list remains missing. Editing is limited to eligible people in the current roster. |
| Promotion, changing grants and custom titles, dismissal | partial | Unigram `Telegram/ViewModels/Supergroups/SupergroupEditAdministratorViewModel.cs:57-149,570-675,784-807` and Web A `src/components/right/management/ManageGroupAdminRights.tsx:175-203,268-320,554-626`. Members offers edits on the current roster if it includes the acting owner or authorized admin. Uno checks live rights and a one-use review before submission. `internal/tg/admin_edit_test.go` covers the grant ceiling, revoked authority, title clearing, dismissal, promotion, forums and broadcasts. `internal/server/admin_edit_test.go` checks ambiguous requests. `test/ui/member-list.js` passed 80 English and Arabic checks across the combined panels. A separate 390 × 600 browser fixture with 14 available grants passed 88 checks including scrolling. Bots, unsupported grants, self edits and ownership changes are excluded. Live edits unverified. |
| Combined message and story checkboxes | missing | Unigram `Telegram/ViewModels/Supergroups/SupergroupEditAdministratorViewModel.cs:206-316`. Uno has individual controls. Test mixed selection and partial grant authority. |
| Ownership transfer and password age checks | missing | Unigram `Telegram/ViewModels/Supergroups/SupergroupEditAdministratorViewModel.cs:159-203,701-782`. Test with synthetic password, session age and refusal fixtures. |
| Guard bot replacement and join-request delegation | missing | Web A `src/components/right/management/ManageGroupAdminRights.tsx:205-246,627-662`. Verify rights intersection and confirmation before replacement. |
| Channel signatures and author profiles | missing | Web A `src/components/right/management/ManageChatAdministrators.tsx:59-60,77-91,153-176`. Verify post permission and dependent profile toggle. |
| Admin log | partial | Unigram `Telegram/ViewModels/DialogEventLogViewModel.cs:33-100,114-201,241-360`. Web A `src/components/right/management/ManageChatAdministrators.tsx:116-124` disables its entry. Uno shows the actor, local time and event summary under Members for channels and supergroups. Filters cover rights, membership, messages and calls. `internal/tg/admin_log_test.go` checks projection, refusals and 64-bit cursors. `internal/server/admin_log_test.go` checks session retirement. `test/ui/member-list.js` passed English and Arabic paging, filtering, plain text and refusal tests. Live data unverified. |
| Filter by administrator, search log text and display rights differences | missing | Unigram `Telegram/ViewModels/DialogEventLogViewModel.cs:35-99,136,381-482,483-699,700-847`. Test that a filter change resets pagination. Check old and new grants separately. |
| Deleted and edited message previews in the log | blocked | Unigram `Telegram/ViewModels/DialogEventLogViewModel.cs:848-875`. Requires a protected-content review. Only summaries reach the UI. See [BLOCKERS.md](BLOCKERS.md). |
| Promote, restrict and ban from member search | missing | Unigram `Telegram/ViewModels/Supergroups/SupergroupChooseMemberViewModel.cs:20-44`, `Telegram/Views/Supergroups/Popups/SupergroupChooseMemberPopup.xaml.cs:48-58,73-144,197-209` and `Telegram/ViewModels/DialogEventLogViewModel.cs:917-948`. Test stale identities, live permissions and rejection before any write. |
| Active and revoked links, creator totals, editing, rotation and deletion | missing | Unigram `Telegram/ViewModels/Chats/ChatInviteLinksViewModel.cs:59-144,146-168,195-272,313-338,373-399`. Test date plus link cursors, owner scope and replacement of a revoked primary link. |
| Invite links | partial | Preview an invite before joining. The card shows the member count and verified, scam or fake flags when supplied. Creating an invite is a separate feature. See `internal/tg/chat_invite_test.go` and `test/ui/link-navigation.js`. |
| Invite creation from Join requests | partial | For supergroups and channels, open Join requests → Create invite link after an authorized list read. Default is one day and one use. Approval excludes a use cap. Links are never automatically shared. |
| Create named, expiring and approval-only invites | unverified | Unigram `Telegram/Views/Chats/Popups/ChatInviteLinkPopup.xaml.cs:40-78,123-166,188-207,317-376`. Uno checks the current account and live invitation right on creation. `internal/tg/create_invite_test.go` checks RPC constraints, stale responses and refusals. `internal/server/create_invite_test.go` checks ambiguous limits. English and Arabic `test/ui/join-requests.js` checks explicit submission. Live export needs a test channel with admin rights. |
| Edit and subscription invites, custom expiry date | missing | Unigram `Telegram/Views/Chats/Popups/ChatInviteLinkPopup.xaml.cs:80-106,144-161,210-296`. Test edits separately from creation and confirm charges before implementing paid invites. |
| Topics / forums | partial | A forum's topics are read from Telegram (`messages.getForumTopics`, `internal/tg/forum.go`), chosen from a bar above the conversation, and the window then shows that topic's own messages: a sibling topic's live message is not appended to it, and the chosen topic is retired when the account or the session changes. The bar draws the topic's own unread count and its unread line from the topic's own read floor (`ForumTopic.read_inbox_max_id`), not from the forum's marker, and draws no line at all in the states where that floor cannot prove where reading stopped. **Gaps:** a chosen topic is read-only - no send, no reaction, no delete, and the menu offers only what reads or exports; a topic does not catch up while it is open; and reading a topic moves nothing on the server, because there is no per-topic read call in this layer, so the forum's own badge is untouched by it. See `test/ui/topic-bar.js`, `test/ui/unread-floor-state.js` and `internal/tg/forum_test.go`. |
| Comments on posts | partial | In v0.1.82 a post's comment button opens the linked discussion at the post's copy via `messages.getDiscussionMessage`. Main adds checks of the source channel and discussion root. See `internal/tg/discussion_test.go` and `test/ui/channel-comments.js`. |
| Join / leave | partial | **Request to join** leaves the composer locked while approval is pending. Reopen the channel to check for approval. Leaving a basic group also clears its history for your account, and leaving a channel or supergroup now asks Telegram for the same clear; a refused clear is logged and does not undo a leave that already happened. See `internal/tg/channel_join_test.go` and `internal/tg/dialog_actions.go`. |

## 6. Calls and stories

| Feature | Status | Notes |
| --- | --- | --- |
| One-to-one voice and video calls | partial | A verified account can start a call to an eligible user after confirmation. Native video also requires one-time camera consent. Uno rejects non-relay candidates and refuses the call if Telegram provides no usable TURN relay. Telegram’s relay sees both endpoints. Outgoing relay candidates redact related address metadata to the protocol's privacy values without altering the relay endpoint. Synthetic IPv4 and IPv6 signaling tests check that boundary; the loopback TURN test establishes a relay connection. Live Telegram calls remain unverified. Incoming calls and Telegram reflector endpoints (`peer_tag`) are unsupported. The `calls_hold` build disables calls and `calls_on` is for manual verification. |
| Group call details | partial | Web A `src/components/calls/group/GroupCallTopPane.tsx:48-75,100-114,122-130`. Uno shows participant count or scheduled time and title in live profiles. `internal/tg/group_call_info_test.go` checks metadata isolation and discarded calls. `test/ui/peer-profile.js` passed in English and compact Arabic with ICE and capture guards. Live results and header avatars unverified. |
| Group audio, video and sharing | blocked | Web A `src/lib/vibecalls/group/groupCall.ts:1127-1176,1264-1355`, `src/components/modals/joinGroupCall/JoinGroupCallModal.tsx:29-50`. No proven relay-only group transport. See [blockers](BLOCKERS.md). No join or presentation action is enabled. |
| Speaker, noise suppression, per-user volume and camera switch | missing | Web A `src/lib/vibecalls/group/groupCall.ts:301-321,338-372,432-464,1059-1107`. Test with simulated tracks and hardware after transport validation. |
| Group admin mute and leaving on another device joining | missing | Web A `src/lib/vibecalls/group/groupCall.ts:776-798`. Test all local streams stop and only the current call is retired. |
| Stories | partial | Active stories from contacts and subscribed channels appear in a compact shelf above the chat list (hidden when empty), separate from chat folders. Every viewer open starts with the Ghost choice (View normally, View as ghost, Cancel/Escape); the choice applies to all stories from that author in this viewer until it closes (react or reply still marks a story viewed server-side). Hide-read receipts also suppress the ordinary path's story receipt, and with hide-read on both buttons send no receipt so only the view count differs. Normal viewing advances the read floor only through contiguous displayed stories; ghost viewing sends no `stories.readStories` or `stories.incrementStoryViews`, the same local mechanism as hidden message read receipts. Viewer covers photo/video, captions, progress, pause, mute, keyboard, focus return, expiry, reduced motion and EN/AR; media stays in memory only. No posting, editing, reactions or hidden-story mixing. `internal/tg/stories.go`, `test/ui/stories.js`. |

## 7. Settings

| Feature | Status | Notes |
| --- | --- | --- |
| Themes | done | Eleven: Telegram Dark, Telegram Light, Uno, Graphite, Parchment, Tideline, Fern, OLED, Warm Light, Uno Mint and Cinema. Chosen in Settings and remembered per profile on this device. `test/ui/theme-state-contrast.js` checks selected interface states in all eleven; `test/ui/chat-contrast.js` checks message contrast in its nine-theme matrix. These are measured states, not a claim of complete accessibility. |
| Language selection | partial | English and Arabic in Settings, with the window mirroring for right to left. Static screens, chat list, composer, settings and the common messages are translated; the series view, the login explanations and error text from the core are still English. The Arabic was written without a native review. Telegram langpacks are not used |
| Notification settings | partial | Per-chat mute is available. The in-app alert list does not configure Windows notifications. |
| Keyboard shortcut editor | partial | Settings has a **Keyboard shortcuts** page listing the keys the app answers to today - search, close, send, list navigation, pinned chats (Ctrl+1 through Ctrl+8), adjacent chats (Ctrl+Page Up or Page Down), first and last chats (Ctrl+Alt+Home or End), type-ahead and the row menu - with what each one does. It is a reference, not an editor: the keys are not rebindable. See `test/ui/settings-shortcuts.js` |
| Proxy / MTProxy | done | Advanced holds one entry: MTProxy or SOCKS5, with an address, an MTProxy secret in base64 or hex, and SOCKS5 credentials. A proxy being switched on has to be usable when it is saved, and a stored proxy that cannot be built stops the connection instead of being routed around. Applies on the next connect. The test button dials the address and proves only that something answers; an MTProxy secret is proven when Uno connects. `test/ui/proxy-settings.js` |
| Client identity | done | Advanced: report to Telegram as Uno (the default) or as an Android client. It changes the initConnection device strings and nothing else about the account, and applies on the next connect. `test/ui/client-identity.js` |
| Data and storage | partial | Storage reports cached chats, downloaded files and cached media, with a separate clear-cached-media action and the auto-download controls above. See `test/ui/storage-clear.js` and `test/ui/auto-download-settings.js`. This is not a complete per-chat/per-media storage manager. |
| Settings control search | done | Settings search finds sections by control names and aliases in English and Arabic. Choosing a result focuses the control or its row without changing its value. See `test/ui/settings-search.js`. Arabic optional-vowel matching is tracked separately. |
| About screen with author and licence | done | Settings → About |

## 8. Search

| Feature | Status | Notes |
| --- | --- | --- |
| Search across cached messages | done | SQLite FTS5, prefix matching, Ctrl+K |
| Search inside one chat | done | Ctrl/Cmd+F or chat search button filters the local cache |
| Server-side global search | partial | `contacts.search` for the public directory, chosen as its own scope in the palette and never reached by typing alone. It matches names and usernames, not message text, and it cannot be paged: Telegram has no offset and no total, so a reply that fills the page is reported as "showing the first N" rather than as the whole directory. A flood wait answers 429 with Telegram's own number and the page counts it down instead of retrying. The text of messages is searched on Telegram's side too, from the palette's third scope: `messages.searchGlobal` rather than `messages.search` with an empty peer, because the latter stops at private chats and basic groups and never looks inside a channel. It runs when the person presses Enter rather than on a keystroke, draws one page of 20 with the chat title, the sender and the date, opens the chat at the message, and reports a full page as "the first N" because Telegram gives no total. Matches with no text to show are counted rather than drawn. One page only: there is no paging, so a match past the first 20 is out of reach from here |
| Search filters (from, media type, date) | partial | The palette narrows its matches three ways: by attachment (All, Photos, Videos, Audio, Files, Links), by sender, and by date (Any time, Today, Last 7 days, Last 30 days). All three narrow the newest 40 cached matches, which the palette says rather than hides. The sender chips are built from the people who wrote the rows in the current window, so one sender offers no row at all, and your own messages are one sender. The chat is never used as the sender: a member whose account is not loaded is named by its kind and id ("User 4242"), two people who share a display name are told apart by username or by id, and a row says which is the chat (its title) and which is the sender (a "From" line). See `test/ui/search-filters.js`. Pushing any of these filters into the SQL is not there, so a match older than the newest 40 is still out of reach |
| Search results navigation | done | Arrow keys, Home and End walk the results and Enter opens the focused one; the rows stay real buttons, so Tab still works. The public directory walks the same way, with ArrowDown from the field entering its first row |
| Jump to the matched message | done | Opens a bounded cached window and highlights the exact result |

## 9. AyuGram's feature set

The forks add a lot, and the names do not all mean what they sound like. Each
row says what the feature actually does, whether other people can tell you are
using it (server-visible) or it only changes your own screen (local), whether
Uno has it, and whether it is legal under Telegram's API terms.

Scope matters more than the name. A local feature that only redraws your window
is safe to build and cannot surprise you. A server-visible one changes what the
other person sees, and that is exactly what API ToS 1.4 forbids: "preventing
last seen and online statuses from being displayed correctly", "tampering with
the 'read' statuses (e.g. implementing a 'ghost mode')", "preventing typing
statuses from being sent/displayed", "preventing self-destructing content from
disappearing". Enforcement lands on the api_id, which is yours.

### 9.1 Server-visible behaviour

Keeping deleted messages is in the app as two more switches in the same section,
both off until chosen. A message the other side deletes stays on the row, marked,
with its text and any downloaded media, and the interface draws it as deleted. A
message with a self-destruct timer is never kept: the store deletes it whatever
the switch says, because the timer is the other person's choice and section 1.4
names defeating it. An edit keeps only the last replaced text, shown as
superseded. Tested: the store rules (kept, marked, text intact, TTL removed,
ambiguous private-chat delete left alone) and the interface. Not tested against a
real account, and a private-chat delete can only be attributed when exactly one
cached chat holds that message id, which is a real limit rather than a detail.

Ghost mode is in the app as three switches under Settings, all off until chosen,
each with a line under it saying what it cannot do. The story choice is not one
of them: it is asked in the prompt before every story opens, carries the same
risk line there, and applies to that author's stories in that viewer. Offering
it without the Settings opt-in is a deliberate choice, not an omission. What is
tested is the manager: with the switch on, no read and no typing call is made,
and the settings survive a restart. What is not tested is a real account:
nothing here can log in, so no one has watched the other side stay unread. The
online switch can only ever say "offline", and Telegram can still show you online
for a while after you send something.


| Feature | What it actually does | Scope | Status | Legal |
| --- | --- | --- | --- | --- |
| Ghost mode: don't read | Suppresses `messages.readHistory`, so the sender never sees their ticks | server-visible | built, off by default, untested against a real account | Forbidden, ToS 1.4 |
| Ghost mode: don't send online | Sends `account.updateStatus(offline)` and never reports online | server-visible | built, off by default, untested against a real account | Forbidden, ToS 1.4 |
| Ghost mode: don't send typing | Suppresses `messages.setTyping` | server-visible | built, off by default, untested against a real account | Forbidden, ToS 1.4 |
| Ghost mode: don't read stories | Suppresses `stories.readStories`, chosen per story in the prompt before it opens; hide-read suppresses the ordinary path's receipt too | server-visible | built as the per-story choice, untested against a real account | Forbidden, ToS 1.4 |
| Read on interact | Reads a chat a second after you act, to look natural | server-visible | not built | Forbidden in effect: still hides reads |
| Anti-recall / message history | Keeps messages the other side deleted, and the text an edit replaced | local only | built, off by default, untested against a real account | Forbidden in effect, ToS 1.4 |
| Deleted-mark styling | Marks a message as deleted instead of dropping it | local | built, off by default | Fine |
| Expire button for self-destructing media | Re-opens TTL media before it burns | server-visible in effect | deliberately not built | Forbidden, ToS 1.4. A message with a TTL is deleted here too, never kept |
| Screenshots in secret chats | Allows screen capture in E2E chats | server-visible in effect | not built | Forbidden: breaks the secret-chat guarantee |
| Local Telegram Premium | Draws a premium badge on this device only; no limit moves and nothing is sent | local only | built, off by default | Misrepresents a paid state if it did more, so it does nothing else |
| No copy/download restriction bypass | Ignores `noforwards` on protected content | server-visible in effect | not built | Forbidden: defeats content protection |
| Forward from restricted channels | Forwards posts whose channel disabled forwarding | server-visible in effect | not built | Forbidden |
| Message filters (hide ads, hide blocked users) | Filters what you see | local | not built | Fine: it changes your view only |
| Removed sponsored messages | Suppresses Telegram's ads | local | not applicable | Uno shows no ads at all. ToS 3.3 only requires ad support if you ship to app stores |

### 9.2 Local only, safe to build

| Feature | What it actually does | Status |
| --- | --- | --- |
| Streamer mode | Local Appearance toggle that blurs selected names, numbers and avatars. Message text stays readable, and blur is not redaction: check the screen before sharing. Nothing is sent to Telegram. | done (`test/ui/streamer-mode.js`) |
| Message shot | Draws one message, or a run of selected ones, as a picture: chat title, sender, time, text, the reactions that arrived and a quoted reply, with the background, the date, the header, the reaction row, the coloured sender names and the spoilers each switchable, and a theme that is the app's, a fixed light or dark, or a custom accent. Copy puts a PNG on the clipboard, Save downloads one. A message the core marks protected is not offered the action, and a picture is drawn into the shot only when the core allows it. See `test/ui/message-shot.js` | done (a photo inside the shot needs the core's permission per message, so a refused one is drawn as its label; the spoiler option shows text the chat hid, which is what it is for) |
| Wide messages | Off by default; the switch widens bubbles on this device only | done |
| Show peer ID in profile | Optional local Appearance toggle, off by default, displays only the numeric peer ID as a decimal string; never an access hash. | done (`test/ui/peer-id.js`) |
| Mono font / font customisation | Local message font (System or Monospace) and text size (13–18 px); code remains monospace. Bubble radius and tails have separate controls. Custom font families and spacing are not exposed. | part (`test/ui/message-appearance.js`) |
| Application icon picker | Swaps the window icon | planned |
| Context menu customisation | Choose which actions appear | planned |
| Colourful replies removal | Drops the coloured quote background | done (a reply is a bar, a name and the text; a faint tint only on hover) |
| Similar channels removal | Hides that block in profiles | done (nothing to hide: the peer profile dialog draws a name, a kind, a photo and its rows, and no recommendations request is made anywhere in `web/static` or `internal/`) |
| Folder counter removal | Hides per-folder unread counts | done (not drawn; the count stays in the tab's accessible name) |
| "All Chats" folder removal | Hides the default folder tab | planned |
| Message details: sticker/emoji pack author | Shows who made a sticker | planned |
| Stickerpack author retrieval | Opens the pack owner's profile | planned |
| GIF media controls | Play, pause and speed on a gif in the chat; seeking is not there, because a gif loops and a position in it means nothing | part (play/pause and speed) |
| Service message time | Timestamps on "X joined" rows | done (they already carry one; measured at main 40eb2852) |
| Voice and round-video seeking | Scrubbing inside a voice note, and inside a round video message | done (a waveform in a voice note; a strip over the bottom of a round video, the position kept for the next play) |
| Top-centre notifications | Native-feeling toast placement | planned |
| Read all chats button | One click to mark everything read | part (Mark all as read covers the current tab. All excludes archived chats. See [#294](https://github.com/Bilalmesk/uno/issues/294).) |
| Inline button callback view | Shows the raw callback data | planned |
| Reactions: show seconds | Timer on reaction display | planned |
| Jump to beginning | Loads the very first message | planned |
| Material-style switches | Animated toggles | part (CSS in place) |
| Fixed message tails | Bubble tails that stay put when grouped | done |
| Channel badge on senders | Marks messages sent as a channel | planned |
| Rounded stickers | Rounds sticker corners | done |
| Message field configuration | Composer size and behaviour | planned |
| Taptic feedback (macOS) | Haptic tick on actions | planned, platform-gated |
| Force-click media preview (macOS) | Peek at a photo without opening | planned, platform-gated |
| AyuSync | Syncs your local history across your own devices | planned, needs a server of our own |
| Custom edited/deleted marks | Your own labels for edits and deletions | planned |
| Spoof Client as Android | Reports an Android device in the initConnection strings | done, off by default |
| Reduce Network Activity | Stops fetching supporter badges, music covers, language packs and registration dates | not applicable: Uno makes none of those four calls, so there is nothing to stop |

### 9.3 What this means for switching from AyuGram

If you use AyuGram today, the things you would notice losing are the ghost
mode toggles, the saved history of deleted messages, and local premium. Those
are precisely the ones Telegram's terms forbid, and they are the ones that can
get your account restricted. Everything else on AyuGram's list, which is most
of what makes it pleasant to use, is local and Uno can have all of it.

## Milestones

These are work areas, not release dates. See the rows above for availability.

- **M1** - sign in, chat list, history, send text and files,
  media cache, search, live updates, themes.
- **M2** - message actions (reply bar, edit, delete, forward, copy, select),
  formatting and entities, album viewing and sending, stickers and emoji picker, typing and online
  status, read ticks, drafts.
- **M3** - media: in-app photo viewer, video and audio playback, streaming,
  auto-download rules; folders from the server, mute, archive, pinning.
- **M4** - groups and channels: members, admin actions, invite links, topics,
  comments; profile editing and session management.
- **M5** - QR login, multiple accounts, calls, stories, proxy, notifications,
  language packs.
- **Throughout** - the legal extras from section 9, and the installer work
  (signed .exe and .msi, auto-update).
