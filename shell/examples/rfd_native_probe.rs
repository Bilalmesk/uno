// Disposable native dependency probe: no shell IPC, sessions, or network.
use tao::event::Event;
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::window::WindowBuilder;
use std::path::{Path, PathBuf};
use serde_json::{json, Value};

fn main() {
    let mut args = std::env::args_os().skip(1);
    let root = PathBuf::from(args.next().expect("fixture directory"));
    let report = PathBuf::from(args.next().expect("report path"));
    let loop_ = EventLoopBuilder::<()>::with_user_event().build();
    let window = WindowBuilder::new().with_title("Uno RFD quarantine parent")
        .with_inner_size(tao::dpi::LogicalSize::new(500.0, 300.0)).build(&loop_).unwrap();
    let mut done = false;
    loop_.run(move |event, _, control| {
        *control = ControlFlow::Wait;
        if done || !matches!(event, Event::MainEventsCleared) { return; }
        done = true;
        let mut rows: Vec<Value> = Vec::new();
        let path_result = |p: Option<PathBuf>| p.map(|p| p.to_string_lossy().into_owned());
        let mut record = |case: &str, result: Value| {
            rows.push(json!({"case": case, "result": result}));
            std::fs::write(&report, serde_json::to_vec_pretty(&rows).unwrap()).unwrap();
        };
        for suffix in ["choose","cancel"] {
            let title = format!("Uno RFD proof folder {suffix}");
            std::fs::write(report.with_extension("stage"), &title).unwrap();
            let got = rfd::FileDialog::new().set_parent(&window).set_title(&title)
                .set_directory(root.join("folder choice")).pick_folder();
            record(&title, json!(path_result(got)));
        }
        for suffix in ["choose","cancel"] {
            let title = format!("Uno RFD proof save {suffix}");
            std::fs::write(report.with_extension("stage"), &title).unwrap();
            let got = rfd::FileDialog::new().set_parent(&window).set_title(&title)
                .set_directory(&root).set_file_name("Uno video 42.mp4").add_filter("Video", &["mp4"]).save_file();
            record(&title, json!(path_result(got)));
        }
        for suffix in ["choose","cancel"] {
            let title = format!("Uno RFD proof open {suffix}");
            std::fs::write(report.with_extension("stage"), &title).unwrap();
            let got = rfd::FileDialog::new().set_parent(&window).set_title(&title)
                .set_directory(&root).set_file_name("picked.txt").add_filter("Text", &["txt"]).pick_file();
            record(&title, json!(path_result(got)));
        }
        for answer in ["yes","no"] {
            let title = format!("Uno RFD proof message {answer}");
            std::fs::write(report.with_extension("stage"), &title).unwrap();
            let got = rfd::MessageDialog::new().set_parent(&window).set_title(&title)
                .set_description("Synthetic yes/no dependency check. No product state is affected.")
                .set_buttons(rfd::MessageButtons::YesNo).show();
            record(&title, json!(if got == rfd::MessageDialogResult::Yes {"Yes"} else if got == rfd::MessageDialogResult::No {"No"} else {"Other"}));
        }
        *control = ControlFlow::Exit;
    });
}
