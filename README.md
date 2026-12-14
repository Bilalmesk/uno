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

Uno is a single Go binary that:

- speaks MTProto 2.0 to Telegram through [gotd/td](https://github.com/gotd/td),
  the same protocol the official apps speak;
- caches chats, messages and media in a local SQLite database, so the window
  opens instantly and history is there before the network answers;
- serves its interface over loopback and shows it in your browser, which keeps
  the binary one file on every platform and keeps the UI out of the way of the
  protocol code.

The UI is hand-written CSS and vanilla JavaScript: no build step, no framework,
no bundler.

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
internal/server    loopback HTTP API and server-sent events
web/static         the interface: index.html, app.css, app.js
docs/PARITY.md     every Telegram Desktop feature, marked done or not
```

## Building for Windows

```bash
GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "-s -w" -o dist/uno.exe ./cmd/uno
```

An `.msi` needs Windows (WiX) or the CI workflow in `.github/workflows/build.yml`,
which builds both the `.exe` and the `.msi` on a Windows runner.

## Status

Version 0.1.0, released. CI builds the Linux core, the Windows core, the MSI and
the Rust shell, all green on the tagged commit, and the release carries those
four files with hashes that match the run's artifacts.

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
