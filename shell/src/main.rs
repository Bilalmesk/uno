// A GUI program, not a console one: without this Windows opens a black console
// window behind the app, and the core would inherit it.
#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

//! Uno's native shell.
//!
//! The user runs this. It owns the window, the icon and the tray, serves the
//! interface from inside its own binary, and talks to the Go core over a pipe:
//! one JSON request per line in, one JSON response per line out, events pushed
//! on the same stream. No TCP port, no browser, no URL.

use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;

use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::window::WindowBuilder;
use tray_icon::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{TrayIcon, TrayIconBuilder};
use wry::WebViewBuilder;

/// Assets compiled into the shell, so the interface has no server behind it.
const INDEX_HTML: &[u8] = include_bytes!("../../web/static/index.html");
const APP_CSS: &[u8] = include_bytes!("../../web/static/app.css");
const APP_JS: &[u8] = include_bytes!("../../web/static/app.js");
const TRAY_ICON: &[u8] = include_bytes!("../../packaging/uno-32.rgba");

#[derive(Debug)]
enum UserEvent {
    /// A script for the webview to run: a reply or a pushed event.
    Eval(String),
}

fn asset(path: &str) -> (&'static str, &'static [u8]) {
    match path {
        "/app.css" => ("text/css", APP_CSS),
        "/app.js" => ("text/javascript", APP_JS),
        _ => ("text/html", INDEX_HTML),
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

fn core_path() -> PathBuf {
    let mut dir = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("."));
    dir.pop();
    let name = if cfg!(windows) { "uno.exe" } else { "uno" };
    dir.join(name)
}

fn json_escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', "\\n").replace('\r', "")
}

fn main() {
    let path = core_path();
    let mut command = Command::new(&path);
    command
        .arg("-ipc")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    // The core is a background worker: no console window of its own, and no
    // taskbar button. The shell is the only window the user ever sees.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        command.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
    }
    let mut child: Child = command
        .spawn()
        .unwrap_or_else(|err| panic!("could not start the Uno core at {}: {err}", path.display()));

    let stdin: Arc<Mutex<ChildStdin>> = Arc::new(Mutex::new(child.stdin.take().expect("core stdin")));
    let stdout = child.stdout.take().expect("core stdout");

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    // Core -> shell -> webview.
    thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            let Ok(line) = line else { break };
            if line.trim().is_empty() {
                continue;
            }
            let script = match serde_json::from_str::<serde_json::Value>(&line) {
                Ok(value) => {
                    if let Some(id) = value.get("id").and_then(|v| v.as_i64()) {
                        let status = value.get("status").and_then(|v| v.as_i64()).unwrap_or(500);
                        let body = value.get("body").cloned().unwrap_or(serde_json::Value::Null);
                        let error = value.get("error").and_then(|v| v.as_str()).unwrap_or("");
                        let payload = if error.is_empty() {
                            body.to_string()
                        } else {
                            format!("{{\"error\":\"{}\"}}", json_escape(error))
                        };
                        format!("window.__unoReply({id}, {status}, {payload});")
                    } else if let Some(name) = value.get("event").and_then(|v| v.as_str()) {
                        let data = value.get("data").cloned().unwrap_or(serde_json::Value::Null);
                        format!(
                            "window.__unoEvent(\"{}\", {});",
                            json_escape(name),
                            data.to_string()
                        )
                    } else {
                        continue;
                    }
                }
                Err(_) => continue,
            };
            if proxy.send_event(UserEvent::Eval(script)).is_err() {
                break;
            }
        }
    });

    // The same artwork the installer and the Start Menu entry use.
    let window_icon = tao::window::Icon::from_rgba(TRAY_ICON.to_vec(), 32, 32).ok();

    let window = WindowBuilder::new()
        .with_title("Uno")
        .with_window_icon(window_icon)
        .with_inner_size(tao::dpi::LogicalSize::new(1280.0, 820.0))
        .with_min_inner_size(tao::dpi::LogicalSize::new(960.0, 600.0))
        .build(&event_loop)
        .expect("window");

    let ipc_stdin = stdin.clone();
    let webview = WebViewBuilder::new()
        .with_custom_protocol("uno".into(), move |_id, request| {
            let path = request.uri().path().to_string();
            let (mime, body) = asset(&path);
            wry::http::Response::builder()
                .header("Content-Type", mime)
                .header("Access-Control-Allow-Origin", "*")
                .body(body.to_vec().into())
                .unwrap()
        })
        .with_url("uno://localhost/index.html")
        .with_ipc_handler(move |request| {
            let body = request.body().clone();
            if let Ok(mut core) = ipc_stdin.lock() {
                let _ = core.write_all(body.as_bytes());
                let _ = core.write_all(b"\n");
                let _ = core.flush();
            }
        })
        .build(&window)
        .expect("webview");

    // The tray is how Uno keeps running after the window goes away, and where
    // the close behaviour can be changed later.
    let mut action = load_close_action();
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
    let mut tray: Option<TrayIcon> = None;
    if let Ok(icon) = tray_icon::Icon::from_rgba(TRAY_ICON.to_vec(), 32, 32) {
        tray = TrayIconBuilder::new()
            .with_menu(Box::new(menu))
            .with_tooltip("Uno")
            .with_icon(icon)
            .build()
            .ok();
    }

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::NewEvents(_) => {
                while let Ok(menu_event) = MenuEvent::receiver().try_recv() {
                    if menu_event.id == *open_item.id() {
                        window.set_visible(true);
                        window.set_focus();
                        continue;
                    } else if menu_event.id == *ask_item.id() {
                        action = CloseAction::Ask;
                    } else if menu_event.id == *tray_choice.id() {
                        action = CloseAction::Tray;
                    } else if menu_event.id == *quit_choice.id() {
                        action = CloseAction::Quit;
                    } else if menu_event.id == *quit_now.id() {
                        let _ = child.kill();
                        let _ = child.wait();
                        tray = None;
                        *control_flow = ControlFlow::Exit;
                        return;
                    } else {
                        continue;
                    }
                    save_close_action(action);
                    header.set_text(close_label(action));
                }
            }
            Event::UserEvent(UserEvent::Eval(script)) => {
                let _ = webview.evaluate_script(&script);
            }
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                let keep_running = match action {
                    CloseAction::Quit => false,
                    CloseAction::Tray => true,
                    CloseAction::Ask => {
                        let answer = rfd::MessageDialog::new()
                            .set_title("Close Uno")
                            .set_description(
                                "Keep Uno running in the tray so messages still arrive? You can change this later from the tray menu.",
                            )
                            .set_buttons(rfd::MessageButtons::YesNo)
                            .show();
                        if matches!(answer, rfd::MessageDialogResult::Yes) {
                            action = CloseAction::Tray;
                            save_close_action(action);
                            header.set_text(close_label(action));
                            true
                        } else {
                            false
                        }
                    }
                };
                if keep_running {
                    window.set_visible(false);
                } else {
                    let _ = child.kill();
                    let _ = child.wait();
                    tray = None;
                    *control_flow = ControlFlow::Exit;
                }
            }
            _ => {}
        }
    });
}

fn close_label(action: CloseAction) -> &'static str {
    match action {
        CloseAction::Ask => "Closing the window: ask me",
        CloseAction::Tray => "Closing the window: keep in tray",
        CloseAction::Quit => "Closing the window: quit",
    }
}
