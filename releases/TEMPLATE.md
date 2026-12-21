<!--
Release notes template for Uno X.Y.Z. Replace every placeholder and delete the
guidance comments before publishing. The publish job uses releases/vX.Y.Z.md as
the GitHub release body.
-->

<p data-release-style="uno"><a href="https://bilalmesk.github.io/uno/"><img src="https://raw.githubusercontent.com/Bilalmesk/uno/24c72bd8180ecd8279d8fa96fafe38c6517ca443/web/static/mark.png" alt="Uno" width="44" height="44"></a><br><strong>Chats and media, at home on Windows.</strong><br><a href="https://bilalmesk.github.io/uno/">Product walkthrough</a></p>

One short product line: the most useful thing people can do in this exact build.

## Install Uno

- **Windows Setup:** [Uno-Setup-X.Y.Z.exe](https://github.com/Bilalmesk/uno/releases/download/vX.Y.Z/Uno-Setup-X.Y.Z.exe)
- **Windows MSI installer:** [uno-X.Y.Z-x64.msi](https://github.com/Bilalmesk/uno/releases/download/vX.Y.Z/uno-X.Y.Z-x64.msi)
- **Release manifest and checksums:** [release-manifest.txt](https://github.com/Bilalmesk/uno/releases/download/vX.Y.Z/release-manifest.txt)

<!--
Keep only the installer lines whose assets exist for this tag. Every link is
the exact-tag release URL.

The app shows only the block between the two marker lines below, so keep that
block to the short grouped story: plain headings, plain bullets, no installer
links, no Markdown emphasis, links or HTML. Keep bullets consecutive without
blank lines, keep the block under 12,000 characters, and leave each marker on
its own line with exactly one start and one end marker. A body with both
markers absent keeps the legacy behaviour: the app shows the whole trimmed
body, capped at 12,000 characters. If either marker is missing, repeated or
not on its own line, if the block is empty or over 12,000 characters, no
inline notes are sent and the app shows only the exact-version GitHub button.
Anything outside the markers stays on GitHub.
-->

<!-- uno-whats-new:start -->
## This build at a glance

### Chats and folders
- Say what changed for the reader, biggest first, grouped under a heading that matches what shipped.
### Media and downloads
- Keep each bullet a short standalone sentence, and add or remove category headings to match this build.
<!-- uno-whats-new:end -->

<details>
<summary>Full changes, known limits and tests</summary>

# Uno X.Y.Z

## Changes

**Name the symptom first, then what happens now.** Keep the longer explanation,
the evidence this build actually has and any real, actionable caveat in the
words, not only in a link.

## Verification

No Telegram account is signed in on the machine that builds Uno, so a real
sign-in, real sends, a real channel scan and a real file download are not
proven by the gates: their logic is covered by tests. Uno’s maintainer manually
tests each release with two Telegram accounts; that practice is separate from
the automated evidence in this repository, which does not certify a manual
run. If something misbehaves with a real account, the log says which part.

Keep those sentences in every release note: the README promises that release
notes from this version on say this. Name the checks that actually ran for
this build, keep synthetic tests, hosted Windows and real-account testing
distinct, and never claim a specific manual run without a receipt. Do not add
a separate blanket “not proven” or “no real account” paragraph.

</details>
