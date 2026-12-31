//! What happens when the shell itself falls over.
//!
//! A panic in this process used to leave nothing behind: the window vanished,
//! the core kept running as an orphan, and the only account of what happened was
//! whatever the person who saw it could remember. The core's exit is already
//! handled and drawn as a card; this is the other half, the shell's own death.
//!
//! What it does, in order, because the order is the whole point:
//!
//! 1. writes a report to the state folder before anything else is attempted;
//! 2. appends one line to the same `uno.log` the interface reads back, so the
//!    failure card and the report agree about what happened;
//! 3. asks, once, whether to open the folder the report is in.
//!
//! What it does not do is send anything anywhere. There is no endpoint, and
//! inventing one would mean a crash report leaving the machine without the
//! person who owns it saying so. The report is a file they can attach to a
//! message themselves, which is the same thing a prompt to send one amounts to
//! when nobody has built the receiving end.

use std::path::PathBuf;

/// How many reports are kept. A crash loop would otherwise fill the folder.
pub const KEEP: usize = 5;

/// The report, as text, from the facts the hook has.
///
/// Kept as a plain function so it can be tested without crashing anything: the
/// shape of this text is the only part of crash reporting that can be checked
/// on a machine that has not crashed.
pub fn body(version: &str, stamp: &str, message: &str, location: &str, log: &[String]) -> String {
    let mut text = String::new();
    text.push_str("Uno shell crash report\n");
    text.push_str(&format!("version: {version}\n"));
    text.push_str(&format!("build:   {stamp}\n"));
    text.push_str(&format!("message: {message}\n"));
    text.push_str(&format!("where:   {location}\n"));
    text.push_str("\nlast log lines\n--------------\n");
    if log.is_empty() {
        text.push_str("(the log was empty)\n");
    } else {
        for line in log {
            text.push_str(line);
            text.push('\n');
        }
    }
    text
}

/// The file a report for this run goes to. The process id keeps two Uno windows
/// from writing over each other's report; the extension keeps it openable by
/// double-click on Windows.
pub fn path_for(pid: u32) -> PathBuf {
    super::state_dir().join(format!("crash-{pid}.txt"))
}

/// Writes the report and keeps the folder to `KEEP` files, oldest removed first.
/// Returns the path when the file was written, because a report nobody can find
/// is not a report.
pub fn write_report(pid: u32, text: &str) -> Option<PathBuf> {
    let path = path_for(pid);
    std::fs::write(&path, text).ok()?;
    prune();
    Some(path)
}

/// Removes the oldest reports beyond `KEEP`.
fn prune() {
    let dir = super::state_dir();
    let Ok(entries) = std::fs::read_dir(&dir) else { return };
    let mut reports: Vec<(std::time::SystemTime, PathBuf)> = entries
        .filter_map(|e| e.ok())
        .filter(|e| {
            let name = e.file_name();
            let name = name.to_string_lossy();
            name.starts_with("crash-") && name.ends_with(".txt")
        })
        .filter_map(|e| {
            let modified = e.metadata().ok()?.modified().ok()?;
            Some((modified, e.path()))
        })
        .collect();
    if reports.len() <= KEEP {
        return;
    }
    reports.sort_by_key(|(modified, _)| *modified);
    for (_, path) in reports.iter().take(reports.len() - KEEP) {
        let _ = std::fs::remove_file(path);
    }
}

/// Installs the hook. Called once, first thing in `main`, so a panic anywhere
/// after it leaves a report behind.
pub fn install() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let message = if let Some(text) = info.payload().downcast_ref::<&str>() {
            (*text).to_string()
        } else if let Some(text) = info.payload().downcast_ref::<String>() {
            text.clone()
        } else {
            "a panic with no message".to_string()
        };
        let location = info
            .location()
            .map(|l| format!("{}:{}", l.file(), l.line()))
            .unwrap_or_else(|| "unknown".to_string());
        let text = body(
            env!("CARGO_PKG_VERSION"),
            &format!("{}@{}", super::BUILD_COMMIT, super::BUILD_DATE),
            &message,
            &location,
            &super::log_tail(40),
        );
        // The log line comes after the file, so a failure to write the file is
        // itself visible in the log rather than replacing the report.
        match write_report(std::process::id(), &text) {
            Some(path) => {
                super::log_line(&format!("crash: shell panicked, report at {}", path.display()));
                offer_to_open(&path);
            }
            None => super::log_line("crash: shell panicked and the report could not be written"),
        }
        previous(info);
    }));
}

/// Asks once whether to show the report, and does nothing with the answer but
/// open a folder. A dialog that could not appear must never be the reason the
/// process stays alive, so every step here is best-effort.
#[cfg(windows)]
#[link(name = "user32")]
extern "system" {
    fn MessageBoxW(hwnd: isize, text: *const u16, caption: *const u16, kind: u32) -> i32;
}

#[cfg(windows)]
fn offer_to_open(path: &std::path::Path) {
    use std::os::windows::ffi::OsStrExt;
    let wide = |text: &str| -> Vec<u16> {
        std::ffi::OsStr::new(text).encode_wide().chain(std::iter::once(0)).collect()
    };
    const MB_YESNO: u32 = 0x0000_0004;
    const MB_ICONERROR: u32 = 0x0000_0010;
    const IDYES: i32 = 6;
    let text = format!(
        "Uno hit a problem and has to close.\n\nA report was written to:\n{}\n\nOpen the folder that holds it?",
        path.display()
    );
    let answer = unsafe {
        MessageBoxW(
            0,
            wide(&text).as_ptr(),
            wide("Uno").as_ptr(),
            MB_YESNO | MB_ICONERROR,
        )
    };
    if answer == IDYES {
        // `/select,` highlights the file rather than opening it, which is what
        // someone attaching it to a message actually wants.
        let _ = std::process::Command::new("explorer.exe")
            .arg(format!("/select,{}", path.display()))
            .spawn();
    }
}

#[cfg(not(windows))]
fn offer_to_open(path: &std::path::Path) {
    eprintln!("uno: crash report at {}", path.display());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_report_carries_everything_needed_to_read_it() {
        let text = body(
            "0.1.82",
            "abc123@2026-12-31",
            "called `Option::unwrap()` on a `None` value",
            "shell/src/main.rs:1445",
            &["shell: started pid=42".to_string()],
        );
        assert!(text.contains("version: 0.1.82"));
        assert!(text.contains("build:   abc123@2026-12-31"));
        assert!(text.contains("called `Option::unwrap()`"));
        assert!(text.contains("shell/src/main.rs:1445"));
        assert!(text.contains("shell: started pid=42"));
    }

    #[test]
    fn an_empty_log_says_so_instead_of_looking_broken() {
        let text = body("0.1.82", "abc@date", "boom", "shell/src/main.rs:1", &[]);
        assert!(text.contains("(the log was empty)"));
    }

    #[test]
    fn a_report_is_written_where_it_can_be_found() {
        let path = write_report(4242, "a report").expect("write");
        assert!(path.ends_with("crash-4242.txt"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "a report");
        let _ = std::fs::remove_file(&path);
    }
}
