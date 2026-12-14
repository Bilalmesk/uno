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
use wry::WebViewBuilder;

/// Assets compiled into the shell, so the interface has no server behind it.
const INDEX_HTML: &[u8] = include_bytes!("../../web/static/index.html");
const APP_CSS: &[u8] = include_bytes!("../../web/static/app.css");
const APP_JS: &[u8] = include_bytes!("../../web/static/app.js");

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

    let window = WindowBuilder::new()
        .with_title("Uno")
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

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::UserEvent(UserEvent::Eval(script)) => {
                let _ = webview.evaluate_script(&script);
            }
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                let _ = child.kill();
                let _ = child.wait();
                *control_flow = ControlFlow::Exit;
            }
            _ => {}
        }
    });
}
