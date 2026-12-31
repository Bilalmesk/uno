# Manual client audit

Baseline is [CLIENT-AUDIT.md](CLIENT-AUDIT.md) at Uno `7f3ac235`. It pins the
eleven revisions and reports 55,442 text files. Its line counts, search
results and selected excerpts do not establish a full read of any file.
Keep those findings as leads. Use the source links in that table for the
full commit IDs. Paths below are relative to each pinned repository.

## Current checkpoint

31 reference paths read through EOF. All other paths remain incomplete.
The inventory covers 93,627 blobs including assets. The seven fork QR
implementations were reviewed side by side with identical lines aligned
and all differing lines shown. Each file was checked against its pinned blob.
The counts and resume instructions here supersede the earlier notes below.
Client behavior is based on source review. Uno tests use synthetic data.

| Client | Pin | Blobs | Read through EOF |
| --- | --- | ---: | ---: |
| TDesktop-x64/tdesktop | `a7dab9ad88` | 7,783 | 2 |
| AyuGram/AyuGramDesktop | `faba7eebce` | 8,069 | 2 |
| materialgram/materialgram | `bb524b361d` | 6,619 | 2 |
| Ajaxy/telegram-tt | `5ccf8da819` | 15,461 | 8 |
| morethanwords/tweb | `1ae8c3d000` | 11,748 | 1 |
| UnigramDev/Unigram | `89e59151c2` | 3,528 | 6 |
| kotatogram/kotatogram-desktop | `4561e1a33b` | 6,457 | 2 |
| telegramdesktop/tdesktop | `2955f0e9e3` | 7,936 | 2 |
| eltavine/SereinGram | `49acf83edf` | 8,531 | 2 |
| CoCisochki/exteragram-desktop | `96f90f3586` | 8,322 | 2 |
| metawka/exDesktop | `e5f576cd1c` | 9,173 | 2 |

Each of the eight Desktop repositories listed above has two full reads,
`Telegram/SourceFiles/intro/intro_qr.h` and `Telegram/SourceFiles/intro/intro_qr.cpp`.

Ajaxy files read through EOF

* `src/lib/calls/p2p/peerConnectionHost.ts` lines 1–218
* `src/components/auth/AuthQrCode.tsx` lines 1–210
* `src/components/right/management/ManageChatAdministrators.tsx` lines 1–193
* `src/components/right/management/ManageGroupAdminRights.tsx` lines 1–704
* `src/lib/vibecalls/group/groupCall.ts` lines 1–1355
* `src/components/calls/group/GroupCallTopPane.tsx` lines 1–133
* `src/components/modals/joinGroupCall/JoinGroupCallModal.tsx` lines 1–58
* `src/lib/vibecalls/sdp/groupSdp.ts` lines 1–93

morethanwords files read through EOF

* `src/pages/cards/SignQRCard.tsx` lines 1–275

UnigramDev files read through EOF

* `Telegram/ViewModels/Supergroups/SupergroupBannedViewModel.cs` lines 1–109
* `Telegram/Views/Chats/Popups/ChatInviteLinkPopup.xaml.cs` lines 1–378
* `Telegram/ViewModels/Supergroups/SupergroupChooseMemberViewModel.cs` lines 1–50
* `Telegram/Views/Supergroups/Popups/SupergroupChooseMemberPopup.xaml.cs` lines 1–211
* `Telegram/ViewModels/DialogEventLogViewModel.cs` lines 1–950
* `Telegram/ViewModels/Chats/ChatInviteLinksViewModel.cs` lines 1–406

### Next source files

1. Start at line 1 of Ajaxy `src/lib/vibecalls/sdp/common.ts`, then
   `buildSdp.ts` in the same folder. Trace relay allocation separately
   from SDP parsing. Leave joining and sharing disabled until proven safe.
2. Read Unigram `Telegram/ViewModels/Supergroups/SupergroupEditRestrictedViewModel.cs`
   from line 1, then `SupergroupEditAdministratorViewModel.cs`. Model a ban,
   a temporary restriction, unbanning and readmission as separate decisions.
3. For the admin log continue at line 1 of Unigram
   `Telegram/Views/Supergroups/Popups/SupergroupEventLogFiltersPopup.xaml.cs`.
   Test actor filters, permission differences and cursor handling.
4. For QR follow Telegram Desktop into `Telegram/SourceFiles/intro/intro_password_check.cpp` from line 1.

## Earlier checkpoints and license notes

Fetched each recursive Git tree and checked the root LICENSE for all eleven.
Each carries the GNU GPL version 3 text. Uno is GPL-3.0-or-later. No reference
code or assets were imported. Check per-file notices and exceptions before
any reuse. A license check alone does not count as a full read.

| Client | Pin | Git blobs | Manually read through EOF |
| --- | --- | ---: | --- |
| TDesktop-x64/tdesktop | a7dab9ad88 | 7,783 | None |
| AyuGram/AyuGramDesktop | faba7eebce | 8,069 | None |
| materialgram/materialgram | bb524b361d | 6,619 | None |
| Ajaxy/telegram-tt | 5ccf8da819 | 15,461 | `src/lib/calls/p2p/peerConnectionHost.ts`, `src/components/auth/AuthQrCode.tsx` |
| morethanwords/tweb | 1ae8c3d000 | 11,748 | None |
| UnigramDev/Unigram | 89e59151c2 | 3,528 | None |
| kotatogram/kotatogram-desktop | 4561e1a33b | 6,457 | None |
| telegramdesktop/tdesktop | 2955f0e9e3 | 7,936 | `Telegram/SourceFiles/intro/intro_qr.h`, `Telegram/SourceFiles/intro/intro_qr.cpp` |
| eltavine/SereinGram | 49acf83edf | 8,531 | None |
| CoCisochki/exteragram-desktop | 96f90f3586 | 8,322 | None |
| metawka/exDesktop | e5f576cd1c | 9,173 | None |

Git blobs include binary assets. Count each path separately, including forks.
Everything outside the EOF column is unread or incomplete. Reference clients
were inspected statically. See [PARITY.md](PARITY.md) for feature evidence
and [BLOCKERS.md](BLOCKERS.md) for verification limits.

## Resume

Continue Ajaxy `src/lib/vibecalls/group/groupCall.ts` at line 41. Trace
transport creation for both media and screen sharing before enabling either.
For login, follow Desktop `intro_qr.cpp` into `intro_password_check.cpp`.
Keep the code and its expiry out of logs and persistent storage.
