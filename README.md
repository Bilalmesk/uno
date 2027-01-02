# Uno

<img src="docs/assets/uno-64.png" width="64" height="64" alt="Uno app icon">

**Chats and media, at home on Windows.** Uno is an unofficial Telegram desktop client with cached chat search, attachment review, English and Arabic interfaces, and a Vault for organizing a channel’s media.

[Download for Windows](https://github.com/Bilalmesk/uno/releases/latest) · [What shipped](https://github.com/Bilalmesk/uno/releases) · [Product walkthrough](https://bilalmesk.github.io/uno/) · [Feature status](docs/PARITY.md)

![Uno’s actual chat interface with fictional sample conversations involving Bilal, Karim, Hamza, and Youssef](docs/assets/demo-chat.webp)

*The interface preview uses fictional sample conversations and demo contacts: Bilal Meskine, Karim El Yaagoubi, Hamza Amrani, and Youssef Bouziani. The [website walkthrough](https://bilalmesk.github.io/uno/#walkthrough) also shows the Vault and Arabic layout. The illustrated profile pictures are only part of the demo.*

![A chat profile in Uno for a Telegram user, with Voice call and Video call buttons](docs/assets/demo-profile.webp)

*Profiles carry the two call buttons for a person, and the chat header carries the same two beside search. Both are drawn only when the account can place calls, so a picture of an account that cannot would show neither.*

## Start here

The [latest release](https://github.com/Bilalmesk/uno/releases/latest) is the installable build. This README follows the source on `main`, so some features described below may arrive in a later installer.

1. Download **Uno-Setup** from the [latest Windows release](https://github.com/Bilalmesk/uno/releases/latest).
2. Create your own Telegram API ID and hash at [my.telegram.org/apps](https://my.telegram.org/apps).
3. Open Uno and sign in with those credentials and your Telegram account.

| If you want to… | Use this |
|---|---|
| Switch Telegram accounts | Open the account portrait at the bottom of the Windows sidebar to add or switch accounts without signing out. |
| Find a cached message | Search by chat or across the local cache, then jump to the message. |
| Check a file before sending | Review its destination, filename, and caption before uploading. |
| Organize a media channel | Open the [Vault](#the-vault) for series, seasons, episodes, qualities, and gaps. |
| Customize your workspace | Choose English or Arabic, a theme, and your preferred message width. |

Uno uses the Telegram API and is not affiliated with or endorsed by Telegram. **Author:** [Bilal Meskine](https://github.com/Bilalmesk) · **License:** GPL-3.0.

## What it is

Two programs ship together. `uno-shell.exe` is what you launch: a Rust program (tao + wry) that owns the window, the icon, the Start Menu entry and the tray, and serves the interface from inside its own binary. `uno.exe` is the core: it speaks MTProto 2.0 through [gotd/td](https://github.com/gotd/td), caches chats, messages and media in a local SQLite database, and talks to the shell over a pipe, one JSON message per line. The packaged interface does not open a separate browser or listen on a public port. Media playback uses a private loopback listener. The interface is hand-written CSS and vanilla JavaScript, with no framework and no build step. Your API credentials and session are encrypted with Windows DPAPI, tied to your Windows account.

## Sending attachments

Select a file to see its filename, size, destination, and editable caption before sending. Selecting a file does not upload it. If Uno cannot confirm an upload, it leaves the file and caption in the review window and asks you to check the chat before retrying. Small attachments keep the original upload path. For larger files, Uno reads the active account’s limit from Telegram before preparing the file and checks again before uploading. Telegram’s current example limits are 2,097,152,000 bytes (regular) and 4,194,304,000 bytes (Premium); Uno follows Telegram’s live configuration up to its hard ceiling of 4,194,304,000 bytes. If Uno cannot verify the account and its limit, the 64 MiB small-upload path remains available. Large files are sent as documents. While Uno says it’s preparing a large file on this device, it uses temporary disk space and hasn’t started uploading to Telegram. Close the review window during this stage to cancel without sending. Prepared files are not kept for resuming after a restart. Telegram removes its regular-account download speed limit for Premium accounts; actual speed still depends on your connection and the file’s server. [Telegram’s transfer documentation](https://core.telegram.org/api/files) · [Premium capabilities](https://core.telegram.org/api/premium)

**On the development branch (not in v0.1.82):** Supported small video attachments (MP4, WebM and Ogg video) use the video upload route when dimensions are available from the composer or can be safely read from the file. If dimensions remain unavailable, Uno sends a normal document instead. Large staged attachments remain documents. See [#961](https://github.com/Bilalmesk/uno/pull/961) and its [hosted tests](https://github.com/Bilalmesk/uno/actions/runs/53224605603/job/164823094410); real recipient playback remains unverified.

## Downloading

A download is a job in a durable queue, not a progress bar in a function. Each job is keyed by the file itself rather than by the message, so two episodes that a channel captioned identically cannot write one file, and a re-post of the same document resolves to the download that already exists instead of a second copy.

- Which parts of a file are on disk is a bitmap, not a byte count. That is what lets a resumed download keep its parallel streams instead of quietly dropping to one.
- Every read is aligned to Telegram's rules: offsets and lengths to 4 KB, never across a 1 MB boundary.
- When Telegram rate limits, every stream pauses together and the pause is written down, so restarting the app does not start hammering again. Anything else climbs a short retry ladder and then stops rather than retrying for ever.
- Pause and resume are decisions: a paused file is not picked up again until you resume it.
- Parallelism lives inside a file, not across files. Telegram throttles the account, and a queue of half-finished files is worse than one finished file at a time.

## The vault

Open a channel and press the series button in its header. Uno reads the channel's captions and file names and groups what it finds: series, seasons, episodes, quality, and the holes.

![The series view: seasons, episodes with their quality, and a missing episode named](docs/assets/demo-vault.webp)

The Arabic side is the reason this exists, because the tools in this space read Latin scene names and stop there. Uno reads الحلقة and الحلقه, tatweel inside the word, Arabic-Indic digits, season ordinals written as words, and captions that carry two episodes at once. "الحلقة 7 - 1080p" reads as episode 7 at 1080p, not as a range from 7 to 1080. A season with episode 5 absent says so.

What a channel posts is a guess and stays a guess: the parse is stored as a row with a confidence, and when you confirm what a series actually is, that decision is recorded once and never recomputed over.

Pressing an episode queues it at that quality; the download list at the bottom of the panel shows the queue, with pause and resume.

**On the development branch (not in v0.1.82):** The Vault's **All channels** overview lists channels and groups in the current account's chat list, or with retained Vault index or scan records. It shows indexed post and variant counts, known total sizes, unknown-size variant counts and scan status. Selecting a row opens its Vault; opening the overview does not start a scan. See the [account-local route test](internal/server/vault_channels_test.go), [store tests](internal/store/vault_channels_test.go) and [interface tests](test/ui/vault-channels.js).

### Optional TMDB metadata for the Vault

The Vault can group channels and queue downloads without a TMDB credential.
To look up a movie or series, add your own v3 API key or API Read Access Token from
[TMDB API settings](https://www.themoviedb.org/settings/api) under **Settings →
Media Vault metadata**. The Windows app protects it with the current user's
Windows credentials, and you can remove or replace it without touching Telegram.

Pick **Find on TMDB** next to a Vault title, check the title and media type, then
choose **Search TMDB**. Only this explicit lookup sends the search title and
media type to TMDB; it does not send Telegram credentials, chats, or files.
Nothing changes in the local catalog until you confirm a match.

## Calls

Uno can start a one-to-one voice or video call from a chat, with a verified account, after a confirmation step; video also asks once for the camera. It is built to refuse rather than half-connect: candidates that are not relay candidates are rejected, and a call is refused when Telegram hands it no usable TURN relay. A relayed call is relayed through Telegram, which sees both ends.

What this does not do yet: incoming calls are not supported, group calls are not implemented, and no call has been placed to a real person on Telegram. The signalling boundary is tested synthetically and a loopback TURN test establishes a relay connection, so the part that is unproven is the live call, not the code around it. `calls_hold` builds disable calls entirely.

## Playback

Video and voice messages play in the window, with seeking and volume. Playback starts when you press Play. Uno may load thumbnails or fetch a voice or audio note for its waveform beforehand. New automatic full-media downloads follow **Settings → Download on its own**: the media type must be enabled and its size known and within the chosen limit. Thumbnails and already-cached media are not subject to that download gate.

The player needs a real HTTP origin, because the window refuses to load media over Uno's own `uno://` scheme at all. So the core runs a small media server on loopback, and it is built to be a boring door: it binds `127.0.0.1` on a port the system picks, every request needs a random token minted for exactly one item in this session, a wrong token or a foreign host name is refused, signing out invalidates every token minted before it, and the server never logs a path, a URL or a media id.

## The installer

Run `Uno-Setup-<version>.exe` and confirm the install. Setup shows progress and offers **Open Uno** when it finishes. The bundle installs for the current Windows account, with Start Menu and desktop shortcuts; it includes the MSI and does not need a separate download.

### Multiple Telegram accounts

Click your account portrait, then **Add account**. Sign into the new profile using the normal Telegram setup. Your first account remains in place, and Uno remembers which profile was active. Its session, drafts, settings, cache and download queue are separate from the other accounts. Only the selected account connects; switching stops that account's background work until you return. Use the **Switch accounts** button on the sign-in screen to return without finishing a new login.

To repair or remove Uno, rerun Setup or find Uno in Windows **Settings → Apps → Installed apps**. Uninstall closes Uno and removes the installed program, shortcuts, and the saved Telegram session for this device. Settings, credentials protected by Windows, cached data, and downloads are kept. For a shared computer, sign out in Uno before uninstalling to clear cached chats and media. Uninstall does not sign you out of Telegram on other devices.

## Keyboard and accessibility

The chat list takes the keyboard: arrows to move, Home and End to the ends, Enter or Space to open. Ctrl+K searches, Esc closes what is open. The [message contrast test](test/ui/chat-contrast.js) checks timestamps and read ticks against a 4.5:1 minimum in nine themes. The [interface contrast test](test/ui/theme-state-contrast.js) checks selected other states in all eleven.

## Exact read time

In **Settings → Exact read time**, you can ask Telegram to apply your Last Seen privacy rules to the exact time you read messages in private chats. This is an account setting, not a local toggle: Uno reads your current setting and writes nothing until you press **Save**. Choose **Use Telegram default** and save to undo the restriction. It does not hide read receipts, online status, or typing, and Uno does not store a separate copy of the account setting. [Telegram API reference](https://core.telegram.org/constructor/globalPrivacySettings).

## Updates

Uno checks the official GitHub release repository after sign-in, at most once a day after a successful check, and Settings has a switch that stops the daily check (the button still checks on demand). **Settings → Check for updates** also checks on demand. A newer stable release shows a notice with its release notes and a link to the official download. After a later version starts, Uno shows a **What’s new** banner once for that upgrade. Open it to read the installed version’s notes, grouped into sections where the release provides them. Checks use no Telegram credentials. Notes cannot run scripts or open links; **Open release on GitHub** opens Uno’s official page for that version. Uno does not download or run installers automatically. Use the official Setup EXE to update.

## Message width

**Settings → Wider message bubbles** gives long messages more room without changing what Telegram sends or stores. It is off by default, because a layout should not change under you when the app updates; turn it on and it stays on for this device, in English and Arabic alike.

## Themes

Choose from eleven themes in Settings: Telegram Dark, Telegram Light, Uno, Graphite, Parchment, Tideline, Fern, OLED, Warm Light, Uno Mint and Cinema. Uno remembers the choice for each profile on this device.

## How it is built and released

The core is Go, the shell is Rust, and the interface is plain files. CI builds the Linux core, the Windows core, the MSI, the setup `.exe` and the shell, then exercises the interface against a stub core in `test/ui/` and photographs the installed app on a real Windows runner.

```bash
go vet ./... && go test ./...
bash test/ui/run-all.sh
```

**Before tagging, in the same commit as the tag's tree:**

1. The version in all six places: `internal/server/server.go`, `internal/tg/manager.go`, `shell/Cargo.toml`, `shell/Cargo.lock` (the `uno-shell` package only), `packaging/uno.wxs` and `packaging/bundle.wxs`, including its `MsiPackage` source name.
2. The artifact names in `.github/workflows/build.yml`, which are written out seven times (`dist/uno-<version>-x64.msi` and `dist/Uno-Setup-<version>.exe`). The bundle looks for the MSI under its versioned name, so a bumped `.wxs` with unbumped workflow names fails on a missing source.
3. `docs/PARITY.md`'s header, which names the release it describes and links to its notes. A stale header is a stale claim in the one file whose purpose is to be accurate.
4. `releases/v<version>.md`, using the [release-note template](releases/TEMPLATE.md). These notes appear on GitHub and in **What’s new**.

Pushing a version tag such as `v0.1.76` starts the [build workflow](.github/workflows/build.yml). Once its release checks pass, the workflow publishes the Setup EXE, the MSI and `release-manifest.txt` together. It refuses to overwrite an existing release. Manual publication is a fallback if the run stops before publishing.

To check a download, compare its SHA-256 hash with the entry for that filename in `release-manifest.txt` on the same release. The manifest also identifies the commit and links to the build run.

Uno pins Go 1.26.12, Rust 1.100.1 and both advisory tools. The shell builds with `--locked` from the committed `shell/Cargo.lock`. The [Windows build](.github/workflows/build.yml) can run alongside the advisory checks. The release manifest and automatic publication both require those checks to pass.

### Triage a Windows close check

Start with the exact PR head and the linked Actions attempt. The Windows close job can end in three different ways:

- **Preflight rejected the checkout.** If the log says the candidate is not the proposed merge of the event's base and head, compare the event's base/head SHAs with the checkout's first/second parents. The native tests did not run. Use a fresh run for the current PR head rather than treating the old result as a close regression.
- **No changed close path.** The preflight accepted the candidate, but the workflow did not run the native probe.
- **The native probe ran.** Use its case results, not just the job badge. Record a failing case by name, or quote the pass summary, with the run link and candidate SHA.

A handoff should include the PR head, the base or merge-candidate SHA, the job link, and whether the native probe ran. See the [preflight source](test/windows/close-prompt/gate.py) and [build workflow](.github/workflows/build.yml).

### Known limits of the upload endpoint

The standalone server's `/api/upload` parses `multipart/form-data` with the standard library. Two advisories against that parser are reachable through it. The Go toolchain pin carries the standard library's fixes, and the advisory job reruns on every build, so a new one turns the run red. The endpoint only answers a browser that was handed the printed link, with the host and origin checks, and the Windows composer uses Uno’s private pipe, with `/api/upload-b64` for small attachments and bounded staging requests for large ones. Large uploads do not pass through the multipart parser.

## How Uno is tested

This section matters more than any badge.

**Checks run on every change.** The Go and Rust code compiles on Windows. The interface is driven end to end against a stub core: messages, replies, edits, forwards, deletes, links, the send path (a bubble appears before the server answers and settles in place), photos, video and voice playback through a real player, the series panel, keyboard navigation, cached search, the story shelf and viewer including the ghost path, and the message search that asks Telegram. The installed app is started on a clean Windows runner and must open a window, answer its core, play a clip and seek in it, and write the log lines the gates read. The installer installs, launches, upgrades over a pinned older public release and a separate fixture with the session and the registration preserved, refuses a downgrade, and uninstalls without leaving a session behind.

**Manual testing with two accounts.** Uno’s maintainer manually tests each release with two Telegram accounts. That practice is separate from the automated evidence in this repository, which does not certify a manual run; see each release’s notes for what was checked for that build. If something misbehaves with a real account, the log says which part.

**On a specific machine.** The taskbar icon goes both ways on identical code, which is documented rather than hidden. How the app feels on a specific machine, its speed on a large channel, or how Windows itself renders it comes from people running it, and the diagnostics name which part did what.

## Where your data lives

| What | Where |
| --- | --- |
| Config (api_id, theme) | `<config dir>/uno/config.json` |
| Login session | `<config dir>/uno/session.json` |
| Message cache and queue | `<config dir>/uno/uno.db` |
| Media, avatars, downloads | `<config dir>/uno/media`, `avatars`, `downloads` |

`<config dir>` is `%AppData%` on Windows. The session file is as sensitive as a password: whoever has it can talk to Telegram as you. When you sign out, Uno tries to clear the account’s message cache, Vault index, download queue and cached media. Your settings and files you already saved in the Vault downloads folder stay on disk.

## Layout

```
cmd/uno            entry point: flags, lifecycle, the queue worker
internal/tg        MTProto client, login, cache-on-read, updates, scan, download
internal/store     SQLite cache: peers, dialogs, messages, media, queue, vault
internal/download  part grid, alignment rules, the shared flood gate, paths
internal/catalog   what a caption says: titles, seasons, episodes, quality
internal/stream    the loopback media server that playback needs
internal/server    the router both transports drive: IPC in the app, HTTP in dev
web/static         the interface: index.html, app.css, app.js
test/ui            the harnesses that drive the interface against a stub core
docs/PARITY.md     every Telegram Desktop feature, marked done, part or missing
```

The demo chats in the screenshots are Karim El Yaagoubi, Hamza Amrani, Bilal Meskine and Youssef Bouziani.

## Legal

GPL-3.0. Copyright (C) 2026 Bilal.

Uno is an unofficial Telegram client and is subject to the [Telegram API Terms of Service](https://core.telegram.org/api/terms). By default it identifies itself as Uno. The optional **Settings → Client identity → Spoof client as Android** switch changes the device, system and app-version metadata reported on the next connection. It does not change the configured API ID or the account's entitlements. See `docs/PARITY.md` for features Uno deliberately leaves out.

### Privacy extras, and the risk you take with them

Settings has three switches, all off when you install Uno: hide that you are
online, hide that you read messages, and hide that you are typing. They work by
not sending what Telegram's own clients send, and section 1.4 of the Telegram API
terms (core.telegram.org/api/terms) names exactly that as interfering with basic
functionality: it forbids preventing last seen and online statuses from being
displayed correctly, tampering with read statuses ("e.g. implementing a ghost
mode") and preventing typing statuses from being sent. Telegram can limit or ban
an account that does it. Uno does not enable these switches for you. Sections
4.1–4.2 also provide for discontinuing an app's API access and seeking its
removal from app stores if violations are not corrected. The consequences are
not guaranteed to be confined to an individual account.

A fifth switch draws a premium badge beside your own name. It is a look and
nothing else: nothing is sent to Telegram, and that switch does not change the account’s upload limits, download speeds, or access to Premium media and stickers. Section 1.4 of the Telegram API terms forbids presenting a
client as premium, so the setting says exactly that under the switch.

Two more switches in the same section keep what the other side deletes: a
deleted message stays on your screen marked as deleted, and the wording an edit
replaced stays readable. Neither is sent anywhere, the other person still sees
the message gone, and a message with a self-destruct timer is never kept, because
that timer is their choice and section 1.4 names defeating it.

What they cannot do: hiding online only means Uno never reports you online and
says offline when it connects, so Telegram can still show you online for a short
time after other activity, sending a message in particular. Hiding read leaves
the chat unread on your other devices and for the other person, who may still
guess from what you do next.
