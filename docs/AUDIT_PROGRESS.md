# Manual client audit

## Group signaling follow-up

Two further full reads at Ajaxy/telegram-tt `5ccf8da819` bring the total
to **33 paths**, including ten in Web A. These replace the pending SDP
step in the earlier checkpoint. No other coverage credit is implied.

* `src/lib/vibecalls/sdp/common.ts` lines 1–105
* `src/lib/vibecalls/sdp/buildSdp.ts` lines 1–180

Next read Unigram `Telegram/ViewModels/Supergroups/SupergroupEditRestrictedViewModel.cs`
from line 1. For group transport continue with Web A
`src/lib/vibecalls/types.ts` from line 1. Distinguish remote server candidates
from local TURN allocations and keep both join and presentation disabled.

Baseline is [CLIENT-AUDIT.md](CLIENT-AUDIT.md) at Uno `7f3ac235`. It pins the
eleven revisions and reports 55,442 text files. Its line counts, search
results and selected excerpts do not establish a full read of any file.
Keep those findings as leads. Use the source links in that table for the
full commit IDs. Paths below are relative to each pinned repository.

Fetched each recursive Git tree and checked the root LICENSE for all eleven.
Each carries the GNU GPL version 3 text. Uno is GPL-3.0-or-later. No reference
code or assets were imported. Check per-file notices and exceptions before
any reuse. A license check alone does not count as a full read.

**Additional full read for invite creation.** UnigramDev/Unigram
`89e59151c2`, `Telegram/Views/Chats/Popups/ChatInviteLinkPopup.xaml.cs`,
lines 1–378. Count this path in addition to the table below. The matching
view model `Telegram/ViewModels/Chats/ChatInviteLinksViewModel.cs` is next
from line 1 for listing, editing and revocation.

| Client | Pin | Git blobs | Manually read through EOF |
| --- | --- | ---: | --- |
| TDesktop-x64/tdesktop | a7dab9ad88 | 7,783 | `Telegram/SourceFiles/intro/intro_qr.h` |
| AyuGram/AyuGramDesktop | faba7eebce | 8,069 | `Telegram/SourceFiles/intro/intro_qr.h` |
| materialgram/materialgram | bb524b361d | 6,619 | `Telegram/SourceFiles/intro/intro_qr.h` |
| Ajaxy/telegram-tt | 5ccf8da819 | 15,461 | `src/lib/calls/p2p/peerConnectionHost.ts`, `src/components/auth/AuthQrCode.tsx`, plus the five paths below |
| morethanwords/tweb | 1ae8c3d000 | 11,748 | `src/pages/cards/SignQRCard.tsx` |
| UnigramDev/Unigram | 89e59151c2 | 3,528 | `Telegram/ViewModels/Supergroups/SupergroupBannedViewModel.cs` |
| kotatogram/kotatogram-desktop | 4561e1a33b | 6,457 | `Telegram/SourceFiles/intro/intro_qr.h` |
| telegramdesktop/tdesktop | 2955f0e9e3 | 7,936 | `Telegram/SourceFiles/intro/intro_qr.h`, `Telegram/SourceFiles/intro/intro_qr.cpp` |
| eltavine/SereinGram | 49acf83edf | 8,531 | `Telegram/SourceFiles/intro/intro_qr.h` |
| CoCisochki/exteragram-desktop | 96f90f3586 | 8,322 | `Telegram/SourceFiles/intro/intro_qr.h` |
| metawka/exDesktop | e5f576cd1c | 9,173 | `Telegram/SourceFiles/intro/intro_qr.h` |

Additional Ajaxy files read through EOF

* `src/components/right/management/ManageChatAdministrators.tsx`
* `src/components/right/management/ManageGroupAdminRights.tsx`
* `src/lib/vibecalls/group/groupCall.ts`
* `src/components/calls/group/GroupCallTopPane.tsx`
* `src/components/modals/joinGroupCall/JoinGroupCallModal.tsx`

18 paths read through EOF. The seven fork headers are declarations only.
Git blobs include binary assets. Count each path separately, including forks.
Everything outside the EOF column is unread or incomplete. Reference clients
were inspected statically. See [PARITY.md](PARITY.md) for feature evidence
and [BLOCKERS.md](BLOCKERS.md) for verification limits.

## Resume

1. Open `Telegram/SourceFiles/intro/intro_qr.cpp` in TDesktop-x64 at
   `a7dab9ad88` from line 1. Then read the same implementation in AyuGram,
   materialgram, kotatogram, SereinGram, exteragram and exDesktop separately.
   Compare phone fallback, passkeys and expiry with each header.
2. For group calls read Ajaxy `src/lib/vibecalls/sdp/groupSdp.ts` from
   line 1. Verify a source of authenticated TURN credentials before any
   transport work. See [BLOCKERS.md](BLOCKERS.md).
3. For bans follow Unigram `SupergroupBannedViewModel.cs:64` into the
   member chooser. Check the live account, peer, target and admin rights
   before any mutation. Exercise fake RPCs, never a personal account.
