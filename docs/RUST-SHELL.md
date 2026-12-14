# The Rust half

Uno is two processes by design, and this note records why and what the second
one is.

## The split

| Layer | Language | Why |
| --- | --- | --- |
| MTProto, cache, API | Go | gotd/td is the only mature MTProto 2.0 stack outside C++/Rust, it is tested against real servers, and it speaks the current layer. Writing a second MTProto implementation in Rust would be a year of work for no user-visible gain. |
| Window, tray, updater, autostart, single instance, native menus | Rust | These are the things a browser tab cannot do, and the crates are mature: `tao` for the window and event loop, `wry` for the webview, `tray-icon`, `single-instance`, `auto-launch`, `self_update`. |
| Interface | HTML/CSS/JS | Already written. It loads from the Go core over loopback, so the shell only has to point a webview at it. |

The shell does not reimplement the client. It starts the Go core (or attaches to
one already running), waits for the port, opens a native window on
`http://127.0.0.1:<port>`, and owns everything that needs to touch the OS.

## Why not a single Rust process

A Rust process that also speaks MTProto means either binding to gotd through
cgo (defeats the point) or writing the protocol again. The current split keeps
each half doing what its ecosystem is best at, and the IPC is already there:
loopback HTTP plus server-sent events, which is also what makes the same core
usable headless later.

## Milestone: the shell

1. `uno-shell` crate: `tao` event loop, `wry` webview pointed at the core's
   URL, window state remembered, minimum size, dark titlebar on Windows.
2. Process supervision: spawn `uno.exe` as a child, read the port from its
   stdout, kill it on exit, restart it once on crash.
3. Tray icon with Open, Settings, Quit; close-to-tray; autostart entry.
4. Native context menus for the chat list and message list, dispatched to the
   webview as events.
5. `self_update` against GitHub releases, with the MSI as the update payload.
6. Single instance: second launch focuses the existing window.

Started, not compiled. `shell/` holds the first crate: it starts the core,
reads the port the core prints, opens a window on it, and kills the core when
the window closes. Tray, autostart, native menus and the updater are not in it
yet. Nothing here has been compiled or run: this environment has no Rust
toolchain, no GTK or WebKit for `wry`, and no display, so CI is the first place
it will ever be built. The dependency versions are pinned by guess, not by
resolution; after the first green build, commit `shell/Cargo.lock`.
