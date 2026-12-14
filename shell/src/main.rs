//! Uno's native shell.
//!
//! It owns the window and the lifecycle of the Go core: it starts the core,
//! waits for the port it prints, and points a webview at it. Everything about
//! Telegram lives in the core; everything about the operating system lives
//! here.

use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoop};
use tao::window::WindowBuilder;
use wry::WebViewBuilder;

/// The core binary sits next to the shell, so a portable folder works.
fn core_path() -> PathBuf {
    let mut dir = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("."));
    dir.pop();
    let name = if cfg!(windows) { "uno.exe" } else { "uno" };
    dir.join(name)
}

/// Starts the core and waits for the URL it prints on stdout.
fn start_core() -> (Child, String) {
    let path = core_path();
    let mut child = Command::new(&path)
        .args(["-no-open", "-addr", "127.0.0.1:0"])
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .unwrap_or_else(|err| {
            panic!(
                "could not start the Uno core at {}: {err}\n\
                 The shell expects the core binary beside it.",
                path.display()
            )
        });

    let stdout = child.stdout.take().expect("core stdout");
    let mut reader = BufReader::new(stdout);
    let mut url = String::new();
    let mut line = String::new();
    for _ in 0..40 {
        line.clear();
        if reader.read_line(&mut line).unwrap_or(0) == 0 {
            break;
        }
        if let Some(idx) = line.find("http://") {
            url = line[idx..].trim().to_string();
            break;
        }
    }
    if url.is_empty() {
        let _ = child.kill();
        panic!("the Uno core did not report a listening address");
    }

    // Keep draining stdout so the core never blocks on a full pipe.
    thread::spawn(move || {
        let mut sink = String::new();
        while reader.read_line(&mut sink).unwrap_or(0) > 0 {
            sink.clear();
        }
    });

    (child, url)
}

fn main() {
    let (child, url) = start_core();
    let child = Arc::new(Mutex::new(child));

    let event_loop = EventLoop::new();
    let window = WindowBuilder::new()
        .with_title("Uno")
        .with_inner_size(tao::dpi::LogicalSize::new(1280.0, 820.0))
        .with_min_inner_size(tao::dpi::LogicalSize::new(960.0, 600.0))
        .build(&event_loop)
        .expect("window");

    let _webview = WebViewBuilder::new()
        .with_url(&url)
        .with_devtools(cfg!(debug_assertions))
        .build(&window)
        .expect("webview");

    let handle = child.clone();
    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if let Ok(mut proc) = handle.lock() {
                    let _ = proc.kill();
                    let _ = proc.wait();
                }
                *control_flow = ControlFlow::Exit;
            }
            Event::LoopDestroyed => {
                if let Ok(mut proc) = handle.lock() {
                    let _ = proc.kill();
                }
            }
            _ => {}
        }
    });

    // Give the core a moment to exit before the process ends.
    thread::sleep(Duration::from_millis(50));
}
