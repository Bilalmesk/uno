# Manual client audit

Baseline is [CLIENT-AUDIT.md](CLIENT-AUDIT.md) at Uno `7f3ac235`. It pins the
eleven revisions and reports 55,442 text files. Its line counts, search
results and selected excerpts do not establish a full read of any file.
Keep those findings as leads. Use the source links in that table for the
full commit IDs. Paths below are relative to each pinned repository.

## Current checkpoint

99 reference paths read through EOF. The 93,627 pinned blobs include
assets and separate copies in forks. 11 root licenses were checked separately
and 93,517 paths remain unread. Directory entries and submodule pointers
are outside the blob count. The prior text scan used a narrower inventory.

Each full read was checked against its Git blob. Matching lines in the eight
Desktop clients were aligned side by side with all variations shown. Equal
lines were read once across the aligned paths. No client was run. Uno was
exercised separately with synthetic fixtures. See [PARITY.md](PARITY.md)
and [BLOCKERS.md](BLOCKERS.md) for results and verification limits.

| Client | Pin | Blobs | Read through EOF |
| --- | --- | ---: | ---: |
| TDesktop-x64/tdesktop | `a7dab9ad88` | 7,783 | 4 |
| AyuGram/AyuGramDesktop | `faba7eebce` | 8,069 | 4 |
| materialgram/materialgram | `bb524b361d` | 6,619 | 4 |
| Ajaxy/telegram-tt | `5ccf8da819` | 15,461 | 31 |
| morethanwords/tweb | `1ae8c3d000` | 11,748 | 13 |
| UnigramDev/Unigram | `89e59151c2` | 3,528 | 22 |
| kotatogram/kotatogram-desktop | `4561e1a33b` | 6,457 | 4 |
| telegramdesktop/tdesktop | `2955f0e9e3` | 7,936 | 5 |
| eltavine/SereinGram | `49acf83edf` | 8,531 | 4 |
| CoCisochki/exteragram-desktop | `96f90f3586` | 8,322 | 4 |
| metawka/exDesktop | `e5f576cd1c` | 9,173 | 4 |

### Desktop and seven forks

Each row covers the four files below from line 1 through the listed last line.

1. `Telegram/SourceFiles/intro/intro_qr.h`
2. `Telegram/SourceFiles/intro/intro_qr.cpp`
3. `Telegram/SourceFiles/intro/intro_password_check.cpp`
4. `Telegram/SourceFiles/intro/intro_signup.cpp`

| Owner | QR header | QR source | Password | Sign-up |
| --- | ---: | ---: | ---: | ---: |
| TDesktop-x64 | 74 | 582 | 419 | 215 |
| AyuGram | 72 | 598 | 419 | 215 |
| CoCisochki | 74 | 585 | 419 | 215 |
| materialgram | 74 | 584 | 418 | 217 |
| metawka | 85 | 636 | 421 | 217 |
| kotatogram | 74 | 586 | 414 | 210 |
| eltavine | 74 | 585 | 419 | 218 |
| telegramdesktop | 74 | 590 | 419 | 215 |

Telegram Desktop only, read through EOF in addition to those four paths

* `Telegram/SourceFiles/boxes/passcode_box.cpp` lines 1–1732

### Ajaxy files read through EOF

* `src/api/gramjs/methods/phoneCallState.ts` lines 1–216
* `src/lib/calls/signaling/signalingChannel.ts` lines 1–83
* `src/lib/calls/signaling/messageCodec.ts` lines 1–39
* `src/lib/calls/signaling/sctpAssociation.ts` lines 1–729
* `src/lib/calls/sdp/sdpValidation.ts` lines 1–149
* `src/lib/calls/sdp/sdpModel.ts` lines 1–272

* `src/api/gramjs/methods/calls.ts` lines 1–416
* `src/api/gramjs/apiBuilders/calls.ts` lines 1–280
* `src/api/types/calls.ts` lines 1–92

* `src/lib/calls/p2p/peerConnectionHost.ts` lines 1–218
* `src/lib/calls/p2p/connectionMonitor.ts` lines 1–124
* `src/lib/calls/p2p/negotiator.ts` lines 1–309
* `src/lib/calls/p2p/exchangeIds.ts` lines 1–41
* `src/lib/calls/p2p/messages.ts` lines 1–286
* `src/lib/calls/p2p/channelTranslator.ts` lines 1–376
* `src/lib/calls/p2p/mediaController.ts` lines 1–260
* `src/lib/calls/p2p/p2pCall.ts` lines 1–376
* `src/components/auth/AuthQrCode.tsx` lines 1–210
* `src/components/right/management/ManageChatAdministrators.tsx` lines 1–193
* `src/components/right/management/ManageGroupAdminRights.tsx` lines 1–704
* `src/lib/vibecalls/group/groupCall.ts` lines 1–1355
* `src/components/calls/group/GroupCallTopPane.tsx` lines 1–133
* `src/components/modals/joinGroupCall/JoinGroupCallModal.tsx` lines 1–58
* `src/lib/vibecalls/sdp/groupSdp.ts` lines 1–93
* `src/lib/vibecalls/sdp/common.ts` lines 1–105
* `src/lib/vibecalls/sdp/buildSdp.ts` lines 1–180
* `src/lib/vibecalls/types.ts` lines 1–134
* `src/lib/vibecalls/utils.ts` lines 1–51
* `src/lib/vibecalls/group/dataChannelMessages.ts` lines 1–45
* `src/lib/vibecalls/index.ts` lines 1–10
* `src/lib/vibecalls/fallbackMedia.ts` lines 1–18

### morethanwords files read through EOF

* `src/pages/cards/SignQRCard.tsx` lines 1–275
* `src/pages/cards/PasswordCard.tsx` lines 1–287
* `src/components/passwordInputField.ts` lines 1–63
* `src/lib/appManagers/utils/account/retryWithFreshSrp.ts` lines 1–23
* `src/pages/cards/EmailRecoverCard.tsx` lines 1–95
* `src/pages/resetForgottenAccount.ts` lines 1–53
* `src/tests/emailRecoverCard.test.tsx` lines 1–71
* `src/tests/passwordInputFieldAccessibility.test.ts` lines 1–62
* `src/pages/cards/AuthCodeCard.tsx` lines 1–633
* `src/pages/sentCode.ts` lines 1–118
* `src/components/codeInputField.tsx` lines 1–298
* `src/pages/cards/EmailSetupCard.tsx` lines 1–44
* `src/pages/cards/EmailSetupCodeCard.tsx` lines 1–62

### UnigramDev files read through EOF

* `Telegram/ViewModels/Supergroups/SupergroupBannedViewModel.cs` lines 1–109
* `Telegram/Views/Supergroups/SupergroupBannedPage.xaml.cs` lines 1–117
* `Telegram/Views/Supergroups/SupergroupBannedPage.xaml` lines 1–65
* `Telegram/ViewModels/Supergroups/SupergroupMembersViewModelBase.cs` lines 1–163
* `Telegram/Collections/SearchMembersAndUsersCollection.cs` lines 1–134
* `Telegram/ViewModels/Supergroups/SupergroupMembersViewModel.cs` lines 1–198
* `Telegram/Views/Popups/MemberTagEditPopup.xaml.cs` lines 1–120
* `Telegram/Views/Popups/MemberTagEditPopup.xaml` lines 1–33
* `Telegram/Views/Chats/Popups/ChatInviteLinkPopup.xaml.cs` lines 1–378
* `Telegram/ViewModels/Supergroups/SupergroupChooseMemberViewModel.cs` lines 1–50
* `Telegram/Views/Supergroups/Popups/SupergroupChooseMemberPopup.xaml.cs` lines 1–211
* `Telegram/ViewModels/DialogEventLogViewModel.cs` lines 1–950
* `Telegram/ViewModels/Chats/ChatInviteLinksViewModel.cs` lines 1–406
* `Telegram/ViewModels/Supergroups/SupergroupEditRestrictedViewModel.cs` lines 1–555
* `Telegram/ViewModels/Supergroups/SupergroupEditAdministratorViewModel.cs` lines 1–810
* `Telegram/Views/Supergroups/Popups/SupergroupEditRestrictedPopup.xaml.cs` lines 1–216
* `Telegram/Views/Supergroups/Popups/SupergroupEditRestrictedPopup.xaml` lines 1–141
* `Telegram/Views/Supergroups/Popups/SupergroupEventLogFiltersPopup.xaml.cs` lines 1–316
* `Telegram/Views/Supergroups/Popups/SupergroupEditAdministratorPopup.xaml.cs` lines 1–214
* `Telegram/ViewModels/Supergroups/SupergroupPermissionsViewModel.cs` lines 1–598
* `Telegram/Views/Supergroups/SupergroupPermissionsPage.xaml.cs` lines 1–329
* `Telegram/Views/Supergroups/SupergroupPermissionsPage.xaml` lines 1–289

### Next source files

1. Read Web K `src/components/emailVerification.tsx` from line 1.
   Compare email setup and challenge replacement with synthetic responses.
2. Read Web A `src/components/calls/phone/PhoneCall.tsx` from line 1.
   Check how remote state and device changes reach the controls.
3. Read Unigram `Telegram/Views/Supergroups/SupergroupMembersPage.xaml.cs`
   from line 1 to check who can edit a tag and which roles are eligible.

## License notes

Fetched each recursive Git tree and checked the root LICENSE for all eleven.
Each carries the GNU GPL version 3 text. Uno is GPL-3.0-or-later. No reference
code or assets were imported. Check per-file notices and exceptions before
any reuse. A license check alone does not count as a full read.
