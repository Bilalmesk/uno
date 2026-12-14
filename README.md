# Uno

An unofficial Telegram client for the desktop, written in Go with a Rust
toolchain for the parts that need it. Built to feel like Telegram and then keep
going: a real chat list, real message history, real media, and a UI that does
not look like a form.

> Uno is not affiliated with Telegram. It uses the Telegram API and is part of
> the Telegram ecosystem.

**Author:** Bilal ([@Bilalmesk](https://github.com/Bilalmesk))
**Licence:** GPL-3.0

---

## What it is

Uno is a desktop application, not a web page in a window. Two programs ship
together:

- **`uno-shell.exe`** is what you launch. A Rust program (tao + wry) that owns
  the window, the icon, the Start Menu entry and the tray, and serves the
  interface from inside its own binary over a private `uno://` protocol.
- **`uno.exe`** is the core. It speaks MTProto 2.0 through
  [gotd/td](https://github.com/gotd/td), caches chats, messages and media in a
  local SQLite database, and talks to the shell over a pipe, one JSON message
  per line.

There is no local web server, no listening port and no browser. Closing the
window ends the core; the tray can keep it running if you ask it to. The
interface is hand-written CSS and vanilla JavaScript: no build step, no
framework, no bundler. Your API credentials and session are stored encrypted
with Windows DPAPI, tied to your Windows user account.

## What works today

- Signing in: phone, the code and where it went, resend, call-me when offered,
  the two-step password with its hint, and sign-up for a new number.
- Chat list, message history with paging, unread counts, drafts per chat.
- Sending text, photos and files.
- Reply, edit, delete for me and for everyone, forward, copy, select several.
- Reactions with a picker.
- Formatting, read ticks, typing, online status, unread divider, emoji picker.
- Telegram links open inside the app, web links open in the browser.
- Frameless window with its own title bar, close-to-tray, themes, diagnostics.

Not built yet: media rendering, avatars, profile editing, creating groups and
channels, voice notes, notifications, account folders, QR login, auto-update,
and a themed installer.

## Themes

The default pair are Telegram's own palettes, dark and light, so the app looks
like the client people already know. Uno's own blue-purple is kept as a third
theme, and the graphite theme is still there. The theme is picked in Settings
and remembered.

## Status

Early. It signs in and shows real chats against the live Telegram API. Treat it
as unfinished software and expect missing features rather than wrong ones.

## Running it

You need your own Telegram API credentials. Every third-party client does, and
Telegram's terms require it:

1. Sign in at <https://my.telegram.org/apps>.
2. Create an application (any name; the title may not use the word "Telegram"
   unless it starts with "Unofficial").
3. Copy the **api_id** and **api_hash**.

Then:

```bash
go run ./cmd/uno
```

Uno opens at <http://127.0.0.1:8787>. Paste the api_id and api_hash, enter your
phone number in international format, then the login code Telegram sends you,
and your two-step password if you have one.

Flags:

```
-addr 127.0.0.1:9000   listen somewhere else
-no-open               do not open a browser
```

## Where your data lives

| What | Where |
| --- | --- |
| Config (api_id, theme) | `<config dir>/uno/config.json` |
| Login session | `<config dir>/uno/session.json` |
| Message cache | `<config dir>/uno/uno.db` |
| Media and avatars | `<config dir>/uno/media`, `<config dir>/uno/avatars` |

`<config dir>` is `~/.config` on Linux, `~/Library/Application Support` on
macOS and `%AppData%` on Windows. The session file is as sensitive as a password:
whoever has it can talk to Telegram as you.

## Layout

```
cmd/uno            entry point: flags, lifecycle, opens the window
internal/tg        MTProto client, login state machine, cache-on-read, updates
internal/store     SQLite cache: peers, dialogs, messages, media, full-text index
internal/server    the router both transports drive: IPC in the app, HTTP in dev
web/static         the interface: index.html, app.css, app.js
docs/PARITY.md     every Telegram Desktop feature, marked done or not
```

## Building for Windows

```bash
GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "-s -w" -o dist/uno.exe ./cmd/uno
```

An `.msi` needs Windows (WiX) or the CI workflow in `.github/workflows/build.yml`,
which builds the core, the shell, the `.msi` and the setup `.exe` on a Windows runner.
The setup `.exe` (`Uno-Setup-<version>.exe`) carries the `.msi` inside it and is the
file to hand someone; the `.msi` is attached beside it for direct installs.

## Status

Version 0.1.22, released. CI builds the Linux core, the Windows core, the MSI,
the setup `.exe` and the Rust shell, all green on the tagged commit, and the
release carries the setup `.exe` and the MSI with hashes that match the run's
artifacts.

What has actually been run: the UI is driven end to end against a stub core in
`test/ui/` (messages, replies, edits, forwards, deletes, links, sign-in screens,
and the send path: a bubble appears before the server answers, settles in place
without a duplicate, and a real failure stays on the bubble with a retry). The
Go core compiles on Windows in CI. No Telegram account has been signed in from
the machine that builds this, so a real sign-in, real sends and real media are
proven only by the people running it on Windows.

What that does and does not prove: the code compiles, links, packages and the
interface renders. Nobody has signed in to Telegram with it yet, so the login
flow, history, sending and media are unproven against a real account. Try it,
expect rough edges, and read `docs/PARITY.md` before assuming a feature exists.

Built: phone login with code and two-step password, chat list with folders and
unread counts, history paging, sending text and files, photo and sticker
rendering, media download with a local cache, full-text search, live updates
over SSE, three themes, About panel with the build commit.

## Legal

GPL-3.0. Copyright (C) 2026 Bilal.

Uno implements the Telegram API Terms of Service: it uses its own api_id, it
does not pretend to be another client, and it deliberately leaves out features
those terms forbid (see `docs/PARITY.md` for which ones and why).
