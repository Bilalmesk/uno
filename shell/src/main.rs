// A GUI program, not a console one: without this Windows opens a black console
// window behind the app, and the core would inherit it.
#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

//! Uno's native shell.
//!
//! The user runs this. It owns the window, the icon and the tray, serves the
//! interface from inside its own binary, and talks to the Go core over a pipe:
//! one JSON request per line in, one JSON response per line out, events pushed
//! on the same stream. No TCP port, no browser, no URL.

mod build_stamp;
mod camera_consent;
mod download_preferences;
mod toast;
mod crash;
mod toast_activation;
mod url_scheme;

use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
mod close_prompt;
use close_prompt::{Choice as CloseChoice, NativePrompt, Prompt, RendererCall, Reply as CloseReply};

use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::window::{UserAttentionType, WindowBuilder};
use tray_icon::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{MouseButton, TrayIconEvent};
use tray_icon::{TrayIcon, TrayIconBuilder};

// What this program is, stamped into it by build.rs. Compiled in rather than
// read at run time: the question these answer is asked about a program that has
// been copied out of the installer, and a commit read from a file or a command
// is the checkout's, not the program's.
const BUILD_COMMIT: &str = match option_env!("UNO_BUILD_COMMIT") {
    Some(value) => value,
    None => "unknown",
};
const BUILD_DATE: &str = match option_env!("UNO_BUILD_DATE") {
    Some(value) => value,
    None => "unknown",
};
use wry::WebViewBuilder;

/// Assets compiled into the shell, so the interface has no server behind it.
const INDEX_HTML: &[u8] = include_bytes!("../../web/static/index.html");
// The tray menu is a page too, and it ships inside the same binary: a menu that
// had to be fetched would open blank on the click that asked for it.
const TRAY_MENU_HTML: &[u8] = include_bytes!("../../web/static/tray-menu.html");
const TRAY_MENU_CSS: &[u8] = include_bytes!("../../web/static/tray-menu.css");
const TRAY_MENU_JS: &[u8] = include_bytes!("../../web/static/tray-menu.js");
// The page fills the window, so the size is the shell's to choose. Wide enough
// for the longest item in either language at the interface's own size, tall
// enough for six items and three rules without a scrollbar.
const TRAY_MENU_WIDTH: f64 = 264.0;
const TRAY_MENU_HEIGHT: f64 = 336.0;
const APP_CSS: &[u8] = include_bytes!("../../web/static/app.css");
const APP_JS: &[u8] = include_bytes!("../../web/static/app.js");
const UPDATES_JS: &[u8] = include_bytes!("../../web/static/updates.js");
const WINDOW_CLOSE_CSS: &[u8] = include_bytes!("../../web/static/window-close.css");
// The page has always asked for these four and the shell has never served them:
// the shared-media viewer and the desktop chat-list width were in the tree, in
// every harness that serves web/static from disk, and in nothing that shipped.
const SHARED_MEDIA_CSS: &[u8] = include_bytes!("../../web/static/shared-media.css");
const SHARED_MEDIA_JS: &[u8] = include_bytes!("../../web/static/shared-media.js");
const SHELL_LAYOUT_CSS: &[u8] = include_bytes!("../../web/static/shell-layout.css");
const SHELL_LAYOUT_JS: &[u8] = include_bytes!("../../web/static/shell-layout.js");
const WINDOW_CLOSE_JS: &[u8] = include_bytes!("../../web/static/window-close.js");
// The translator paints a translation into the message itself, and its two
// files are part of the interface the page asks for. A shell that does not serve
// them ships a Translate action that draws nothing.
const TRANSLATE_CSS: &[u8] = include_bytes!("../../web/static/translate.css");
const TRANSLATE_JS: &[u8] = include_bytes!("../../web/static/translate.js");
// The message shot: the picture is drawn in the page and shown in a window of
// its own. Both files are part of the interface, so the shell serves them like
// the rest of it - a stylesheet the page asks for and the shell does not know is
// a feature that ships doing nothing.
const MESSAGE_SHOT_CSS: &[u8] = include_bytes!("../../web/static/message-shot.css");
const MESSAGE_SHOT_JS: &[u8] = include_bytes!("../../web/static/message-shot.js");
const TMDB_SVG: &[u8] = include_bytes!("../../web/static/tmdb-logo.svg");
const MARK_PNG: &[u8] = include_bytes!("../../web/static/mark.png");
const MARK_32_PNG: &[u8] = include_bytes!("../../web/static/mark-32.png");
const TRAY_ICON: &[u8] = include_bytes!("../../packaging/uno-32.rgba");
const ICON_16: &[u8] = include_bytes!("../../packaging/uno-16.rgba");
const WINDOW_ICON: &[u8] = include_bytes!("../../packaging/uno-256.rgba");

#[derive(Clone, Copy, Debug)]
enum WindowCommand {
    Minimize,
    ToggleMaximize,
    Close,
}

enum UserEvent {
    /// A script for the webview to run: a reply or a pushed event.
    Eval(String),
    /// A window control pressed in the app's own title bar.
    Window(WindowCommand),
    CloseDialogReply { document: u64, reply: CloseReply },
    CameraConsent { id: i64, intent: camera_consent::Intent, arabic: bool },
    CameraProfileResetFinished { id: i64, intent: camera_consent::Intent, ok: bool },
    #[cfg(windows)]
    NativeCloseReply { id: String, answer: Option<bool> },
    SaveVideo { id: i64, scope: String, peer: String, msg_id: i64, format: String },
    DownloadPreferences { id: i64, command: download_preferences::Command },
    /// The core's output ended. The event loop collects the exit code and the
    /// log tail, because the reader thread cannot reach the child handle.
    CoreGone,
    /// Another process asked this one to quit: the installer, before it
    /// replaces the files.
    Quit,
    /// The tray menu window answered: a choice, a dismissal, or its own word
    /// that it is on screen.
    TrayMenu(TrayMenuMsg),
}

/// What the tray menu's page can say. The page owns the wording and the order;
/// the shell owns what a choice means.
#[derive(Clone, Debug)]
enum TrayMenuMsg {
    Chosen(String),
    Close,
    Shown,
    Ready,
}

fn asset(path: &str) -> Option<(&'static str, &'static [u8])> {
    match path {
        "/" | "/index.html" => Some(("text/html", INDEX_HTML)),
        "/app.css" => Some(("text/css", APP_CSS)),
        "/app.js" => Some(("text/javascript", APP_JS)),
        "/updates.js" => Some(("text/javascript", UPDATES_JS)),
        "/window-close.css" => Some(("text/css", WINDOW_CLOSE_CSS)),
        "/window-close.js" => Some(("text/javascript", WINDOW_CLOSE_JS)),
        "/shared-media.css" => Some(("text/css", SHARED_MEDIA_CSS)),
        "/shared-media.js" => Some(("text/javascript", SHARED_MEDIA_JS)),
        "/shell-layout.css" => Some(("text/css", SHELL_LAYOUT_CSS)),
        "/shell-layout.js" => Some(("text/javascript", SHELL_LAYOUT_JS)),
        "/translate.css" => Some(("text/css", TRANSLATE_CSS)),
        "/translate.js" => Some(("text/javascript", TRANSLATE_JS)),
        "/message-shot.css" => Some(("text/css", MESSAGE_SHOT_CSS)),
        "/message-shot.js" => Some(("text/javascript", MESSAGE_SHOT_JS)),
        "/tray-menu.html" => Some(("text/html", TRAY_MENU_HTML)),
        "/tray-menu.css" => Some(("text/css", TRAY_MENU_CSS)),
        "/tray-menu.js" => Some(("text/javascript", TRAY_MENU_JS)),
        "/tmdb-logo.svg" => Some(("image/svg+xml", TMDB_SVG)),
        "/mark.png" => Some(("image/png", MARK_PNG)),
        "/mark-32.png" => Some(("image/png", MARK_32_PNG)),
        // Anything else is a real miss. Answering a missing file with the page
        // is what turned a wrong URL into a broken picture with no error
        // anywhere: the window asked for an image and got a document.
        _ => None,
    }
}

/// What the close button does. It is remembered, and can be changed from the
/// tray menu, so nobody has to be asked twice.
#[derive(Clone, Copy, PartialEq, Debug)]
enum CloseAction {
    Ask,
    Tray,
    Quit,
}

impl CloseAction {
    fn as_str(self) -> &'static str {
        match self {
            CloseAction::Ask => "ask",
            CloseAction::Tray => "tray",
            CloseAction::Quit => "quit",
        }
    }

    fn parse(text: &str) -> CloseAction {
        match text.trim() {
            "tray" => CloseAction::Tray,
            "quit" => CloseAction::Quit,
            _ => CloseAction::Ask,
        }
    }
}

/// What a close request does once the preference and the answer are known.
#[derive(Clone, Copy, PartialEq, Debug)]
enum ClosePlan {
    /// Keep the process alive with the window hidden.
    Hide,
    /// End the process.
    Exit,
}

/// The decision, separate from the window and the dialog so it can be tested.
/// When the user answers the prompt, No exits and Yes keeps Uno in the tray.
/// No decision is passed for the explicit Tray and Quit preferences.
fn close_plan(action: CloseAction, answer: Option<bool>) -> ClosePlan {
    match action {
        CloseAction::Quit => ClosePlan::Exit,
        CloseAction::Tray => ClosePlan::Hide,
        CloseAction::Ask => match answer {
            Some(true) => ClosePlan::Hide,
            _ => ClosePlan::Exit,
        },
    }
}

/// The answer to "keep Uno running in the tray?". A person answers it. A build
/// that has to check the close path without a person sets UNO_CLOSE_ANSWER to
/// "yes" or "no", which is how the process lifecycle is tested end to end.
fn developer_close_answer() -> Option<bool> {
    if std::env::var("UNO_DEV_PROBE").as_deref() != Ok("1") {
        return None;
    }
    match std::env::var("UNO_CLOSE_ANSWER").ok().as_deref() {
        Some("yes") => Some(true),
        Some("no") => Some(false),
        _ => None,
    }
}

/// The language a probe launch asks the page to start in, when it asks at all.
///
/// Every right-to-left harness in the tree serves the page from disk, so the
/// window the packaged binary renders had only ever been photographed in
/// English. The language is a localStorage key the page reads once, before it
/// draws, so the only way to set it from outside is before the page's own
/// script runs - which is what the seed below is for.
///
/// Two gates, and the second is what keeps this out of a normal launch:
/// UNO_DEV_PROBE has to say this launch is a probe, and only the two languages
/// the page knows are recognised. The value is compared against that list and
/// never interpolated, so no environment text can reach the script.
fn probe_language(probe: bool, value: Option<&str>) -> Option<&'static str> {
    if !probe {
        return None;
    }
    match value.map(str::trim) {
        Some("ar") => Some("ar"),
        Some("en") => Some("en"),
        _ => None,
    }
}

/// The script that seeds the page's own language key before any of its script
/// runs, or nothing at all when this launch is not a probe.
///
/// It is wrapped because a document that has no storage must not stop the page
/// from starting: a launch that cannot store the preference is an English
/// window, not a broken one.
fn probe_language_script(language: Option<&str>) -> String {
    match language {
        Some(tag) => {
            format!("try {{ localStorage.setItem('uno-lang', '{tag}'); }} catch (e) {{}}")
        }
        None => String::new(),
    }
}

/// Read only on a launch that is already a probe, so a normal launch reads
/// neither variable and seeds nothing.
fn developer_probe_language() -> Option<&'static str> {
    let probe = std::env::var("UNO_DEV_PROBE").as_deref() == Ok("1");
    probe_language(probe, std::env::var("UNO_DEV_PROBE_LANG").ok().as_deref())
}

/// The WebView2 flags the close probe needs, when the probe asks for them.
///
/// WebView2 opens a debugger only when the flag is on the browser process
/// command line, and wry passes its own additional browser arguments, which is
/// why the WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS variable the probe used to set
/// never reached the runtime. So the shell has to ask. UNO_DEV_PROBE_PORT is
/// read once at startup; unset, empty, zero or unparsable means no debugger and
/// a launch identical to a normal one. The debugger is bound to loopback only.
///
/// The port alone is not a wide enough gate for something that opens a DevTools
/// port on a webview holding the page token, so the probe flag that already
/// means "this launch is a probe" has to be set too: both, or nothing.
///
/// Even that is an environment variable, and anyone running as the same user can
/// set one. So the debugger is compiled in only with the `probe` feature, which
/// no shipped build turns on: the release binary has no code path that can open
/// a port, whatever its environment says.
#[cfg(feature = "probe")]
fn probe_browser_args(probe: bool, port: Option<&str>, media: bool) -> Option<String> {
    if !probe {
        return None;
    }
    let port: u16 = port?.trim().parse().ok()?;
    if port == 0 {
        return None;
    }
    let mut args = format!("--remote-debugging-port={port} --remote-debugging-address=127.0.0.1");
    // A synthetic microphone, so a recording can be made on a runner that has no
    // sound card. Only the device is faked and never the decision:
    // --use-fake-ui-for-media-stream answers the permission prompt inside the
    // runtime rather than through the host's handler, so a build whose handler
    // had been deleted could still pass. Whether the shell answered is the one
    // thing this probe exists to find out.
    if media {
        args.push_str(" --use-fake-device-for-media-stream");
    }
    Some(args)
}

/// Whether the run wants the synthetic microphone. Read only by a build that
/// carries the debugger, so a shipped binary has no code path that reads it.
#[cfg(feature = "probe")]
fn media_probe_requested(value: Option<&str>) -> bool {
    value == Some("1")
}

/// Without the `probe` feature there is no debugger to ask for.
#[cfg(not(feature = "probe"))]
#[allow(dead_code)]
fn probe_browser_args(_probe: bool, _port: Option<&str>, _media: bool) -> Option<String> {
    None
}

/// Read only by a build that carries the debugger. A release binary has no such
/// build, so not even the environment variable it reads is compiled into it.
#[cfg(feature = "probe")]
#[cfg_attr(not(windows), allow(dead_code))]
fn developer_probe_args() -> Option<String> {
    let probe = std::env::var("UNO_DEV_PROBE").as_deref() == Ok("1");
    let media = media_probe_requested(std::env::var("UNO_DEV_PROBE_MEDIA").ok().as_deref());
    probe_browser_args(probe, std::env::var("UNO_DEV_PROBE_PORT").ok().as_deref(), media)
}

#[cfg(not(feature = "probe"))]
#[allow(dead_code)]
fn developer_probe_args() -> Option<String> {
    None
}

fn native_close_dialog(window: &tao::window::Window) -> rfd::MessageDialog {
    rfd::MessageDialog::new()
        .set_parent(window)
        .set_title("Close Uno")
        .set_description(
            "Keep Uno running in the tray so messages still arrive? You can change this later from the tray menu.",
        )
        .set_buttons(rfd::MessageButtons::YesNo)
}

fn native_close_answer(dialog: rfd::MessageDialog) -> Option<bool> {
    match dialog.show() {
        rfd::MessageDialogResult::Yes => Some(true),
        rfd::MessageDialogResult::No => Some(false),
        _ => None,
    }
}

fn close_nonce() -> Option<String> {
    let mut bytes = [0u8; 16];
    getrandom::getrandom(&mut bytes).ok()?;
    Some(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

fn close_document(uri: &wry::http::Uri, token: &str) -> bool {
    matches!((uri.scheme_str(), uri.authority().map(|a| a.as_str())),
        (Some("uno"), Some("localhost")) | (Some("http"), Some("uno.localhost")))
        && uri.path() == "/index.html"
        && uri.query().and_then(|q| q.split('#').next()).and_then(|q| q.strip_prefix("t=")) == Some(token)
}

fn parse_close_reply(message: &serde_json::Value) -> Option<CloseReply> {
    if message.get("method")?.as_str()? != "POST" { return None; }
    let body = message.get("body")?.as_object()?;
    let nonce = |key: &str| {
        let text = body.get(key)?.as_str()?;
        (text.len() == 32 && text.bytes().all(|c| matches!(c,b'0'..=b'9' | b'a'..=b'f')))
            .then(|| text.to_owned())
    };
    let id = nonce("id")?;
    match (body.get("kind")?.as_str()?, body.len()) {
        ("presented", 2) => Some(CloseReply::Presented(id)),
        ("alive", 3) => Some(CloseReply::Alive(id, nonce("nonce")?)),
        ("answer", 3) => match body.get("choice")?.as_str()? {
            "tray" => Some(CloseReply::Answer(id, CloseChoice::Tray)),
            "quit" => Some(CloseReply::Answer(id, CloseChoice::Quit)),
            _ => None,
        },
        _ => None,
    }
}

fn dismiss_close(webview: &wry::WebView, id: &str) {
    let id = serde_json::json!(id);
    let _ = webview.evaluate_script(&format!("window.__unoNativeClose?.dismiss({id});"));
}

// One Uno at a time. A second copy would start a second core against the same
// database, and the loser sits on a lock until it gives up, which looks like a
// window that never loads.
#[cfg(windows)]
mod single_instance {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::sync::atomic::{AtomicIsize, Ordering};

    const ERROR_ALREADY_EXISTS: u32 = 183;
    // The handle is kept for the life of the process: closing it would release
    // the name and let a second Uno start.
    static MUTEX: AtomicIsize = AtomicIsize::new(0);

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateMutexW(attrs: *const u8, owner: i32, name: *const u16) -> isize;
        fn GetLastError() -> u32;
        fn CreateEventW(attrs: *const u8, manual: i32, initial: i32, name: *const u16) -> isize;
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
        fn GetCurrentProcess() -> isize;
        fn GetExitCodeProcess(process: isize, exit_code: *mut u32) -> i32;
        fn QueryFullProcessImageNameW(process: isize, flags: u32, path: *mut u16, len: *mut u32) -> i32;
        fn CompareStringOrdinal(left: *const u16, left_len: i32, right: *const u16, right_len: i32, ignore_case: i32) -> i32;
        fn OpenEventW(access: u32, inherit: i32, name: *const u16) -> isize;
        fn SetEvent(handle: isize) -> i32;
        fn WaitForSingleObject(handle: isize, millis: u32) -> u32;
        fn CloseHandle(handle: isize) -> i32;
    }

    const EVENT_MODIFY_STATE: u32 = 0x0002;
    const SYNCHRONIZE: u32 = 0x0010_0000;
    const WAIT_OBJECT_0: u32 = 0;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const WAIT_TIMEOUT: u32 = 258;
    const CSTR_EQUAL: i32 = 2;
    const INFINITE: u32 = 0xffff_ffff;

    #[link(name = "user32")]
    extern "system" {
        fn FindWindowW(class_name: *const u16, window_name: *const u16) -> isize;
        fn GetWindowThreadProcessId(hwnd: isize, pid: *mut u32) -> u32;
        fn ShowWindow(hwnd: isize, cmd: i32) -> i32;
        fn SetForegroundWindow(hwnd: isize) -> i32;
    }

    fn wide(text: &str) -> Vec<u16> {
        OsStr::new(text).encode_wide().chain(std::iter::once(0)).collect()
    }

    /// Takes the single-instance name. A name, not a window title: matching the
    /// title meant any window called "Uno", including one stuck on its boot
    /// card with a dead core behind it, made a new launch restore it and exit,
    /// so relaunching never recovered.
    pub fn claim() -> bool {
        unsafe {
            let handle = CreateMutexW(std::ptr::null(), 1, wide("Local\\uno-single-instance").as_ptr());
            if handle == 0 {
                return false;
            }
            if GetLastError() == ERROR_ALREADY_EXISTS {
                CloseHandle(handle);
                return false;
            }
            MUTEX.store(handle, Ordering::Relaxed);
            true
        }
    }

    struct OwnedHandle(isize);

    impl OwnedHandle {
        fn new(raw: isize) -> Option<Self> {
            (raw != 0).then(|| Self(raw))
        }
    }

    impl Drop for OwnedHandle {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0); }
        }
    }

    fn quit_event_name(pid: u32) -> Vec<u16> {
        wide(&format!("Local\\uno-quit-request-{pid}"))
    }

    /// Each shell owns a separate quit event. Refuse an existing event rather
    /// than joining it, including in the unlikely case that its PID was reused.
    pub fn quit_event() -> isize {
        unsafe {
            let event = CreateEventW(std::ptr::null(), 0, 0, quit_event_name(std::process::id()).as_ptr());
            if event != 0 && GetLastError() == ERROR_ALREADY_EXISTS {
                CloseHandle(event);
                return 0;
            }
            event
        }
    }

    pub fn wait_for_quit(handle: isize) -> bool {
        let Some(event) = OwnedHandle::new(handle) else { return false; };
        unsafe { WaitForSingleObject(event.0, INFINITE) == WAIT_OBJECT_0 }
    }

    fn link_event_name(pid: u32) -> Vec<u16> {
        wide(&format!("Local\\uno-open-link-{pid}"))
    }

    /// Each shell owns a separate link event, refused if one already exists, the
    /// same rule as the quit event and for the same reason: a PID can be reused
    /// and a stranger's event is not this process's to listen on.
    ///
    /// Auto-reset, so one signal wakes the waiter once. The handle is never
    /// closed here: it belongs to the process, and the waiter below waits on it
    /// for as long as the process lives.
    pub fn link_event() -> Option<isize> {
        unsafe {
            let event = CreateEventW(std::ptr::null(), 0, 0, link_event_name(std::process::id()).as_ptr());
            if event == 0 {
                return None;
            }
            if GetLastError() == ERROR_ALREADY_EXISTS {
                CloseHandle(event);
                return None;
            }
            Some(event)
        }
    }

    /// Waits for one link. Not wrapped in `OwnedHandle` on purpose: a loop that
    /// owns the handle would close it after the first link and wait on a closed
    /// one for the second.
    pub fn wait_for_link(handle: isize) -> bool {
        if handle == 0 {
            return false;
        }
        unsafe { WaitForSingleObject(handle, INFINITE) == WAIT_OBJECT_0 }
    }

    /// Wakes the running Uno, found the same way `quit_running` finds it: by its
    /// window, then by checking the process behind that window is this same
    /// executable. A window titled "Uno" belonging to something else is not a
    /// reason to signal a name.
    pub fn signal_link() -> bool {
        unsafe {
            let hwnd = FindWindowW(std::ptr::null(), wide("Uno").as_ptr());
            let mut pid = 0;
            if hwnd == 0 || GetWindowThreadProcessId(hwnd, &mut pid) == 0 || pid == std::process::id() {
                return false;
            }
            let Some(process) = OwnedHandle::new(OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)) else {
                return false;
            };
            if !same_image(process.0) {
                return false;
            }
            let Some(event) = OwnedHandle::new(OpenEventW(EVENT_MODIFY_STATE, 0, link_event_name(pid).as_ptr())) else {
                return false;
            };
            SetEvent(event.0) != 0
        }
    }

    fn image_path(process: isize) -> Option<Vec<u16>> {
        let mut path = vec![0; 32_768];
        let mut len = path.len() as u32;
        if unsafe { QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut len) } == 0 {
            return None;
        }
        path.truncate(len as usize);
        Some(path)
    }

    fn same_image(process: isize) -> bool {
        let Some(target) = image_path(process) else { return false; };
        let Some(helper) = image_path(unsafe { GetCurrentProcess() }) else { return false; };
        // Compare the actual executable paths, not the window title or basename.
        unsafe {
            CompareStringOrdinal(target.as_ptr(), target.len() as i32, helper.as_ptr(), helper.len() as i32, 1)
                == CSTR_EQUAL
        }
    }

    /// Report success only after the verified shell exits normally. Its quit
    /// handler joins the core before exiting. A missing window or event is not
    /// proof of shutdown: the MSI can use its existing fallback in that case.
    pub fn quit_running(timeout_ms: u32) -> bool {
        unsafe {
            // FindWindowW includes a hidden top-level window, as used in tray mode.
            let hwnd = FindWindowW(std::ptr::null(), wide("Uno").as_ptr());
            let mut pid = 0;
            if hwnd == 0 || GetWindowThreadProcessId(hwnd, &mut pid) == 0 || pid == std::process::id() {
                return false;
            }
            let Some(process) = OwnedHandle::new(OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)) else {
                return false;
            };
            let mut current_pid = 0;
            if !same_image(process.0) || GetWindowThreadProcessId(hwnd, &mut current_pid) == 0 || current_pid != pid {
                return false;
            }
            signal_and_wait(process.0, pid, timeout_ms)
        }
    }

    fn signal_and_wait(process: isize, pid: u32, timeout_ms: u32) -> bool {
        unsafe {
            let Some(event) = OwnedHandle::new(OpenEventW(EVENT_MODIFY_STATE, 0, quit_event_name(pid).as_ptr())) else {
                return false;
            };
            if WaitForSingleObject(process, 0) != WAIT_TIMEOUT || SetEvent(event.0) == 0 {
                return false;
            }
            if WaitForSingleObject(process, timeout_ms) != WAIT_OBJECT_0 {
                return false;
            }
            let mut exit_code = 1;
            GetExitCodeProcess(process, &mut exit_code) != 0 && exit_code == 0
        }
    }

    #[cfg(test)]
    #[test]
    fn quit_never_succeeds_before_the_target_exits() {
        // Isolated to this test process's PID. No other Uno is signalled.
        let pid = std::process::id();
        let live_process = unsafe { GetCurrentProcess() };
        assert!(!signal_and_wait(live_process, pid, 0), "startup has no quit event");
        let event = OwnedHandle::new(quit_event()).expect("create a test-only quit event");
        assert!(!signal_and_wait(live_process, pid, 0), "a live process did not quit");
        assert_eq!(unsafe { WaitForSingleObject(event.0, 0) }, WAIT_OBJECT_0,
                   "the test verified that signalling alone is not success");
    }

    /// Bring an existing Uno window to the front.
    pub fn focus_existing() -> bool {
        for _ in 0..20 {
            unsafe {
                let hwnd = FindWindowW(std::ptr::null(), wide("Uno").as_ptr());
                if hwnd != 0 {
                    ShowWindow(hwnd, 9); // SW_RESTORE
                    SetForegroundWindow(hwnd);
                    return true;
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        false
    }
}

fn state_dir() -> PathBuf {
    let base = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from))
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
        .unwrap_or_else(|| PathBuf::from("."));
    let dir = base.join("uno");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn load_close_action() -> CloseAction {
    std::fs::read_to_string(state_dir().join("shell.txt"))
        .map(|text| CloseAction::parse(&text))
        .unwrap_or(CloseAction::Ask)
}

fn save_close_action(action: CloseAction) {
    let _ = std::fs::write(state_dir().join("shell.txt"), action.as_str());
}

/// The last lines of the core's log, which is the only evidence left when the
/// core itself is not running to answer questions.
fn log_tail(limit: usize) -> Vec<String> {
    log_tail_from(0, limit)
}

/// Only what this process wrote: a stale panic from an earlier run must never
/// appear on the failure card as if it just happened.
fn log_tail_from(offset: u64, limit: usize) -> Vec<String> {
    use std::io::{Read, Seek, SeekFrom};
    let path = state_dir().join("uno.log");
    let mut text = String::new();
    if let Ok(mut f) = std::fs::File::open(&path) {
        let _ = f.seek(SeekFrom::Start(offset));
        let _ = f.read_to_string(&mut text);
    }
    let lines: Vec<&str> = text.lines().collect();
    let start = lines.len().saturating_sub(limit);
    lines[start..].iter().map(|l| l.to_string()).collect()
}

/// A URL taken apart far enough to compare its host exactly.
///
/// A substring test is not a host test: `https://uno.localhost.attacker.tld/`
/// contains `uno.localhost` and is not ours. Everything below compares the
/// scheme, the host and the port, and treats anything else as foreign.
struct Parts {
    scheme: String,
    host: String,
    port: Option<String>,
}

fn split_url(url: &str) -> Option<Parts> {
    let (scheme, rest) = url.split_once(':')?;
    let scheme = scheme.to_ascii_lowercase();
    let rest = rest.strip_prefix("//").unwrap_or("");
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    // userinfo is not part of the host, and `user@host` must not pass as host.
    let authority = match authority.rsplit_once('@') {
        Some((_, host)) => host,
        None => authority,
    };
    let (host, port) = match authority.rsplit_once(':') {
        Some((host, port)) if port.chars().all(|c| c.is_ascii_digit()) && !port.is_empty() => {
            (host, Some(port.to_string()))
        }
        _ => (authority, None),
    };
    Some(Parts {
        scheme,
        host: host.to_ascii_lowercase(),
        port,
    })
}

/// True for the app's own pages. The webview never loads `uno://` as written:
/// the runtime serves the custom scheme as `http://uno.localhost/`, and older
/// versions of it used `https://uno.localhost/`, so all three spellings count
/// as ours. Nothing else does: the host is compared exactly and the port has to
/// be the default one for its scheme, which is what a substring test cannot do.
fn is_internal(url: &str) -> bool {
    if url.is_empty() || url == "about:blank" {
        return true;
    }
    let parts = match split_url(url) {
        Some(parts) => parts,
        None => return false,
    };
    let default_port = |want: &str| match parts.port.as_deref() {
        None => true,
        Some(port) => port == want,
    };
    match parts.scheme.as_str() {
        "uno" => parts.host == "localhost" && parts.port.is_none(),
        "http" => parts.host == "uno.localhost" && default_port("80"),
        "https" => parts.host == "uno.localhost" && default_port("443"),
        _ => false,
    }
}

/// What the shell answers when a page asks WebView2 for a device or a
/// capability. Kept apart from the COM handler below so the rule itself can be
/// tested without a webview.
///
/// Base policy: our own page may have the microphone. Everything else is
/// denied, including camera, notifications, geolocation, clipboard reads,
/// MIDI, sensors and any permission a later runtime adds.
/// Camera is a separate one-request exception in the handler, requiring the
/// core-backed native consent ticket and a nonpersistent internal grant.
#[cfg(windows)]
fn permission_decision(
    uri: &str,
    kind: webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PERMISSION_KIND,
) -> webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PERMISSION_STATE {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
        COREWEBVIEW2_PERMISSION_STATE_DENY,
    };
    // `is_internal` counts a blank page as ours, because a blank page cannot
    // navigate anywhere. A blank origin asking for the microphone is a different
    // question, and the answer to that one is no.
    let ours = !uri.is_empty() && uri != "about:blank" && is_internal(uri);
    if ours && kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE {
        COREWEBVIEW2_PERMISSION_STATE_ALLOW
    } else {
        COREWEBVIEW2_PERMISSION_STATE_DENY
    }
}

/// Turns off the two things WebView2 does because it is a browser.
///
/// The default context menu offers Back, Refresh, Save as and Print over a chat
/// list, and the browser accelerators answer Ctrl+R, F5, Alt+Left/Right, Ctrl+P,
/// Ctrl+F, Ctrl+U, Ctrl+S and the zoom keys inside the page. In a window that
/// is meant to be a desktop client those are the things that make it read as a
/// web page: a stray Ctrl+R throws the interface away and reloads it, and a
/// right-click anywhere says "Back". Both switches are off here, so the only
/// menus on screen are the app's own and no browser key reaches the page.
///
/// This is deliberately one COM call each, next to the permission policy and
/// before the first paint: there is no state to keep and nothing to undo.
#[cfg(windows)]
fn install_desktop_policy(webview: &wry::WebView) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
    use windows::core::Interface;
    use wry::WebViewExtWindows;

    let core = match unsafe { webview.controller().CoreWebView2() } {
        Ok(core) => core,
        Err(err) => {
            log_line(&format!(
                "desktop: the webview controller is out of reach, so the browser menu and keys stay on: {err}"
            ));
            return;
        }
    };
    let settings = match unsafe { core.Settings() } {
        Ok(settings) => settings,
        Err(err) => {
            log_line(&format!(
                "desktop: the webview settings are out of reach, so the browser menu and keys stay on: {err}"
            ));
            return;
        }
    };
    let mut menus = true;
    let mut keys = true;
    unsafe {
        if let Err(err) = settings.SetAreDefaultContextMenusEnabled(false) {
            log_line(&format!("desktop: the context menu could not be turned off: {err}"));
        } else {
            menus = false;
        }
        // The accelerator switch arrived in the third revision of the settings
        // interface. A runtime that old is not one Uno ships against, but a
        // missing cast is reported rather than silently leaving the keys on.
        match settings.cast::<ICoreWebView2Settings3>() {
            Ok(third) => {
                if let Err(err) = third.SetAreBrowserAcceleratorKeysEnabled(false) {
                    log_line(&format!("desktop: the browser keys could not be turned off: {err}"));
                } else {
                    keys = false;
                }
            }
            Err(err) => log_line(&format!("desktop: the browser keys could not be reached: {err}")),
        }
    }
    log_line(&format!(
        "desktop: browser context menu off: {}, browser keys off: {}",
        !menus, !keys
    ));
}

/// Answers WebView2's permission requests for the life of the webview.
///
/// This exists because nothing else does. wry 0.47 registers a permission
/// handler only when its clipboard attribute is on, and the shell leaves that
/// off, so without this every request falls to WebView2's default. Microsoft
/// documents that default as "the default browser behavior is used, which
/// normally prompts users for decision", and this shell has no prompt to show;
/// MicrosoftEdge/WebView2Feedback#1462 also reports `PermissionRequested` not
/// firing for the microphone at all. What the runtime does with a microphone
/// request in a host that never answers is therefore not something that can be
/// read off the code, which is why the answer is decided here instead of left to
/// a default we cannot observe. wry gains a permission hook of its own in 0.57,
/// so this can go away when the shell moves there.
///
/// A failure to reach the controller leaves the microphone hidden rather than
/// falling back to the default: the page finds no capture device,
/// `voiceCapable()` returns false and the button never appears. A microphone that
/// works on some machines and not others reports as "sometimes it doesn't work"
/// and cannot be reproduced, which is worse than one that never appears.
#[cfg(windows)]
fn install_permission_policy_for_calls(
    webview: &wry::WebView,
    camera_gate: Arc<Mutex<camera_consent::Gate>>,
    camera_document: Arc<AtomicU64>,
    camera_policy_ready: Arc<AtomicBool>,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2PermissionRequestedEventArgs, ICoreWebView2PermissionRequestedEventArgs2,
        ICoreWebView2PermissionRequestedEventArgs3, COREWEBVIEW2_PERMISSION_KIND,
        COREWEBVIEW2_PERMISSION_KIND_CAMERA, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
    };
    use webview2_com::{take_pwstr, PermissionRequestedEventHandler};
    use windows::core::{Interface, PWSTR};
    use windows::Win32::System::WinRT::EventRegistrationToken;
    use wry::WebViewExtWindows;

    let core = match unsafe { webview.controller().CoreWebView2() } {
        Ok(core) => core,
        Err(err) => {
            log_line(&format!(
                "permission: the webview controller is out of reach, so the microphone stays hidden: {err}"
            ));
            return;
        }
    };
    let handler = PermissionRequestedEventHandler::create(Box::new(
        move |_sender, args: Option<ICoreWebView2PermissionRequestedEventArgs>| {
            let Some(args) = args else { return Ok(()) };
            unsafe {
                let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                let mut uri = PWSTR::null();
                args.PermissionKind(&mut kind)?;
                args.Uri(&mut uri)?;
                // A URI that cannot be read comes back empty, which the rule
                // already answers with deny.
                let asked_from = take_pwstr(uri);
                let mut state = permission_decision(&asked_from, kind);
                if kind == COREWEBVIEW2_PERMISSION_KIND_CAMERA {
                    // A persistent profile grant would bypass future prompts.
                    // Without support for a one-request decision, fail closed.
                    let nonpersistent = args.cast::<ICoreWebView2PermissionRequestedEventArgs3>()
                        .is_ok_and(|args3| args3.SetSavesInProfile(false).is_ok());
                    let internal = !asked_from.is_empty() && asked_from != "about:blank" && is_internal(&asked_from);
                    if camera_gate.lock().ok().is_some_and(|mut gate|
                        gate.consume(camera_document.load(Ordering::SeqCst), internal, nonpersistent, Instant::now())) {
                        state = COREWEBVIEW2_PERMISSION_STATE_ALLOW;
                    }
                }
                args.SetState(state)?;
                // Handled stops WebView2 from showing a prompt of its own after
                // the answer has already been given. It is on the second revision
                // of the event args, which a runtime too old to have it will not
                // cast to; there the state alone is the answer.
                if let Ok(args2) = args.cast::<ICoreWebView2PermissionRequestedEventArgs2>() {
                    let _ = args2.SetHandled(true);
                }
                log_line(&format!(
                    "permission: {} kind {} for {}",
                    if state == COREWEBVIEW2_PERMISSION_STATE_ALLOW {
                        "allowed"
                    } else {
                        "denied"
                    },
                    kind.0,
                    if kind == COREWEBVIEW2_PERMISSION_KIND_CAMERA { "camera origin checked" } else { &asked_from }
                ));
            }
            Ok(())
        },
    ));
    let mut token = EventRegistrationToken::default();
    if let Err(err) = unsafe { core.add_PermissionRequested(&handler, &mut token) } {
        // Nothing in the shell can deny a request without a handler, so this is
        // written down as a fault rather than worked around.
        log_line(&format!(
            "permission: the webview refused the handler, so requests fall to its default: {err}"
        ));
    } else {
        camera_policy_ready.store(true, Ordering::SeqCst);
    }
}

// An older release answered camera requests with DENY and let WebView2 save
// that choice. A prior denial can suppress the permission event in future
// versions. Only after the native user explicitly says Yes, restore the exact
// app origin's CAMERA setting to DEFAULT (never ALLOW); the ordinary one-use
// PermissionRequested handler still decides whether the device may be used.
// Do not reset other origins, microphone, or any other profile data.
#[cfg(windows)]
fn reset_app_camera_permission(
    webview: &wry::WebView,
    proxy: tao::event_loop::EventLoopProxy<UserEvent>,
    id: i64,
    intent: camera_consent::Intent,
) -> bool {
    use webview2_com::{Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_13, ICoreWebView2Profile4, COREWEBVIEW2_PERMISSION_KIND_CAMERA,
        COREWEBVIEW2_PERMISSION_STATE_DEFAULT,
    }, take_pwstr, SetPermissionStateCompletedHandler};
    use windows::core::{Interface, PCWSTR, PWSTR};
    use wry::WebViewExtWindows;

    let result = (|| -> windows::core::Result<()> {
        let core = unsafe { webview.controller().CoreWebView2()? };
        let mut source = PWSTR::null();
        unsafe { core.Source(&mut source)?; }
        let source = take_pwstr(source);
        // Only the actual top-level internal document origin. Never take a
        // renderer-provided origin or echo the IPC token from the full URL.
        let scheme = if is_internal(&source) && source.starts_with("http://uno.localhost/") {
            "http://uno.localhost"
        } else if is_internal(&source) && source.starts_with("https://uno.localhost/") {
            "https://uno.localhost"
        } else {
            return Err(windows::core::Error::from(windows::Win32::Foundation::E_ACCESSDENIED));
        };
        let profile = unsafe { core.cast::<ICoreWebView2_13>()?.Profile()? };
        let profile4 = profile.cast::<ICoreWebView2Profile4>()?;
        let origin: Vec<u16> = scheme.encode_utf16().chain(std::iter::once(0)).collect();
        let handler = SetPermissionStateCompletedHandler::create(Box::new(move |result| {
            let ok = result.is_ok();
            let _ = proxy.send_event(UserEvent::CameraProfileResetFinished { id, intent, ok });
            Ok(())
        }));
        unsafe {
            profile4.SetPermissionState(
                COREWEBVIEW2_PERMISSION_KIND_CAMERA,
                PCWSTR(origin.as_ptr()),
                COREWEBVIEW2_PERMISSION_STATE_DEFAULT,
                &handler,
            )
        }
    })();
    result.is_ok()
}

fn is_external_web(url: &str) -> bool {
    // Web links open in the browser; mail and phone links open their own app.
    // The app's own pages are not external, and a lookalike host is.
    if is_internal(url) {
        return false;
    }
    match split_url(url) {
        Some(parts) => matches!(parts.scheme.as_str(), "http" | "https" | "mailto" | "tel"),
        None => false,
    }
}

fn log_line(message: &str) {
    use std::io::Write;
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(state_dir().join("uno.log"))
    {
        let _ = writeln!(f, "shell: {message}");
    }
}

/// Hands a URL to the user's own browser, and only a web one. Anything else is
/// dropped and logged: an internal address must never reach the operating
/// system as an external link.
fn open_external(url: &str) {
    if !is_external_web(url) {
        log_line(&format!("blocked handoff to the OS: {url}"));
        return;
    }
    #[cfg(windows)]
    let mut cmd = {
        let mut c = std::process::Command::new("rundll32");
        c.arg("url.dll,FileProtocolHandler").arg(url);
        c
    };
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(url);
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(url);
        c
    };
    let _ = cmd.spawn();
}

fn core_path() -> PathBuf {
    let mut dir = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("."));
    dir.pop();
    let name = if cfg!(windows) { "uno.exe" } else { "uno" };
    dir.join(name)
}

fn json_escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', "\\n").replace('\r', "")
}

// IPC supplies a top-level fallback error and optionally a structured body.
// Preserve the latter so the page can distinguish a refused upload from an
// operation whose result is unknown, and keep metadata like retry_after.
fn core_reply_payload(value: &serde_json::Value) -> serde_json::Value {
    let body = value.get("body");
    let error = value.get("error").and_then(|v| v.as_str()).unwrap_or("");
    if error.is_empty() {
        return body.cloned().unwrap_or(serde_json::Value::Null);
    }
    let mut payload = body.and_then(|v| v.as_object()).cloned().unwrap_or_default();
    payload.insert("error".into(), serde_json::Value::String(error.into()));
    serde_json::Value::Object(payload)
}

/// Whether this process can load its own icon group, asked from inside the
/// process the taskbar is looking at.
#[cfg(windows)]
fn log_exe_icon() {
    #[link(name = "user32")]
    extern "system" {
        fn LoadIconW(instance: *mut core::ffi::c_void, name: *const u16) -> *mut core::ffi::c_void;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleW(name: *const u16) -> *mut core::ffi::c_void;
    }
    unsafe {
        let module = GetModuleHandleW(core::ptr::null());
        let icon = LoadIconW(module, 1 as *const u16);
        log_line(&format!(
            "icon: this process loads its own group: {}",
            if icon.is_null() { "no" } else { "yes" }
        ));
    }
}

#[cfg(not(windows))]
fn log_exe_icon() {}

fn set_app_id() {
    #[link(name = "shell32")]
    extern "system" {
        fn SetCurrentProcessExplicitAppUserModelID(appid: *const u16) -> i32;
    }
    let id: Vec<u16> = "Bilal.Uno.Client\0".encode_utf16().collect();
    unsafe {
        let _ = SetCurrentProcessExplicitAppUserModelID(id.as_ptr());
    }
    // Read it back, so the log says what Windows thinks this process is rather
    // than what the code intended to set.
    #[link(name = "ole32")]
    extern "system" {
        fn CoTaskMemFree(p: *mut core::ffi::c_void);
    }
    #[link(name = "shell32")]
    extern "system" {
        fn GetCurrentProcessExplicitAppUserModelID(appid: *mut *mut u16) -> i32;
    }
    unsafe {
        let mut raw: *mut u16 = core::ptr::null_mut();
        let hr = GetCurrentProcessExplicitAppUserModelID(&mut raw);
        let mut text = String::from("(none)");
        if hr == 0 && !raw.is_null() {
            let mut len = 0;
            while *raw.add(len) != 0 {
                len += 1;
            }
            text = String::from_utf16_lossy(core::slice::from_raw_parts(raw, len));
            CoTaskMemFree(raw as *mut core::ffi::c_void);
        }
        log_line(&format!("identity: this process is {text}"));
    }
}

#[cfg(not(windows))]
fn set_app_id() {}

/// One frame out of the icon group inside this exe, at the size asked for.
#[cfg(windows)]
fn icon_at(px: u32) -> Option<tao::window::Icon> {
    use tao::platform::windows::IconExtWindows;
    // Only the caption is taken from the resource for now. The taskbar slot
    // gets the bitmap it has always had: the resource icon put the generic
    // window glyph on the taskbar button, which is worse than a soft mark, and
    // this way the two sources can be compared on the same screenshot.
    if px <= 20 {
    if let Ok(icon) = tao::window::Icon::from_resource(1, Some(tao::dpi::PhysicalSize::new(px, px))) {
        log_line(&format!("icon: {px}px taken from the exe's own resource"));
        return Some(icon);
    }
    }
    // A bitmap is worse than the frame drawn for this size, but a real icon is
    // better than the generic window glyph Windows draws when there is none.
    let (rgba, size) = if px <= 20 { (ICON_16, 16u32) } else { (TRAY_ICON, 32u32) };
    log_line(&format!("icon: {px}px taken from the bitmap, the resource was not found"));
    tao::window::Icon::from_rgba(rgba.to_vec(), size, size).ok()
}

/// The caption icon, set again whenever the window moves to a monitor with a
/// different scale, because the size Windows asks for changes with the DPI.
/// The taskbar slot is not touched: the taskbar button takes its picture from
/// the app identity, not from the window, which is what the red square test in
/// the launch gate established.
#[cfg(windows)]
fn set_window_icons(window: &tao::window::Window, scale: f64) {
    use tao::platform::windows::WindowExtWindows;
    let small = ((16.0 * scale).round() as u32).max(16);
    if let Some(icon) = icon_at(small) {
        window.set_window_icon(Some(icon));
    }
}

fn main() {
    // First, before anything can panic: a shell that dies without a report is
    // the case this exists for, and a hook installed later misses exactly the
    // startup failures that are hardest to reproduce.
    crash::install();

    // Answered before anything opens a window, so a terminal, a support script
    // or CI can ask a shipped binary what it is. A windowed program has no
    // console of its own, but a redirected stdout still reaches the caller:
    // `uno-shell.exe --version > v.txt` works.
    if std::env::args().any(|arg| arg == "--version" || arg == "-V") {
        println!(
            "Uno {} ({})",
            env!("CARGO_PKG_VERSION"),
            build_stamp::display(BUILD_COMMIT, BUILD_DATE)
        );
        return;
    }

    #[cfg(windows)]
    // The installer runs `uno-shell.exe --quit` before it replaces the files.
    // This path opens no window and asks nothing: it signals the running Uno
    // and returns, so the upgrade closes the app the way the close button
    // does instead of terminating it.
    if std::env::args().any(|arg| arg == "--quit") {
        // The installer runs this and then replaces the files, so returning
        // before the app has exited would be a handshake made of timing. This
        // waits for the process to be gone and reports failure if it is not.
        let closed = single_instance::quit_running(20_000);
        log_line(&format!("close: quit asked from outside, app gone: {closed}"));
        if !closed {
            std::process::exit(1);
        }
        return;
    }

    // A tg:// link arrives as an argument, put there by Windows from the
    // registry entry the installer writes. It is read before the instance
    // check because a second Uno exists only to hand its link to the first one.
    let opening = url_scheme::argument(std::env::args().skip(1));

    #[cfg(windows)]
    // One Uno at a time, by name rather than by window title.
    if !single_instance::claim() {
        // The link is left where the running Uno will find it, and only then is
        // it asked to come forward. Writing first and signalling second is the
        // order that matters: the other process reads the file the moment it is
        // woken, so a signal that arrived before the write would lose the link.
        if let Some(link) = opening.as_deref() {
            if url_scheme::write_handoff(link) {
                if !single_instance::signal_link() {
                    log_line("link: no running Uno answered, the link was not opened");
                }
            } else {
                log_line("link: could not leave the link for the running Uno");
            }
        }
        if single_instance::focus_existing() {
            return;
        }
        log_line("shell: another Uno holds the name but showed no window; starting anyway");
    }

    log_line(&format!(
        "shell: started pid={} core={}",
        std::process::id(),
        core_path().display()
    ));
    let path = core_path();
    let mut command = Command::new(&path);
    command
        .arg("-ipc")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    // The core's own errors, including a crash, go to the same log the
    // interface can read back, so a hang is never a mystery.
    let log_path = state_dir().join("uno.log");
    let stderr = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map(Stdio::from)
        .unwrap_or_else(|_| Stdio::null());
    command.stderr(stderr);
    let log_start = std::fs::metadata(&log_path).map(|m| m.len()).unwrap_or(0);
    // The core is a background worker: no console window of its own, and no
    // taskbar button. The shell is the only window the user ever sees.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        command.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
    }
    // A core that cannot start is a state the window can explain, not a reason
    // to disappear: the window still opens and the interface reports it.
    let mut child: Option<Child> = match command.spawn() {
        Ok(child) => Some(child),
        Err(err) => {
            eprintln!("uno: could not start the core at {}: {err}", path.display());
            None
        }
    };
    match child.as_ref() {
        Some(c) => log_line(&format!("shell: core spawned pid={}", c.id())),
        None => log_line("shell: the core did not start"),
    }
    let stdin: Arc<Mutex<Option<ChildStdin>>> =
        Arc::new(Mutex::new(child.as_mut().and_then(|c| c.stdin.take())));
    let stdout = child.as_mut().and_then(|c| c.stdout.take());

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    // A toast clicked while this app was not running reaches the process through
    // COM, not through the page: Windows starts this executable and calls the
    // class object registered here. Registering before the window exists is the
    // point, because a cold start is exactly when the page is not ready yet, and
    // the script waits for it rather than assuming it.
    #[cfg(windows)]
    {
        let activation_proxy = proxy.clone();
        match toast_activation::start(move |launch| {
            let script = toast_activation::activation_script(&launch);
            let _ = activation_proxy.send_event(UserEvent::Eval(script));
        }) {
            Ok(()) => log_line("toast: activator registered"),
            Err(err) => log_line(&format!("toast: activator not registered: {err}")),
        }
    }

    // A link that started this process has no other Uno to go to. The script
    // waits for the page's event handler rather than assuming it is there, so
    // it can be sent before the window exists, exactly like an activation.
    // Not Windows-only: a tg:// argument can arrive from any desktop's handler,
    // and the script is the same one either way.
    if let Some(link) = opening.clone() {
        let _ = proxy.send_event(UserEvent::Eval(url_scheme::script(&link)));
    }

    // An upgrade asks a running Uno to leave before it touches the files. The
    // request arrives as an event so the exit happens on the event loop, in the
    // same place and in the same order as the close button.
    #[cfg(windows)]
    {
        let quit_proxy = proxy.clone();
        let quit_handle = single_instance::quit_event();
        if quit_handle != 0 {
            std::thread::spawn(move || {
                if single_instance::wait_for_quit(quit_handle) {
                    let _ = quit_proxy.send_event(UserEvent::Quit);
                }
            });
        }
    }

    // The same shape for a link: a second Uno cannot open a page of its own, so
    // it wakes this one and leaves the link in the handoff file.
    #[cfg(windows)]
    {
        let link_proxy = proxy.clone();
        if let Some(link_handle) = single_instance::link_event() {
            std::thread::spawn(move || loop {
                if !single_instance::wait_for_link(link_handle) {
                    return;
                }
                if let Some(link) = url_scheme::take_handoff() {
                    log_line("link: taken from a second Uno");
                    let _ = link_proxy.send_event(UserEvent::Eval(url_scheme::script(&link)));
                }
            });
        }
    }

    // A token the page must echo on every message. It travels in the query
    // string, which no content policy can strip. A message without it is
    // logged loudly and still forwarded: a gate that fails closed would look
    // exactly like a dead core, which is the worse failure.
    let mut token_bytes = [0u8; 16];
    getrandom::getrandom(&mut token_bytes).expect("random");
    let ipc_token: String = token_bytes.iter().map(|b| format!("{:02x}", b)).collect();
    let ipc_token_for_handler = ipc_token.clone();
    // One line each for the two things a support log has to be able to prove:
    // the page reached the shell with its token, and the core answered it.
    let token_seen = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let reply_seen = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let reply_seen_reader = reply_seen.clone();

    // Core -> shell -> webview.
    let camera_gate = Arc::new(Mutex::new(camera_consent::Gate::default()));
    let camera_policy_ready = Arc::new(AtomicBool::new(false));
    let camera_reader = camera_gate.clone();
    let reader_proxy = proxy.clone();
    thread::spawn(move || {
        let Some(stdout) = stdout else {
            let _ = reader_proxy.send_event(UserEvent::CoreGone);
            return;
        };
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            let Ok(line) = line else { break };
            if line.trim().is_empty() {
                continue;
            }
            let script = match serde_json::from_str::<serde_json::Value>(&line) {
                Ok(value) => {
                    if let Some(id) = value.get("id").and_then(|v| v.as_i64()) {
                        if !reply_seen_reader.swap(true, std::sync::atomic::Ordering::Relaxed) {
                            log_line("bridge: core replied");
                        }
                        let status = value.get("status").and_then(|v| v.as_i64()).unwrap_or(500);
                        let payload = core_reply_payload(&value);
                        let scope = value.get("account_scope").and_then(|v| v.as_str()).unwrap_or("");
                        if let Ok(mut gate) = camera_reader.lock() {
                            gate.core_reply(id, status, scope, &payload, Instant::now());
                        }
                        format!("window.__unoReply({id}, {status}, {payload}, \"{}\");", json_escape(scope))
                    } else if let Some(name) = value.get("event").and_then(|v| v.as_str()) {
                        let data = value.get("data").cloned().unwrap_or(serde_json::Value::Null);
                        let scope = value.get("account_scope").and_then(|v| v.as_str()).unwrap_or("");
                        if let Ok(mut gate) = camera_reader.lock() { gate.core_event(name, scope, &data); }
                        format!(
                            "window.__unoEvent(\"{}\", {}, \"{}\");",
                            json_escape(name),
                            data.to_string(),
                            json_escape(scope)
                        )
                    } else {
                        continue;
                    }
                }
                Err(_) => continue,
            };
            if reader_proxy.send_event(UserEvent::Eval(script)).is_err() {
                return;
            }
        }
        // The pipe closed: the core exited.
        if let Ok(mut gate) = camera_reader.lock() { gate.clear(); }
        let _ = reader_proxy.send_event(UserEvent::CoreGone);
    });

    // The same artwork the installer and the Start Menu entry use.

    // Frameless: the app draws its own title bar.
    //
    // Windows asks for two icons and they are different sizes: the caption
    // takes the small one, the taskbar takes the large one and paints it at
    // 24. Both come from the icon group inside this exe, so Windows picks the
    // frame drawn for that size instead of shrinking one bitmap, which is what
    // made the taskbar button look soft.
    // The identity the shortcuts carry too (packaging/uno.wxs). With both
    // halves in place the taskbar takes the shortcut's icon instead of the
    // file's, which is the only source a path-keyed icon cache cannot spoil.
    set_app_id();
    let mut builder = WindowBuilder::new()
        .with_title("Uno")
        .with_decorations(false)
        .with_inner_size(tao::dpi::LogicalSize::new(1280.0, 820.0))
        .with_min_inner_size(tao::dpi::LogicalSize::new(960.0, 600.0));
    #[cfg(windows)]
    {
        use tao::platform::windows::WindowBuilderExtWindows;
        // The 256px bitmap in the caption slot is the one combination that put
        // the mark on the taskbar button: every attempt to set the taskbar slot
        // itself, from the resource or from a bitmap, drew the generic glyph.
        // The exe still carries the icon group for Explorer and the shortcut.
        builder = builder.with_window_icon(tao::window::Icon::from_rgba(
            WINDOW_ICON.to_vec(),
            256,
            256,
        ).ok());
    }
    #[cfg(not(windows))]
    {
        builder = builder.with_window_icon(tao::window::Icon::from_rgba(
            TRAY_ICON.to_vec(),
            32,
            32,
        ).ok());
    }
    log_exe_icon();
    let window = builder.build(&event_loop).expect("window");
    // The taskbar slot is deliberately left alone. A window's taskbar button
    // takes its picture from the app identity Windows has for the process, not
    // from the window: filling both icon slots with a solid red square, and
    // then hiding and showing the window so its button was rebuilt, left the
    // button drawn from Uno's own mark. The caption icon is still set below,
    // because that slot does draw the title bar icon.

    let ipc_stdin = stdin.clone();
    let save_stdin = stdin.clone();
    let shell_proxy = proxy.clone();
    let window_proxy = proxy.clone();
    // Presentation only. The shell already knows whether the window is in
    // front, and while it is there is no reason to put the same news on the
    // desktop as well. Whether a message is news at all is the page's call.
    let window_focused = Arc::new(AtomicBool::new(true));
    let focus_for_bridge = window_focused.clone();
    let close_document_epoch = Arc::new(AtomicU64::new(0));
    let navigation_epoch = close_document_epoch.clone();
    let ipc_document_epoch = close_document_epoch.clone();
    let camera_navigation = camera_gate.clone();
    let camera_ipc = camera_gate.clone();
    // The Arabic picture of the packaged window. A probe launch may ask the page
    // to start in a language and a normal one may not, so the tag is resolved
    // once, written to the log before it is used - a run that was meant to be
    // Arabic says so in its log instead of being noticed in the picture - and
    // turned into the seed the page reads before it draws.
    let language_tag = developer_probe_language();
    if let Some(tag) = language_tag {
        log_line(&format!("probe: the page starts in '{tag}'"));
    }
    let language_seed = probe_language_script(language_tag);
    let mut webview_builder = WebViewBuilder::new();
    // with_additional_browser_args is a Windows extension trait in wry, so both
    // the call and the line that announces it are Windows-only. The flags
    // WebView2 adds for itself, like --embedded-browser-webview and
    // --disable-features, are still there alongside these.
    #[cfg(all(windows, feature = "probe"))]
    if let Some(args) = developer_probe_args() {
        use wry::WebViewBuilderExtWindows;
        // A shell that quietly opens a debugger is worse than one that refuses,
        // so the request is written down before it is made.
        log_line(&format!(
            "probe: asked WebView2 for a loopback debugger: {args}"
        ));
        webview_builder = webview_builder.with_additional_browser_args(args);
    }
    let webview = webview_builder
        .with_custom_protocol("uno".into(), move |_id, request| {
            let path = request.uri().path().to_string();
            // The address the webview actually asks for is the one thing the
            // guard cannot tell from the outside, and getting it wrong once
            // already cost a red build with a blank window. It is written down
            // on the first request of every run.
            static FIRST_REQUEST: std::sync::atomic::AtomicBool =
                std::sync::atomic::AtomicBool::new(true);
            if FIRST_REQUEST.swap(false, std::sync::atomic::Ordering::Relaxed) {
                log_line(&format!("page: first request {path}"));
            }
            match asset(&path) {
                Some((mime, body)) => wry::http::Response::builder()
                    .header("Content-Type", mime)
                    .header("Access-Control-Allow-Origin", "*")
                    .body(body.to_vec().into())
                    .unwrap(),
                None => {
                    log_line(&format!("asset: nothing is served at {path}"));
                    wry::http::Response::builder()
                        .status(404)
                        .header("Content-Type", "text/plain")
                        .header("Access-Control-Allow-Origin", "*")
                        .body(b"not found".to_vec().into())
                        .unwrap()
                }
            }
        })
        .with_navigation_handler(move |url: String| -> bool {
            if let Ok(mut gate) = camera_navigation.lock() { gate.clear(); }
            if is_internal(&url) {
                navigation_epoch.fetch_add(1, Ordering::SeqCst);
                return true;
            }
            if is_external_web(&url) {
                log_line(&format!("navigation: handed to the browser: {url}"));
                open_external(&url);
            } else {
                log_line(&format!("blocked navigation: {url}"));
            }
            false
        })
        .with_initialization_script(&format!(
            // Handed to the page before any of its own script runs, not added to
            // the URL: the query carries the IPC token and nothing else, and the
            // close-proof fixture refuses any page whose query is not that token
            // alone. The values are hex, digits and an @, and the language seed
            // is built from a fixed list of two tags, so no escaping is needed
            // here.
            "window.__unoBuild = '{}@{}';{}",
            BUILD_COMMIT, BUILD_DATE, language_seed
        ))
        .with_url(format!("uno://localhost/index.html?t={}", ipc_token))
        .with_ipc_handler(move |request| {
            let mut body = request.body().clone();
            let expected = ipc_token_for_handler.clone();
            // Anything the shell can answer itself is answered here, so the
            // interface still works when the core is not running.
            if let Ok(mut value) = serde_json::from_str::<serde_json::Value>(&body) {
                // The token is the only thing that separates our page from any
                // other page the webview might be showing. A message without it
                // is refused, not forwarded: forwarding it is what would let a
                // foreign page speak the core's protocol as the user.
                if value.get("token").and_then(|v| v.as_str()) != Some(expected.as_str()) {
                    log_line("bridge: refused a message without the page token");
                    return;
                }
                if !token_seen.swap(true, std::sync::atomic::Ordering::Relaxed) {
                    log_line("bridge: page token accepted");
                }
                let path = value.get("path").and_then(|v| v.as_str()).unwrap_or("");
                if path == "/__shell/close-dialog" {
                    if close_document(request.uri(), &expected) {
                        if let Some(reply) = parse_close_reply(&value) {
                            let document = ipc_document_epoch.load(Ordering::SeqCst);
                            let _ = shell_proxy.send_event(UserEvent::CloseDialogReply { document, reply });
                        }
                    }
                    return;
                }
                // Track the native-owned document's real core preflight. A
                // renderer-supplied claim cannot substitute for a core reply.
                if path == "/api/call/camera-intent" {
                    let id = value.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
                    let scope = value.get("account_scope").and_then(|v| v.as_str()).unwrap_or("");
                    let document = ipc_document_epoch.load(Ordering::SeqCst);
                    let intent = camera_consent::parse_intent(value.get("body"), scope, document);
                    let valid = cfg!(windows) && close_document(request.uri(), &expected)
                        && (1..(1_i64 << 53)).contains(&id)
                        && value.get("method").and_then(|v| v.as_str()) == Some("POST")
                        && intent.is_some();
                    if valid {
                        if let Ok(mut gate) = camera_ipc.lock() {
                            gate.begin(id, intent.expect("validated intent"), Instant::now());
                        }
                    } else {
                        let scope = serde_json::json!(scope);
                        let payload = serde_json::json!({"error":"Camera intent is unavailable."});
                        let _ = shell_proxy.send_event(UserEvent::Eval(format!("window.__unoReply({id}, 400, {payload}, {scope});")));
                        return;
                    }
                }
                if path == "/__shell/camera-consent" || path == "/__shell/camera-revoke" {
                    let id = value.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
                    let document = ipc_document_epoch.load(Ordering::SeqCst);
                    let body = value.get("body");
                    let scope = body.and_then(|v| v.get("scope")).and_then(|v| v.as_str()).unwrap_or("");
                    let intent = camera_consent::parse_intent(body.and_then(|v| v.get("intent")), scope, document);
                    let valid = cfg!(windows) && close_document(request.uri(), &expected)
                        && (1..(1_i64 << 53)).contains(&id)
                        && value.get("method").and_then(|v| v.as_str()) == Some("POST");
                    if let Some(intent) = intent.filter(|_| valid) {
                        if path == "/__shell/camera-revoke" {
                            if let Ok(mut gate) = camera_ipc.lock() { gate.revoke(&intent); }
                            let payload = serde_json::json!({"ok":true});
                            let _ = shell_proxy.send_event(UserEvent::Eval(format!("window.__unoReply({id}, 200, {payload});")));
                            return;
                        }
                        if camera_ipc.lock().ok().is_some_and(|mut gate| gate.begin_prompt(&intent, Instant::now())) {
                            // Locale selects fixed native copy only; it has no effect on
                            // scope, core admission, permission or the user decision.
                            let arabic = body.and_then(|v| v.get("lang")).and_then(|v| v.as_str()) == Some("ar");
                            let _ = shell_proxy.send_event(UserEvent::CameraConsent { id, intent, arabic });
                            return;
                        }
                    }
                    let payload = serde_json::json!({"error":"Camera consent is unavailable."});
                    let _ = shell_proxy.send_event(UserEvent::Eval(format!("window.__unoReply({id}, 403, {payload});")));
                    return;
                }
                // Account retirement/reselection clears a pending native
                // permit even if the page is busy or never sends revoke.
                if value.get("method").and_then(|v| v.as_str()) == Some("POST")
                    && (path.starts_with("/api/accounts/") || path == "/api/logout" || path == "/api/auth/logout" || path == "/api/call/end") {
                    if let Ok(mut gate) = camera_ipc.lock() { gate.clear(); }
                }
                if path == "/api/video/save" {
                    let id = value.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
                    let scope = value.get("account_scope").and_then(|v| v.as_str()).unwrap_or("");
                    let request = value.get("body");
                    let media_id = request.and_then(|v| v.get("msg_id")).and_then(|v| v.as_i64()).unwrap_or(0);
                    let peer = request.and_then(|v| v.get("peer")).and_then(|v| v.as_str()).unwrap_or("");
                    let format = request.and_then(|v| v.get("format")).and_then(|v| v.as_str()).unwrap_or("");
                    if value.get("method").and_then(|v| v.as_str()) == Some("POST")
                        && (1..(1_i64 << 53)).contains(&id)
                        && scope.len() == 32 && scope.bytes().all(|c| c.is_ascii_hexdigit())
                        && peer.split_once(':').is_some_and(|(kind, n)| {
                            matches!(kind, "user" | "chat" | "channel")
                                && n.parse::<i64>().is_ok_and(|id| id > 0 && n == id.to_string())
                        })
                        && (1..=i32::MAX as i64).contains(&media_id)
                        && download_preferences::video_intent(request)
                    {
                        let format = match format {
                            "mkv" | "webm" | "mov" | "avi" | "mpeg" | "mpg" | "m4v" | "3gp" | "ts" => format,
                            _ => "mp4",
                        };
                        let _ = shell_proxy.send_event(UserEvent::SaveVideo {
                            id, scope: scope.to_owned(), peer: peer.to_owned(), msg_id: media_id, format: format.to_owned(),
                        });
                    } else {
                        let payload = serde_json::json!({ "error": "The video selection is no longer valid." });
                        let scope = serde_json::json!(scope);
                        let _ = shell_proxy.send_event(UserEvent::Eval(format!("window.__unoReply({id}, 400, {payload}, {scope});")));
                    }
                    return;
                }
                if path == download_preferences::SETTINGS_ROUTE {
                    let id = value.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
                    let method = value.get("method").and_then(|v| v.as_str()).unwrap_or("");
                    if (1..(1_i64 << 53)).contains(&id) {
                        if let Some(command) = download_preferences::command(method, value.get("body")) {
                            let _ = shell_proxy.send_event(UserEvent::DownloadPreferences { id, command });
                        } else {
                            let response = serde_json::json!({ "error": "That download setting is not valid." });
                            let _ = shell_proxy.send_event(UserEvent::Eval(format!("window.__unoReply({id}, 400, {response});")));
                        }
                    }
                    return;
                }
                if path.starts_with("/__shell/") {
                    let id = value.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
                    let payload = match path {
                        "/__shell/window" => {
                            let action = value
                                .get("body")
                                .and_then(|b| b.get("action"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            let cmd = match action {
                                "minimize" => Some(WindowCommand::Minimize),
                                "maximize" => Some(WindowCommand::ToggleMaximize),
                                "close" => Some(WindowCommand::Close),
                                _ => None,
                            };
                            if let Some(c) = cmd {
                                let _ = window_proxy.send_event(UserEvent::Window(c));
                            }
                            serde_json::json!({ "ok": cmd.is_some() })
                        }
                        "/__shell/open" => {
                            let url = value
                                .get("body")
                                .and_then(|b| b.get("url"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            let allowed = is_external_web(url);
                            if allowed {
                                open_external(url);
                            } else {
                                log_line(&format!("blocked handoff: {url}"));
                            }
                            serde_json::json!({ "ok": allowed })
                        }
                        "/__shell/notify" => {
                            let body = value.get("body");
                            let field = |name: &str| {
                                body.and_then(|b| b.get(name)).and_then(|v| v.as_str()).unwrap_or("")
                            };
                            let peer = field("peer");
                            let owner = field("owner");
                            let title = field("title");
                            let preview = field("preview");
                            let msg_id = body
                                .and_then(|b| b.get("msg_id"))
                                .and_then(|v| v.as_i64())
                                .unwrap_or(0);
                            if focus_for_bridge.load(Ordering::SeqCst) {
                                // The window is telling you already.
                                serde_json::json!({ "shown": false, "reason": "focused" })
                            } else if peer.is_empty() || owner.is_empty() || msg_id <= 0 {
                                serde_json::json!({ "shown": false, "reason": "incomplete" })
                            } else {
                                // JSON, not a joined string: a peer key, a title
                                // or a preview containing any character at all
                                // cannot then land in the wrong field on the way
                                // back. The page builds these three facts and the
                                // page reads them; the shell only carries them.
                                let launch = serde_json::json!({
                                    "peer": peer,
                                    "msg_id": msg_id,
                                    "owner": owner,
                                })
                                .to_string();
                                let proxy = shell_proxy.clone();
                                let activate = move |arguments: String| {
                                    let _ = proxy.send_event(UserEvent::Eval(format!(
                                        "window.__unoToastActivated(\"{}\");",
                                        json_escape(&arguments)
                                    )));
                                };
                                match toast::show(&launch, title, preview, activate) {
                                    Ok(shown) => serde_json::json!({ "shown": shown }),
                                    Err(err) => {
                                        log_line(&format!("toast: {err}"));
                                        serde_json::json!({ "shown": false, "reason": err })
                                    }
                                }
                            }
                        }
                        "/__shell/unnotify" => {
                            // The page withdraws a toast the moment the chat is
                            // read, or every toast when the account goes away.
                            // Windows keeps the notification after this process
                            // drops the object, so this is the only way the
                            // history stops offering a click the page would
                            // refuse.
                            let body = value.get("body");
                            let all = body
                                .and_then(|b| b.get("all"))
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false);
                            let peer = body
                                .and_then(|b| b.get("peer"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            let owner = body
                                .and_then(|b| b.get("owner"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            let msg_id = body
                                .and_then(|b| b.get("msg_id"))
                                .and_then(|v| v.as_i64())
                                .unwrap_or(0);
                            let result = if all {
                                toast::clear()
                            } else if peer.is_empty() || owner.is_empty() || msg_id <= 0 {
                                // The account, the chat and the read cursor are
                                // what make a withdrawal about one toast rather
                                // than about whatever is in the history now.
                                Err("a withdrawal needs the peer, the owning account and the read cursor".to_string())
                            } else {
                                toast::withdraw(peer, owner, msg_id)
                            };
                            match result {
                                Ok(()) => serde_json::json!({ "ok": true }),
                                Err(err) => {
                                    log_line(&format!("toast: {err}"));
                                    serde_json::json!({ "ok": false, "reason": err })
                                }
                            }
                        }
                        "/__shell/log" => serde_json::json!({ "lines": log_tail_from(log_start, 120) }),
                        "/__shell/info" => serde_json::json!({
                            "core_path": core_path().display().to_string(),
                            "core_exists": core_path().exists(),
                            "log_path": state_dir().join("uno.log").display().to_string(),
                            "lines": log_tail_from(log_start, 120),
                        }),
                        _ => serde_json::json!({ "error": "unknown shell request" }),
                    };
                    // The request's own scope, not an empty one: the page records
                    // the scope by path, and a reply whose scope it does not
                    // recognise is a reply it cannot match to its request.
                    let scope = value
                        .get("account_scope")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let script = format!(
                        "window.__unoReply({id}, 200, {payload}, \"{}\");",
                        json_escape(scope)
                    );
                    let _ = shell_proxy.send_event(UserEvent::Eval(script));
                    return;
                }
                // Only the native picker may add trusted pipe fields. Keep
                // exactly the renderer envelope, rather than trying to remove
                // individual field names that Go could read case-insensitively.
                if let Some(envelope) = value.as_object_mut() {
                    let before = envelope.len();
                    envelope.retain(|name, _| matches!(
                        name.as_str(), "id" | "path" | "method" | "account_scope" | "body" | "token"
                    ));
                    if envelope.len() != before {
                        body = value.to_string();
                    }
                }
            } else {
                // An unparsed message has not passed the token or envelope
                // checks. Never let a second parser grant it authority.
                return;
            }
            if let Ok(mut guard) = ipc_stdin.lock() {
                if let Some(core) = guard.as_mut() {
                    let _ = core.write_all(body.as_bytes());
                    let _ = core.write_all(b"\n");
                    let _ = core.flush();
                }
            }
        })
        .build(&window)
        .expect("webview");

    // Before the page can ask for anything, so the answer is ours and not a
    // default nobody can see.
    #[cfg(windows)]
    {
        // Keep the existing microphone negative-control seam: deleting this
        // call still removes the actual host handler.
        let install_permission_policy = |view: &wry::WebView| {
            install_permission_policy_for_calls(view, camera_gate.clone(), close_document_epoch.clone(), camera_policy_ready.clone());
        };
        install_permission_policy(&webview);
    }

    // The window is an app, not a page: the browser's own menu and keys go
    // before the first paint, not after somebody has already used them.
    #[cfg(windows)]
    install_desktop_policy(&webview);

    // The tray is how Uno keeps running after the window goes away, and where
    // the close behaviour can be changed later.
    let mut action = load_close_action();
    let download_prefs_path = state_dir().join("download-preferences.json");
    let mut download_prefs = download_preferences::Preferences::load(&download_prefs_path);
    // A fresh window is in front, so nothing is nudged until it loses focus.
    let mut focused = true;
    let mut tray: Option<TrayIcon> = None;
    // The menu is a window of our own. A platform menu cannot take the page's
    // palette or direction, cannot carry the remembered close behaviour as a
    // state, and cannot be measured.
    //
    // It is not built here. A second top-level window exists from the moment it
    // is created, and its creation deactivates the main window: the shell then
    // records the app as not in front, and the camera gate and the close prompt
    // - which read that one flag - stop asking. So startup is left exactly as
    // it was, with the platform menu on the tray icon, and our window is built
    // when the menu is asked for, on the first tray click, and kept warm from
    // then on. A first click that takes longer is a cost a person understands;
    // a warm-up hung on the window losing focus is a behaviour change nobody
    // would predict, and a native dialog would pay for it.
    let mut popup_menu: Option<(tao::window::Window, wry::WebView)> = None;
    let mut popup_id: Option<tao::window::WindowId> = None;
    // One attempt, and its answer stands for the session: a menu that is
    // sometimes a Windows popup and sometimes ours would make the measured
    // number mean nothing.
    let mut popup_tried = false;
    let popup_token = ipc_token.clone();
    let popup_proxy = proxy.clone();
    let menu = Menu::new();
    let header = MenuItem::new(close_label(action), false, None);
    let open_item = MenuItem::new("Open Uno", true, None);
    let ask_item = MenuItem::new("Ask me each time", true, None);
    let tray_choice = MenuItem::new("Keep running in the tray", true, None);
    let quit_choice = MenuItem::new("Quit when I close the window", true, None);
    let quit_now = MenuItem::new("Quit Uno", true, None);
    let _ = menu.append_items(&[
        &header,
        &open_item,
        &PredefinedMenuItem::separator(),
        &ask_item,
        &tray_choice,
        &quit_choice,
        &PredefinedMenuItem::separator(),
        &quit_now,
    ]);
    let native = NativeMenu { header, open_item, ask_item, tray_choice, quit_choice, quit_now };
    if let Ok(icon) = tray_icon::Icon::from_rgba(TRAY_ICON.to_vec(), 32, 32) {
        tray = TrayIconBuilder::new()
            .with_menu(Box::new(menu))
            .with_menu_on_left_click(false)
            .with_tooltip("Uno")
            .with_icon(icon)
            .build()
            .ok();
    }

    // Measured from the request to show the menu to the page's own word that it
    // is on screen, so the number in the pull request is the one the app
    // produces rather than one the shell guessed at.
    let mut tray_shown_at: Option<Instant> = None;
    // When the popup last went away because it lost the focus, which is what a
    // click elsewhere - including on the tray icon itself - produces.
    let mut popup_hidden_at: Option<Instant> = None;
    // The probe's own start, so the first open - the one that pays for the
    // window and the page - is a number too, and not a guess about how much
    // slower it is.
    let mut probe_build_at: Option<Instant> = None;
    let mut tray_shown_label = "the click";
    // The page says when its own script has run. Anything asked of it before
    // that is lost, so a show waits for it rather than racing it.
    let mut menu_ready = false;
    let mut pending_show: Option<((f64, f64), CloseAction)> = None;
    // The probe calls the same show path once at startup, from the installed
    // binary, because a runner has nobody to click a tray icon. It measures the
    // show path and not the wait for a physical click, which is Windows' and
    // not ours.
    let mut probe_pending = std::env::var("UNO_TRAY_MENU_PROBE").is_ok_and(|value| value == "1");
    let probe_icon = event_loop
        .primary_monitor()
        .map(|monitor| {
            let origin = monitor.position();
            let size = monitor.size();
            (
                f64::from(origin.x + size.width as i32 - 40),
                f64::from(origin.y + size.height as i32 - 40),
            )
        })
        .unwrap_or((900.0, 700.0));
    let mut close_prompt = Prompt::default();
    let mut native_close = NativePrompt::default();
    event_loop.run(move |event, event_target, control_flow| {
        *control_flow = ControlFlow::Wait;
        let mut wants_close = false;
        let mut answer: Option<Option<bool>> = None;
        match event {
            Event::NewEvents(_) => {
                // The probe asks for the menu at startup, so it builds it here:
                // the same build the focus loss does, on the same path.
                if probe_pending && !popup_tried {
                    probe_build_at = Some(Instant::now());
                    warm_popup_menu(
                        &mut popup_menu, &mut popup_id, &mut popup_tried,
                        &tray, event_target, &popup_token, &popup_proxy,
                    );
                }
                // One queue or the other: the tray icon has our window or the
                // platform menu, never both.
                while let Ok(click) = TrayIconEvent::receiver().try_recv() {
                    let TrayIconEvent::Click { button, position, .. } = click else {
                        continue;
                    };
                    if !matches!(button, MouseButton::Left | MouseButton::Right) {
                        continue;
                    }
                    if popup_menu.is_none() {
                        warm_popup_menu(
                            &mut popup_menu, &mut popup_id, &mut popup_tried,
                            &tray, event_target, &popup_token, &popup_proxy,
                        );
                    }
                    if popup_menu.is_none() {
                        // No window and no second attempt: the platform menu
                        // has this click, and the loop below answers it.
                        continue;
                    }
                    // A native modal is already asking something. Opening the
                    // menu over it would put two questions on the screen.
                    if native_close.pending() {
                        continue;
                    }
                    // The icon sits in the taskbar, so the menu goes above it.
                    // The work area, not the screen: the screen's edge is behind
                    // the taskbar, and a menu placed against it lands underneath
                    // the very thing that was clicked.
                    if menu_ready {
                        match tray_click(&popup_menu, popup_hidden_at.take(), (position.x, position.y), action) {
                            TrayClick::Shown(at) => {
                                tray_shown_at = Some(at);
                                tray_shown_label = "the click";
                            }
                            TrayClick::Hidden => log_line("tray: the menu went away, as a second click should"),
                            TrayClick::NoMenu => {}
                        }
                    } else {
                        pending_show = Some(((position.x, position.y), action));
                    }
                }
                // The platform menu answers only while our own window does not
                // exist: once it does, the tray icon has no menu to open.
                if popup_menu.is_none() {
                let items = &native;
                while let Ok(menu_event) = MenuEvent::receiver().try_recv() {
                    // A native modal used to block this queue. Keep its
                    // decision exclusive, except for the explicit Quit command.
                    if native_close.pending() && menu_event.id != *items.quit_now.id() {
                        continue;
                    }
                    if menu_event.id == *items.open_item.id() {
                        window.set_visible(true);
                        window.set_focus();
                        continue;
                    } else if menu_event.id == *items.ask_item.id() {
                        action = CloseAction::Ask;
                    } else if menu_event.id == *items.tray_choice.id() {
                        action = CloseAction::Tray;
                    } else if menu_event.id == *items.quit_choice.id() {
                        action = CloseAction::Quit;
                    } else if menu_event.id == *items.quit_now.id() {
                        let code = core_shutdown_exit_code(stop_core(&mut child));
                        tray = None;
                        *control_flow = ControlFlow::Exit;
                        if code != 0 {
                            std::process::exit(code);
                        }
                        return;
                    } else {
                        continue;
                    }
                    if let Some(id) = close_prompt.cancel() {
                        dismiss_close(&webview, &id);
                    }
                    save_close_action(action);
                    items.header.set_text(close_label(action));
                }
                }
            }
            Event::UserEvent(UserEvent::TrayMenu(message)) => match message {
                TrayMenuMsg::Chosen(id) => {
                    if let Some((tray_window, _)) = popup_menu.as_ref() {
                        tray_window.set_visible(false);
                    }
                    match id.as_str() {
                        "open" => {
                            window.set_visible(true);
                            window.set_focus();
                        }
                        "quit" => {
                            let code = core_shutdown_exit_code(stop_core(&mut child));
                            tray = None;
                            *control_flow = ControlFlow::Exit;
                            if code != 0 {
                                std::process::exit(code);
                            }
                            return;
                        }
                        "streamer" => {
                            // The page owns this setting, so the tray asks the
                            // page rather than keeping a copy of its state: a
                            // menu that remembered a switch it cannot read is a
                            // menu that goes stale the moment Settings is used.
                            let _ = webview.evaluate_script("window.__unoToggleStreamer?.()");
                        }
                        "ask" | "tray" | "quit-on-close" => {
                            action = match id.as_str() {
                                "tray" => CloseAction::Tray,
                                "quit-on-close" => CloseAction::Quit,
                                _ => CloseAction::Ask,
                            };
                            // A prompt already on screen is asking about the
                            // old behaviour, so it goes with it.
                            if let Some(prompt) = close_prompt.cancel() {
                                dismiss_close(&webview, &prompt);
                            }
                            save_close_action(action);
                        }
                        _ => {}
                    }
                }
                TrayMenuMsg::Ready => {
                    menu_ready = true;
                    if probe_pending {
                        probe_pending = false;
                        match show_menu(&popup_menu, probe_icon, action) {
                            Some(at) => {
                                tray_shown_at = Some(at);
                                tray_shown_label = "the show request";
                                log_line("tray: probe, the same show path the click uses");
                                // The second click, through the same decision the
                                // click path uses: an open menu must go away. The
                                // verdict is read from the window rather than from
                                // what the decision returned, so a decision that
                                // says it hid something that is still on screen
                                // fails here instead of passing.
                                let _ = tray_click(&popup_menu, None, probe_icon, action);
                                let still_up = popup_menu
                                    .as_ref()
                                    .is_some_and(|(w, _)| w.is_visible());
                                if still_up {
                                    log_line("tray: probe toggle failed, the second click did not hide the menu");
                                } else {
                                    log_line("tray: probe toggle, the second click hid the menu");
                                }
                            }
                            None => log_line("tray: probe, no menu window to show"),
                        }
                    }
                    if let Some((icon, action)) = pending_show.take() {
                        tray_shown_at = show_menu(&popup_menu, icon, action);
                        tray_shown_label = "the click";
                    }
                }
                TrayMenuMsg::Close => {
                    if let Some((tray_window, _)) = popup_menu.as_ref() {
                        tray_window.set_visible(false);
                    }
                }
                TrayMenuMsg::Shown => {
                    if let Some(at) = tray_shown_at.take() {
                        log_line(&format!(
                            "tray: on screen {} ms after {}",
                            at.elapsed().as_millis(),
                            tray_shown_label
                        ));
                    }
                    if let Some(start) = probe_build_at.take() {
                        log_line(&format!(
                            "tray: first open took {} ms from building the window",
                            start.elapsed().as_millis()
                        ));
                    }
                }
            },
            Event::UserEvent(UserEvent::CameraConsent { id, intent, arabic }) => {
                let current = focused && camera_policy_ready.load(Ordering::SeqCst)
                    && camera_gate.lock().ok().is_some_and(|gate|
                    gate.prompt_current(&intent, close_document_epoch.load(Ordering::SeqCst), Instant::now()));
                // The user's explicit native decision, not a renderer-supplied
                // boolean, is the final authority. Do not hold the gate mutex
                // while showing a modal dialog.
                let (title, description) = camera_consent::prompt_copy(arabic);
                let approved = current && cfg!(windows) &&
                    rfd::MessageDialog::new().set_parent(&window)
                    .set_title(title)
                    .set_description(description)
                    .set_buttons(rfd::MessageButtons::YesNo).show() == rfd::MessageDialogResult::Yes;
                #[cfg(windows)]
                if approved && reset_app_camera_permission(&webview, proxy.clone(), id, intent.clone()) {
                    // Keep the intent in Prompting until the profile operation
                    // completes. Cancellation/retirement invalidates it.
                    return;
                }
                let ok = camera_gate.lock().ok().is_some_and(|mut gate|
                    gate.finish_prompt(&intent, false, close_document_epoch.load(Ordering::SeqCst), Instant::now()));
                let payload = serde_json::json!({"ok":ok});
                let _ = webview.evaluate_script(&format!("window.__unoReply({id}, 200, {payload});"));
            }
            Event::UserEvent(UserEvent::CameraProfileResetFinished { id, intent, ok }) => {
                // The native Yes is not a permit to use a stale account or
                // document. Only the current prompting intent may arm.
                let allowed = camera_gate.lock().ok().is_some_and(|mut gate|
                    gate.finish_prompt(&intent, ok && camera_policy_ready.load(Ordering::SeqCst), close_document_epoch.load(Ordering::SeqCst), Instant::now()));
                log_line(if ok { "camera profile: exact origin default restored" } else { "camera profile: exact origin reset failed" });
                let payload = serde_json::json!({"ok":allowed});
                let _ = webview.evaluate_script(&format!("window.__unoReply({id}, 200, {payload});"));
            }
            Event::UserEvent(UserEvent::DownloadPreferences { id, command }) => {
                use download_preferences::Command;
                let mut next = download_prefs.clone();
                let mut cancelled = false;
                let mut error = None;
                let change = !matches!(&command, Command::Read) && cfg!(windows);
                if change {
                    match command {
                        Command::Read => (),
                        Command::Ask(ask) => next.ask = ask,
                        Command::Reset => next.folder = None,
                        Command::Choose => {
                            let mut dialog = rfd::FileDialog::new().set_parent(&window).set_title("Choose the download folder");
                            if let Some(folder) = next.folder.as_ref() { dialog = dialog.set_directory(folder); }
                            match dialog.pick_folder() {
                                None => cancelled = true,
                                Some(folder) if download_preferences::selected_local_folder(&folder) => next.folder = Some(folder),
                                Some(_) => error = Some("Choose an existing local folder without links."),
                            }
                        }
                    }
                    if !cancelled && error.is_none() && next != download_prefs {
                        if next.save(&download_prefs_path).is_ok() {
                            download_prefs = next;
                        } else {
                            error = Some("Uno could not save the download settings.");
                        }
                    }
                }
                let (status, response) = if let Some(error) = error {
                    (400, serde_json::json!({ "error": error }))
                } else {
                    (200, download_prefs.response(cancelled))
                };
                let _ = webview.evaluate_script(&format!("window.__unoReply({id}, {status}, {response});"));
            }
            Event::UserEvent(UserEvent::SaveVideo { id, scope, peer, msg_id, format }) => {
                let finish = |status, payload: serde_json::Value| {
                    let scope = serde_json::json!(scope);
                    let _ = webview.evaluate_script(&format!("window.__unoReply({id}, {status}, {payload}, {scope});"));
                };
                // The browser never supplies a destination or receives the
                // selected path. Only the shell chooses a trusted pipe mode.
                use download_preferences::{video_line, VideoDestination};
                let line = if !cfg!(windows) || download_prefs.ask {
                    let mut dialog = rfd::FileDialog::new()
                        .set_parent(&window)
                        .set_title("Save video")
                        .add_filter("Video", &[format.as_str()])
                        .set_file_name(format!("Uno video {msg_id}.{format}"));
                    if let Some(folder) = download_prefs.folder.as_ref() { dialog = dialog.set_directory(folder); }
                    let Some(path) = dialog.save_file() else {
                        finish(200, serde_json::json!({ "cancelled": true }));
                        return;
                    };
                    video_line(id, &scope, &peer, msg_id, VideoDestination::Picked(&path))
                } else {
                    video_line(id, &scope, &peer, msg_id, VideoDestination::Automatic(download_prefs.folder.as_deref()))
                };
                let Some(line) = line else {
                    finish(400, serde_json::json!({ "error": "Uno could not use the selected filename." }));
                    return;
                };
                let sent = save_stdin.lock().ok().is_some_and(|mut guard| {
                    guard.as_mut().is_some_and(|core| writeln!(core, "{line}").and_then(|_| core.flush()).is_ok())
                });
                if !sent {
                    finish(503, serde_json::json!({ "error": "Uno could not start saving this video." }));
                }
            }
            Event::UserEvent(UserEvent::Eval(script)) => {
                // A message that arrives while the window is not in front is
                // worth a nudge: the taskbar button asks for attention and the
                // tray tooltip says why. A desktop client that stays silent is
                // not one anybody keeps open all day.
                if !focused && script.starts_with("window.__unoEvent(\"message\"") {
                    window.request_user_attention(Some(UserAttentionType::Informational));
                    if let Some(t) = tray.as_ref() {
                        let _ = t.set_tooltip(Some("Uno: new message"));
                    }
                }
                let _ = webview.evaluate_script(&script);
            }
            // The menu window's own events, before the window arms below: those
            // arms decide whether the app is in front, and a menu that takes
            // the pointer must not tell the shell the app went away.
            Event::WindowEvent { event, window_id, .. }
                if Some(window_id) == popup_id =>
            {
                match event {
                    WindowEvent::Focused(false) => {
                        if let Some((tray_window, _)) = popup_menu.as_ref() {
                            tray_window.set_visible(false);
                            // When it went away, so a click arriving straight
                            // after it is read as the closing one.
                            popup_hidden_at = Some(Instant::now());
                        }
                    }
                    // A menu taking the focus says nothing about whether this
                    // app is in front: it is not allowed to write the flag the
                    // notification and camera decisions read. Its own focus
                    // gain is consumed here and goes no further.
                    WindowEvent::Focused(true) => {}
                    WindowEvent::CloseRequested => {
                        if let Some((tray_window, _)) = popup_menu.as_ref() {
                            tray_window.set_visible(false);
                        }
                    }
                    _ => {}
                }
            }
            Event::WindowEvent {
                event: WindowEvent::ScaleFactorChanged { scale_factor, .. },
                ..
            } => {
                #[cfg(windows)]
                set_window_icons(&window, scale_factor);
                #[cfg(not(windows))]
                let _ = scale_factor;
            }
            Event::WindowEvent {
                event: WindowEvent::Focused(is_focused),
                ..
            } => {
                focused = is_focused;
                window_focused.store(is_focused, Ordering::SeqCst);
                if focused {
                    if let Some(t) = tray.as_ref() {
                        let _ = t.set_tooltip(Some("Uno"));
                    }
                    window.request_user_attention(None);
                }
            }
            Event::UserEvent(UserEvent::Window(cmd)) => match cmd {
                WindowCommand::Minimize => window.set_minimized(true),
                WindowCommand::ToggleMaximize => window.set_maximized(!window.is_maximized()),
                // The app's own title bar closes the window too, and it used to
                // do it without asking and without ending the process: the
                // window went away and a windowless Uno kept running. Same
                // decision as the title bar's X, so there is one close path.
                WindowCommand::Close => wants_close = true,
            },
            Event::UserEvent(UserEvent::CloseDialogReply { document, reply }) => {
                if action == CloseAction::Ask && document == close_document_epoch.load(Ordering::SeqCst) {
                    let received = close_prompt.receive(Instant::now(), document, reply);
                    if let Some(line) = received.log {
                        log_line(&line);
                    }
                    if let Some((id, choice)) = received.answer {
                        dismiss_close(&webview, &id);
                        answer = Some(Some(choice == CloseChoice::Tray));
                    }
                }
            }
            #[cfg(windows)]
            Event::UserEvent(UserEvent::NativeCloseReply { id, answer: result }) => {
                if native_close.finish(&id) && action == CloseAction::Ask {
                    answer = result.map(Some);
                }
            }
            Event::UserEvent(UserEvent::Quit) => {
                log_line("close: quitting, asked from outside");
                let code = core_shutdown_exit_code(stop_core(&mut child));
                tray = None;
                *control_flow = ControlFlow::Exit;
                std::process::exit(code);
            }
            Event::UserEvent(UserEvent::CoreGone) => {
                let code = child
                    .as_mut()
                    .and_then(|c| c.try_wait().ok().flatten())
                    .map(|status| status.code().map(|c| c.to_string()).unwrap_or_else(|| "none".into()))
                    .unwrap_or_else(|| "still running".into());
                let info = serde_json::json!({
                    "reason": format!("the core exited (code {code})"),
                    "core_path": core_path().display().to_string(),
                    "core_exists": core_path().exists(),
                    "exit_code": code,
                    "log_path": state_dir().join("uno.log").display().to_string(),
                    "lines": log_tail_from(log_start, 120),
                });
                let _ = webview.evaluate_script(&format!(
                    "window.__unoEvent && window.__unoEvent(\"core_exit\", {});",
                    info
                ));
            }
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => wants_close = true,
            _ => {}
        }

        let now = Instant::now();
        let document = close_document_epoch.load(Ordering::SeqCst);
        let mut fallback = action == CloseAction::Ask
            && close_prompt.deadline().is_some_and(|d| now >= d);
        if wants_close && !fallback && !native_close.pending() {
            if action != CloseAction::Ask {
                answer = Some(None);
            } else if let Some(scripted) = developer_close_answer() {
                answer = Some(Some(scripted));
            } else {
                let script = match close_prompt.request(now, document, close_nonce) {
                    RendererCall::Show(id) => {
                        let id = serde_json::json!(id);
                        Some(format!("window.__unoNativeClose?.show({id});"))
                    }
                    RendererCall::Probe(id, nonce) => {
                        let id = serde_json::json!(id);
                        let nonce = serde_json::json!(nonce);
                        Some(format!("window.__unoNativeClose?.probe({id}, {nonce});"))
                    }
                    RendererCall::Noop => None,
                    RendererCall::NativeFallback => {
                        fallback = true;
                        None
                    }
                };
                if let Some(script) = script {
                    fallback = webview.evaluate_script(&script).is_err();
                }
            }
        }
        if fallback && answer.is_none() {
            // Every fallback says so, with the session and its state. The two
            // loud cases were named before; the silent one was a page that drew
            // the dialog and never told the shell it had presented, which is
            // exactly when a log is the only evidence there is.
            log_line(&format!(
                "close: falling back to the native dialog, {}",
                close_prompt.describe()
            ));
            if let Some(id) = close_prompt.cancel() {
                dismiss_close(&webview, &id);
            }
            // Timeout or a renderer failure never closes or hides on its own.
            // Leave the decision to the existing native prompt.
            #[cfg(windows)]
            if let Some(id) = native_close.begin(close_nonce) {
                let dialog = native_close_dialog(&window);
                let reply_id = id.clone();
                let native_proxy = proxy.clone();
                // rfd supports modal Win32 dialogs on a worker. Calling show
                // inside Tao's event callback buffers the installer Quit event
                // until a person responds, which can stall an upgrade.
                if thread::Builder::new()
                    .name("uno-close-fallback".to_owned())
                    .spawn(move || {
                        let answer = native_close_answer(dialog);
                        let _ = native_proxy.send_event(UserEvent::NativeCloseReply {
                            id: reply_id,
                            answer,
                        });
                    })
                    .is_err()
                {
                    native_close.finish(&id);
                    log_line("close: could not open native confirmation");
                }
            }
            #[cfg(not(windows))]
            {
                answer = native_close_answer(native_close_dialog(&window)).map(Some);
            }
        }

        if let Some(answer) = answer {
            if let Some(id) = close_prompt.cancel() {
                dismiss_close(&webview, &id);
            }
            match close_plan(action, answer) {
                ClosePlan::Hide => {
                    if action == CloseAction::Ask {
                        action = CloseAction::Tray;
                        save_close_action(action);
                        native.header.set_text(close_label(action));
                    }
                    log_line("close: hiding to the tray");
                    window.set_visible(false);
                }
                ClosePlan::Exit => {
                    log_line("close: quitting");
                    let code = core_shutdown_exit_code(stop_core(&mut child));
                    tray = None;
                    *control_flow = ControlFlow::Exit;
                    // A hidden/windowless process is not a completed quit.
                    std::process::exit(code);
                }
            }
        }
        if let Some(deadline) = close_prompt.deadline() {
            *control_flow = ControlFlow::WaitUntil(deadline);
        }
    });
}

// An unsuccessful kill may simply mean the child already exited. Only a
// successful wait confirms it is gone; keep the handle if the wait fails.
fn stop_core(child: &mut Option<Child>) -> std::io::Result<()> {
    stop_owned_core(child, |child| {
        let _ = child.kill();
        child.wait().map(|_| ())
    })
}

fn stop_owned_core<T>(
    child: &mut Option<T>,
    stop: impl FnOnce(&mut T) -> std::io::Result<()>,
) -> std::io::Result<()> {
    if let Some(owned) = child.as_mut() {
        stop(owned)?;
        *child = None;
    }
    Ok(())
}

fn core_shutdown_exit_code(result: std::io::Result<()>) -> i32 {
    match result {
        Ok(()) => 0,
        Err(err) => {
            log_line(&format!("close: core shutdown not confirmed: {err}"));
            1
        }
    }
}

#[cfg(test)]
#[test]
fn requires_confirmed_worker_exit() {
    let mut worker = Some(());
    let code = core_shutdown_exit_code(stop_owned_core(&mut worker, |_| {
        Err(std::io::Error::other("injected wait failure"))
    }));
    assert_ne!(code, 0);
    assert!(worker.is_some(), "retain ownership when shutdown could not be confirmed");
    assert_eq!(core_shutdown_exit_code(stop_owned_core(&mut worker, |_| Ok(()))), 0);
    assert!(worker.is_none());
    assert_eq!(core_shutdown_exit_code(stop_owned_core(&mut worker, |_| {
        panic!("no wait required when no worker was spawned")
    })), 0);
}

/// The work area of the monitor a point is on: the screen minus the taskbar and
/// any other panel the person has put there. The tray icon lives inside the
/// taskbar, so the screen's own edge is the wrong edge to place a menu against.
#[cfg(windows)]
fn work_area_at(x: f64, y: f64) -> Option<(f64, f64, f64, f64)> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    unsafe {
        let monitor = MonitorFromPoint(
            POINT { x: x as i32, y: y as i32 },
            MONITOR_DEFAULTTONEAREST,
        );
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if GetMonitorInfoW(monitor, &mut info).as_bool() {
            let area = info.rcWork;
            Some((
                area.left as f64,
                area.top as f64,
                area.right as f64,
                area.bottom as f64,
            ))
        } else {
            None
        }
    }
}

#[cfg(not(windows))]
fn work_area_at(_x: f64, _y: f64) -> Option<(f64, f64, f64, f64)> {
    None
}

/// The platform menu's items, kept only when our own menu could not start.
struct NativeMenu {
    header: MenuItem,
    open_item: MenuItem,
    ask_item: MenuItem,
    tray_choice: MenuItem,
    quit_choice: MenuItem,
    quit_now: MenuItem,
}

/// Builds the menu window and its page, once. Returns why it could not.
///
/// Called the first time nothing is waiting for it - the main window losing the
/// focus - so the cost is paid where nobody is looking, and again from the tray
/// click only if that never happened.
fn build_popup_menu(
    target: &tao::event_loop::EventLoopWindowTarget<UserEvent>,
    ipc_token: &str,
    proxy: tao::event_loop::EventLoopProxy<UserEvent>,
) -> Result<(tao::window::Window, wry::WebView), String> {
    let tray_window = WindowBuilder::new()
        .with_title("Uno menu")
        .with_decorations(false)
        .with_visible(false)
        .with_focused(false)
        .with_resizable(false)
        .with_always_on_top(true)
        .with_inner_size(tao::dpi::LogicalSize::new(TRAY_MENU_WIDTH, TRAY_MENU_HEIGHT))
        .build(target)
        .map_err(|error| error.to_string())?;
    let token = ipc_token.to_string();
    let expected = token.clone();
    let webview = WebViewBuilder::new()
        // The same embedded table as the window, registered on this webview
        // too: the protocol is per webview, and a menu whose address resolves
        // nowhere is a blank rectangle that never says it is on screen.
        .with_custom_protocol("uno".into(), move |_id, request| {
            let path = request.uri().path().to_string();
            match asset(&path) {
                Some((mime, body)) => wry::http::Response::builder()
                    .header("Content-Type", mime)
                    .body(body.to_vec().into())
                    .unwrap(),
                None => {
                    log_line(&format!("tray: nothing is served at {path}"));
                    wry::http::Response::builder()
                        .status(404)
                        .header("Content-Type", "text/plain")
                        .body(b"not found".to_vec().into())
                        .unwrap()
                }
            }
        })
        .with_url(format!("uno://localhost/tray-menu.html?t={}", token))
        .with_ipc_handler(move |request| {
            // The same rule as the main page: the token is the only thing that
            // separates our menu from any other document the webview might be
            // showing, so a message without it is refused rather than acted on.
            let body = request.body().clone();
            let Ok(value) = serde_json::from_str::<serde_json::Value>(&body) else {
                return;
            };
            if value.get("token").and_then(|v| v.as_str()) != Some(expected.as_str()) {
                return;
            }
            if value.get("path").and_then(|v| v.as_str()) != Some("/__shell/tray-menu") {
                return;
            }
            let inner = value.get("body");
            let kind = inner
                .and_then(|b| b.get("kind"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let message = match kind {
                "choose" => UserEvent::TrayMenu(TrayMenuMsg::Chosen(
                    inner
                        .and_then(|b| b.get("id"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                )),
                "close" => UserEvent::TrayMenu(TrayMenuMsg::Close),
                "shown" => UserEvent::TrayMenu(TrayMenuMsg::Shown),
                "ready" => UserEvent::TrayMenu(TrayMenuMsg::Ready),
                _ => return,
            };
            let _ = proxy.send_event(message);
        })
        .build(&tray_window)
        .map_err(|error| error.to_string())?;
    // The menu is a webview too, and a webview arrives with the engine's own
    // menu and keys on. Its own right-click menu over our menu would be a
    // second, foreign one. It needs no permission policy: a menu never asks
    // for a device.
    #[cfg(windows)]
    install_desktop_policy(&webview);
    Ok((tray_window, webview))
}

/// Builds the menu window if it has not been built yet. One attempt per
/// session: its answer stands, so a menu is never sometimes ours and sometimes
/// the platform's.
fn warm_popup_menu(
    popup_menu: &mut Option<(tao::window::Window, wry::WebView)>,
    popup_id: &mut Option<tao::window::WindowId>,
    popup_tried: &mut bool,
    tray: &Option<TrayIcon>,
    target: &tao::event_loop::EventLoopWindowTarget<UserEvent>,
    ipc_token: &str,
    proxy: &tao::event_loop::EventLoopProxy<UserEvent>,
) {
    if *popup_tried {
        return;
    }
    *popup_tried = true;
    match build_popup_menu(target, ipc_token, proxy.clone()) {
        Ok((window, webview)) => {
            *popup_id = Some(window.id());
            *popup_menu = Some((window, webview));
            // The tray icon's platform menu goes now, off the click path: from
            // here the right-click opens ours.
            if let Some(tray) = tray.as_ref() {
                tray.set_menu(None);
            }
            log_line("tray: our menu is built and warm");
        }
        Err(error) => log_line(&format!(
            "tray: our menu could not be built ({error}); the platform menu is used for this session"
        )),
    }
}

/// Shows the menu at the icon and returns the moment the request was made, so
/// the caller can close the interval when the page says it is on screen.
///
/// What a click on the tray icon does to the menu, decided in one place so the
/// probe exercises the same decision the click does rather than a copy of it.
///
/// An open menu goes away and a closed one comes up - Telegram's tray icon
/// toggles, and a click that only re-showed left the menu flickering and staying
/// open, which is the first thing a person notices about a tray menu.
///
/// The awkward half is Windows' ordering: taking the focus from the open menu
/// hides it through Focused(false) a moment before the click itself arrives, so
/// by the time the click is read the menu is already invisible. That click is
/// the closing gesture, not an opening one, which is what the grace window says.
fn tray_click(
    popup: &Option<(tao::window::Window, wry::WebView)>,
    hidden_at: Option<Instant>,
    icon: (f64, f64),
    action: CloseAction,
) -> TrayClick {
    let Some((tray_window, _)) = popup.as_ref() else {
        return TrayClick::NoMenu;
    };
    let visible = tray_window.is_visible();
    if visible || hidden_at.is_some_and(|at| at.elapsed() < TRAY_TOGGLE_GRACE) {
        if visible {
            tray_window.set_visible(false);
        }
        return TrayClick::Hidden;
    }
    match show_menu(popup, icon, action) {
        Some(at) => TrayClick::Shown(at),
        None => TrayClick::NoMenu,
    }
}

/// A click that takes the focus from the open menu hides it a moment before the
/// click arrives; a window this short is the only way to tell that click from a
/// fresh one.
const TRAY_TOGGLE_GRACE: Duration = Duration::from_millis(400);

/// What a click did, so the caller can log the number or the decision.
enum TrayClick {
    Shown(Instant),
    Hidden,
    NoMenu,
}

/// The click and the probe call this same function: a probe that took its own
/// path would measure a copy.
fn show_menu(
    popup: &Option<(tao::window::Window, wry::WebView)>,
    icon: (f64, f64),
    action: CloseAction,
) -> Option<Instant> {
    let (tray_window, tray_webview) = popup.as_ref()?;
    let scale = tray_window.scale_factor().max(1.0);
    let size = (TRAY_MENU_WIDTH * scale, TRAY_MENU_HEIGHT * scale);
    let (x, y) = match work_area_at(icon.0, icon.1) {
        Some(work) => menu_placement(icon, size, work),
        None => (icon.0, icon.1 - size.1),
    };
    tray_window.set_outer_position(tao::dpi::PhysicalPosition::new(x, y));
    tray_window.set_visible(true);
    tray_window.set_focus();
    let name = match action {
        CloseAction::Ask => "ask",
        CloseAction::Tray => "tray",
        CloseAction::Quit => "quit-on-close",
    };
    let _ = tray_webview.evaluate_script(&format!(
        "window.__unoTrayMenu.open({{action:'{name}'}});"
    ));
    Some(Instant::now())
}

/// Where the menu goes: above the icon, flipped below when there is no room
/// there, and pulled back inside the work area at either side.
///
/// A pure function of the icon and the work area, so the cases a runner cannot
/// show us are arithmetic that can be asserted: an icon at the bottom edge of a
/// monitor whose origin is negative is just different numbers here. What it
/// does not prove is that Windows hands us those rectangles; that needs a
/// display.
fn menu_placement(
    icon: (f64, f64),
    size: (f64, f64),
    work: (f64, f64, f64, f64),
) -> (f64, f64) {
    let (icon_x, icon_y) = icon;
    let (width, height) = size;
    let (left, top, right, bottom) = work;
    let mut y = icon_y - height;
    if y < top {
        // No room above the icon: open downward instead.
        y = icon_y;
    }
    if y + height > bottom {
        y = (bottom - height).max(top);
    }
    let mut x = icon_x;
    if x + width > right {
        x = right - width;
    }
    if x < left {
        x = left;
    }
    (x, y)
}

fn close_label(action: CloseAction) -> &'static str {
    match action {
        CloseAction::Ask => "Closing the window: ask me",
        CloseAction::Tray => "Closing the window: keep in tray",
        CloseAction::Quit => "Closing the window: quit",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // The probe's debugger is opt-in, loopback-only, and absent from a normal
    // launch. A regression here would either break the probe or, worse, open a
    // debugger on a machine nobody asked for one on.
    #[test]
    fn a_normal_launch_asks_for_no_debugger() {
        assert_eq!(probe_browser_args(false, None, false), None);
        assert_eq!(probe_browser_args(false, Some(""), false), None);
        assert_eq!(probe_browser_args(false, Some("0"), false), None);
        assert_eq!(probe_browser_args(false, Some("not-a-port"), false), None);
        assert_eq!(probe_browser_args(false, Some("70000"), false), None);
        // A port on its own is not a probe launch.
        assert_eq!(probe_browser_args(false, Some("19011"), false), None);
    }

    #[test]
    fn a_probe_flag_without_a_port_asks_for_no_debugger() {
        assert_eq!(probe_browser_args(true, None, false), None);
        assert_eq!(probe_browser_args(true, Some(""), false), None);
        assert_eq!(probe_browser_args(true, Some("0"), false), None);
        assert_eq!(probe_browser_args(true, Some("not-a-port"), false), None);
    }

    #[test]
    #[cfg(feature = "probe")]
    fn a_probe_launch_asks_for_a_loopback_debugger() {
        let args = probe_browser_args(true, Some("19011"), false)
            .expect("both switches open the debugger");
        assert_eq!(
            args,
            "--remote-debugging-port=19011 --remote-debugging-address=127.0.0.1"
        );
        assert!(!args.contains("0.0.0.0"));
        assert!(args.contains("--remote-debugging-address=127.0.0.1"));
        assert_eq!(
            probe_browser_args(true, Some(" 19011 "), false).as_deref(),
            Some("--remote-debugging-port=19011 --remote-debugging-address=127.0.0.1")
        );
    }

    // A shipped build has no debugger at all: this is the difference between a
    // test-only probe and a flag anyone running as the same user could set, so
    // it fails if the feature gate is taken off.
    #[test]
    #[cfg(not(feature = "probe"))]
    fn a_build_without_the_probe_feature_cannot_open_a_debugger() {
        assert_eq!(probe_browser_args(true, Some("19011"), false), None);
        assert_eq!(developer_probe_args(), None);
    }

    // The language seed exists so the packaged window can be photographed in
    // Arabic, and it must not exist on a launch nobody asked to be a probe: a
    // normal launch reads neither variable and seeds nothing.
    #[test]
    fn a_normal_launch_seeds_no_language() {
        assert_eq!(probe_language(false, Some("ar")), None);
        assert_eq!(probe_language(false, None), None);
        assert_eq!(probe_language_script(probe_language(false, Some("ar"))), "");
    }

    // A probe launch may only ask for a language the page knows, and the value
    // is compared rather than pasted into the script the page runs first.
    #[test]
    fn a_probe_launch_seeds_only_a_language_the_page_knows() {
        assert_eq!(probe_language(true, Some("ar")), Some("ar"));
        assert_eq!(probe_language(true, Some(" en ")), Some("en"));
        assert_eq!(probe_language(true, None), None);
        assert_eq!(probe_language(true, Some("")), None);
        assert_eq!(probe_language(true, Some("AR")), None);
        assert_eq!(probe_language(true, Some("ar'; alert(1); //")), None);
    }

    // The seed has to write the key the page reads before it draws, and it has
    // to be the plain name: the page looks up a per-profile key only once an
    // account is active, which is never the case for a window that is just
    // starting.
    #[test]
    fn the_language_seed_writes_the_key_the_page_reads() {
        let script = probe_language_script(probe_language(true, Some("ar")));
        assert_eq!(
            script,
            "try { localStorage.setItem('uno-lang', 'ar'); } catch (e) {}"
        );
        assert!(script.contains("'uno-lang'"));
    }

    // The close button is the only way most people leave. Choosing "no" to the
    // tray prompt has to end the process; hiding it instead leaves an app that
    // looks closed and is not.
    #[test]
    fn closing_quits_unless_the_answer_is_a_clear_yes() {
        assert_eq!(close_plan(CloseAction::Ask, Some(false)), ClosePlan::Exit);
        assert_eq!(close_plan(CloseAction::Ask, Some(true)), ClosePlan::Hide);
        assert_eq!(close_plan(CloseAction::Ask, None), ClosePlan::Exit);
        assert_eq!(close_plan(CloseAction::Quit, Some(true)), ClosePlan::Exit);
        assert_eq!(close_plan(CloseAction::Quit, None), ClosePlan::Exit);
        assert_eq!(close_plan(CloseAction::Tray, Some(false)), ClosePlan::Hide);
        assert_eq!(close_plan(CloseAction::Tray, None), ClosePlan::Hide);
    }

    #[test]
    fn close_reply_only_accepts_exact_document_and_typed_body() {
        let id = "1234567890abcdef1234567890abcdef";
        for prefix in ["uno://localhost", "http://uno.localhost"] {
            let uri = format!("{prefix}/index.html?t={id}").parse().unwrap();
            assert!(close_document(&uri, id));
        }
        for prefix in ["https://uno.localhost", "https://uno.localhost.evil", "http://uno.localhost:8888", "http://foreign", "http://user@uno.localhost"] {
            if let Ok(uri) = format!("{prefix}/index.html?t={id}").parse() {
                assert!(!close_document(&uri, id));
            }
        }
        assert!(!close_document(&"http://uno.localhost/about.html?t=wrong".parse().unwrap(), id));

        let reply = serde_json::json!({"method":"POST", "body":{"kind":"answer", "id":id, "choice":"quit"}});
        assert_eq!(parse_close_reply(&reply), Some(CloseReply::Answer(id.into(), CloseChoice::Quit)));
        for body in [
            serde_json::json!({"kind":"answer", "id":id, "choice":"yes"}),
            serde_json::json!({"kind":"answer", "id":id, "choice":"quit", "nonce":id}),
            serde_json::json!({"kind":"answer", "id":"expired", "choice":"quit"}),
            serde_json::json!({"kind":"presented", "id":id, "choice":"quit"}),
        ] {
            assert_eq!(parse_close_reply(&serde_json::json!({"method":"POST", "body":body})), None);
        }
        assert_eq!(parse_close_reply(&serde_json::json!({"method":"GET", "body":{"kind":"presented", "id":id}})), None);
    }

    #[test]
    fn core_reply_keeps_structured_error_fields() {
        let reply = serde_json::json!({
            "status": 503, "error": "This file was not sent.",
            "body": { "error": "This file was not sent.", "code": "upload_busy", "not_sent": true }
        });
        assert_eq!(core_reply_payload(&reply), reply["body"]);
        let fallback = serde_json::json!({"error": "Broken pipe", "body": "not an object"});
        assert_eq!(core_reply_payload(&fallback), serde_json::json!({"error": "Broken pipe"}));
        let success = serde_json::json!({"body": {"message": {"msg_id": 1}}});
        assert_eq!(core_reply_payload(&success), success["body"]);
    }

    // The guard exists to answer one question: is this URL ours? A substring is
    // not an answer, because any attacker can put our name in their hostname.
    #[test]
    fn our_own_pages_are_internal() {
        assert!(is_internal("uno://localhost/index.html?t=abc"));
        // The form the webview really loads, on Windows and elsewhere.
        assert!(is_internal("http://uno.localhost/index.html?t=abc"));
        assert!(is_internal("http://uno.localhost:80/app.js"));
        assert!(is_internal("https://uno.localhost/index.html"));
        assert!(is_internal("https://uno.localhost:443/index.html"));
        assert!(is_internal("about:blank"));
        assert!(is_internal(""));
    }

    #[test]
    fn lookalike_hosts_are_not_internal() {
        for url in [
            "https://uno.localhost.attacker.tld/x",
            "https://attacker.tld/?uno.localhost",
            "https://attacker.tld/uno.localhost/x",
            "https://uno.localhost.evil.example/",
            "https://eviluno.localhost/",
            "https://uno.localhost:8443/x",
            "http://uno.localhost:8080/x",
            "http://uno.localhost.attacker.tld/x",
            "https://user@attacker.tld/uno.localhost",
            "uno://localhost.attacker.tld/x",
            "javascript:alert(1)",
        ] {
            assert!(!is_internal(url), "{url} was treated as ours");
        }
    }

    #[test]
    fn lookalikes_are_external_web_so_the_browser_gets_them() {
        assert!(is_external_web("https://uno.localhost.attacker.tld/x"));
        assert!(is_external_web("http://uno.localhost.attacker.tld/x"));
        assert!(is_external_web("https://example.com/run"));
        assert!(!is_external_web("http://uno.localhost/index.html"));
        assert!(!is_external_web("https://uno.localhost/index.html"));
        assert!(!is_external_web("uno://localhost/index.html"));
        assert!(!is_external_web("javascript:alert(1)"));
    }
}

/// The permission rule on its own: no webview, no COM call, just the answer.
///
/// The deny side is the half worth having. The shell already refuses to load any
/// page but its own, so a foreign origin cannot reach the webview through the
/// front door, and the handler's deny branch is what covers anything that gets in
/// another way. That means the deny branch cannot be exercised end to end through
/// the shell today, so it is tested here where it can be.
#[cfg(all(test, windows))]
mod permission_tests {
    use super::permission_decision;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_CAMERA,
        COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ, COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION,
        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS,
        COREWEBVIEW2_PERMISSION_STATE_ALLOW, COREWEBVIEW2_PERMISSION_STATE_DENY,
    };

    const OURS: [&str; 3] = [
        "uno://localhost/index.html?t=abc",
        "http://uno.localhost/index.html?t=abc",
        "https://uno.localhost/index.html?t=abc",
    ];

    #[test]
    fn our_page_may_use_the_microphone() {
        for page in OURS {
            assert_eq!(
                permission_decision(page, COREWEBVIEW2_PERMISSION_KIND_MICROPHONE),
                COREWEBVIEW2_PERMISSION_STATE_ALLOW,
                "{page}"
            );
        }
    }

    #[test]
    fn our_page_may_use_nothing_else() {
        // The camera is here because there is no call surface yet, and a
        // permission for a surface that does not exist is an open door. The last
        // kind does not exist yet either, so a runtime that adds one gets denied
        // without anyone remembering to come back here.
        for kind in [
            COREWEBVIEW2_PERMISSION_KIND_CAMERA,
            COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS,
            COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION,
            COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ,
            COREWEBVIEW2_PERMISSION_KIND(4242),
        ] {
            assert_eq!(
                permission_decision(OURS[0], kind),
                COREWEBVIEW2_PERMISSION_STATE_DENY,
                "kind {}",
                kind.0
            );
        }
    }

    #[test]
    fn another_page_may_use_nothing() {
        for page in [
            "https://example.com/",
            "http://uno.localhost.attacker.tld/",
            "uno://localhost.attacker.tld/",
            "https://user@attacker.tld/uno.localhost",
            "http://uno.localhost:8080/",
            "about:blank",
            "",
        ] {
            assert_eq!(
                permission_decision(page, COREWEBVIEW2_PERMISSION_KIND_MICROPHONE),
                COREWEBVIEW2_PERMISSION_STATE_DENY,
                "{page}"
            );
            assert_eq!(
                permission_decision(page, COREWEBVIEW2_PERMISSION_KIND_CAMERA),
                COREWEBVIEW2_PERMISSION_STATE_DENY,
                "{page}"
            );
        }
    }
}

/// The probe's own arguments, which decide what the Windows run can prove.
#[cfg(all(test, feature = "probe"))]
mod probe_args_tests {
    use super::*;

    #[test]
    fn the_media_probe_fakes_the_device_and_never_the_decision() {
        let args = probe_browser_args(true, Some("9222"), true).unwrap();
        assert!(args.contains("--remote-debugging-port=9222"), "{args}");
        assert!(args.contains("--use-fake-device-for-media-stream"), "{args}");
        assert!(
            !args.contains("--use-fake-ui-for-media-stream"),
            "the fake UI answers the permission inside the runtime rather than through the handler, so a build without the handler could still pass: {args}"
        );
    }

    #[test]
    fn a_run_without_the_media_flag_gets_no_fake_device() {
        let args = probe_browser_args(true, Some("9222"), false).unwrap();
        assert!(!args.contains("use-fake-device"), "{args}");
        assert!(media_probe_requested(Some("1")));
        assert!(!media_probe_requested(Some("0")));
        assert!(!media_probe_requested(None));
    }
}

#[cfg(test)]
mod asset_serving {
    use super::*;

    /// The references the page makes to files, in any of the three spellings an
    /// HTML attribute may use: double-quoted, single-quoted, unquoted.
    ///
    /// A scan that reads only double quotes is the same defect it is meant to
    /// catch - a reference nobody sees, a file nobody serves, a build that stays
    /// green - so a reference it cannot parse is an error carrying its line
    /// rather than something to skip.
    fn page_references(page: &str) -> Result<Vec<String>, String> {
        let mut found = Vec::new();
        let bytes = page.as_bytes();
        let mut index = 0;
        // Scanning bytes, not chars: a slice at an arbitrary byte would panic on
        // the Arabic in this page. The names are ASCII, so an index that points
        // at one is always a char boundary and the value can be sliced safely.
        while index < bytes.len() {
            let (name, width) = if bytes.len() - index >= 5
                && bytes[index..index + 5].eq_ignore_ascii_case(b"href=")
            {
                ("href", 5)
            } else if bytes.len() - index >= 4 && bytes[index..index + 4].eq_ignore_ascii_case(b"src=")
            {
                ("src", 4)
            } else {
                index += 1;
                continue;
            };
            let at_boundary =
                index == 0 || matches!(bytes[index - 1], b' ' | b'\t' | b'\n' | b'\r' | b'<');
            if !at_boundary {
                index += width;
                continue;
            }
            let after = &page[index + width..];
            let (value, consumed) = match read_attribute_value(after) {
                Ok(pair) => pair,
                Err(reason) => {
                    let line = page[..index].matches('\n').count() + 1;
                    return Err(format!("{name}= at line {line}: {reason}"));
                }
            };
            found.push(value.to_string());
            index += width + consumed;
        }
        Ok(found)
    }

    /// One attribute value, and how many bytes of `after` it used.
    fn read_attribute_value(after: &str) -> Result<(&str, usize), &'static str> {
        let trimmed = after.trim_start();
        let skipped = after.len() - trimmed.len();
        let mut chars = trimmed.char_indices();
        match chars.next() {
            Some((_, quote @ ('"' | '\''))) => {
                let body = &trimmed[1..];
                match body.find(quote) {
                    Some(end) => Ok((&body[..end], skipped + 1 + end + 1)),
                    None => Err("an attribute value opens a quote that never closes"),
                }
            }
            Some(_) => {
                let end = trimmed
                    .find(|c: char| c.is_whitespace() || c == '>')
                    .unwrap_or(trimmed.len());
                if end == 0 {
                    return Err("an attribute value is empty");
                }
                Ok((&trimmed[..end], skipped + end))
            }
            None => Err("an attribute has no value"),
        }
    }

    /// Every file the page asks for by name has to be one the shell can serve.
    ///
    /// The page is embedded in the binary, so a reference to a file that
    /// `asset()` does not answer is not a broken link a browser shows: the
    /// request comes back empty and the feature is simply absent in the shipped
    /// app, while every harness that serves `web/static` from disk sees it work.
    /// That is exactly how the shared-media viewer and the desktop chat-list
    /// width shipped missing for as long as they did.
    #[test]
    fn the_page_asks_for_nothing_the_shell_cannot_serve() {
        let page = std::str::from_utf8(INDEX_HTML).expect("index.html is utf-8");
        let references = page_references(page).unwrap_or_else(|reason| panic!("{reason}"));
        let mut missing: Vec<String> = Vec::new();
        for url in references {
            // Data URLs, absolute URLs and fragments are not files in the
            // binary, so they are not this test's business.
            if url.is_empty()
                || url.starts_with("data:")
                || url.starts_with("http:")
                || url.starts_with("https:")
                || url.starts_with('#')
            {
                continue;
            }
            let path = if url.starts_with('/') {
                url.clone()
            } else {
                format!("/{url}")
            };
            let path = path.split(['?', '#']).next().unwrap_or("").to_string();
            if asset(&path).is_none() {
                missing.push(url);
            }
        }
        assert!(
            missing.is_empty(),
            "index.html asks for files the shell cannot serve, so they are absent from every shipped build: {missing:?}"
        );
    }

    /// The scanner itself, on the spellings that are easy to miss.
    #[test]
    fn the_scanner_reads_every_attribute_spelling() {
        let page = "<link href='/a.css'><script src=\"/b.js\"></script><img src=c.png><img data-x=\"src=/no.png\">";
        assert_eq!(page_references(page), Ok(vec!["/a.css".into(), "/b.js".into(), "c.png".into()]));
        // A reference that cannot be parsed is an error, not a skip.
        assert!(page_references("<link href=>").is_err());
        assert!(page_references("<link href=\"unclosed>").is_err());
    }
}

#[cfg(test)]
mod placement_tests {
    use super::menu_placement;

    const SIZE: (f64, f64) = (264.0, 300.0);

    #[test]
    fn opens_above_the_icon_in_the_middle_of_a_screen() {
        let work = (0.0, 0.0, 1920.0, 1040.0);
        assert_eq!(menu_placement((1700.0, 1010.0), SIZE, work), (1656.0, 710.0));
    }

    #[test]
    fn flips_below_when_there_is_no_room_above() {
        // An icon near the top of the screen: opening above would put the menu
        // off the top, so it opens downward instead.
        let work = (0.0, 0.0, 1920.0, 1040.0);
        assert_eq!(menu_placement((100.0, 120.0), SIZE, work), (100.0, 120.0));
    }

    #[test]
    fn an_icon_at_the_bottom_edge_opens_above_it() {
        // The ordinary case: the tray icon is the last thing in the taskbar, so
        // the menu's bottom sits on the icon and its top is a menu above.
        let work = (0.0, 0.0, 1920.0, 1040.0);
        assert_eq!(menu_placement((100.0, 1040.0), SIZE, work), (100.0, 740.0));
    }

    #[test]
    fn clamps_when_the_work_area_is_shorter_than_the_menu() {
        // Neither above nor below fits. The menu still starts inside the work
        // area rather than off the top of it.
        let work = (0.0, 0.0, 1920.0, 200.0);
        assert_eq!(menu_placement((100.0, 100.0), SIZE, work), (100.0, 0.0));
    }

    #[test]
    fn pulls_back_from_the_right_edge() {
        let work = (0.0, 0.0, 1920.0, 1040.0);
        assert_eq!(menu_placement((1900.0, 1010.0), SIZE, work), (1656.0, 710.0));
    }

    #[test]
    fn keeps_the_menu_inside_a_monitor_whose_origin_is_negative() {
        // A second monitor to the left of the primary: the icon is at the
        // bottom right of it, which is x = 0 and the work area ends there.
        let work = (-1920.0, 0.0, 0.0, 1040.0);
        assert_eq!(menu_placement((-40.0, 1010.0), SIZE, work), (-264.0, 710.0));
    }

    #[test]
    fn an_icon_past_the_right_edge_is_pulled_in() {
        // Guards against a rect that is reported a few pixels outside the work
        // area: the menu still lands inside it.
        let work = (0.0, 0.0, 1920.0, 1040.0);
        assert_eq!(menu_placement((1950.0, 1010.0), SIZE, work), (1656.0, 710.0));
    }
}
