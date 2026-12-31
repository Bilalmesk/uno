# Manual client audit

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
