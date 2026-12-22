// The build's own stamp is worked out here, at build time, and compiled into the
// program. The arithmetic lives in `src/build_stamp.rs` so `cargo test` covers
// it: a `#[cfg(test)]` block in a build script never runs, because Cargo
// compiles this file as a build script and not as a test target.
include!("src/build_stamp.rs");

// The program's own file has to carry the icon, at every size Windows asks
// for. Without this the exe has no icon resource at all, and the only icon on
// screen is the 256px one handed to the window at runtime, which Windows
// shrinks to a 24px taskbar button: that is the blur.
fn main() {
    let (commit, date) = build_stamp();
    // Compiled in rather than read at run time: a commit read from a file or a
    // command is the commit of the checkout, not of the program someone is
    // running, and the question this answers - "which build do you have?" - is
    // asked about a program that has been copied out of the installer.
    println!("cargo:rustc-env=UNO_BUILD_COMMIT={commit}");
    println!("cargo:rustc-env=UNO_BUILD_DATE={date}");
    // The values come from the environment when CI supplies them, so a rebuild
    // in the same checkout with a different stamp is not silently reused.
    println!("cargo:rerun-if-env-changed=UNO_BUILD_COMMIT");
    println!("cargo:rerun-if-env-changed=UNO_BUILD_DATE");

    #[cfg(windows)]
    {
        let mut res = winresource::WindowsResource::new();
        res.set_icon("../packaging/uno.ico");
        res.set("ProductName", "Uno");
        res.set("FileDescription", "Uno");
        // The same two values in the file's own version resource, so Explorer's
        // properties sheet says what the About box says.
        res.set("Comments", &format!("{commit}, built {date}"));
        // Loud on purpose: an exe without its icon is a regression nobody
        // sees until it is on someone's taskbar.
        res.compile().expect("the icon has to be embedded");
    }
}

// A build that can determine neither the commit nor the date says "unknown"
// rather than guessing: a wrong stamp is worse than an absent one, because it
// sends someone to the wrong commit.
fn build_stamp() -> (String, String) {
    let commit = std::env::var("UNO_BUILD_COMMIT")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .or_else(|| {
            let output = std::process::Command::new("git")
                .args(["rev-parse", "--short=12", "HEAD"])
                .output()
                .ok()?;
            if !output.status.success() {
                return None;
            }
            let sha = String::from_utf8(output.stdout).ok()?.trim().to_string();
            if sha.is_empty() {
                None
            } else {
                Some(sha)
            }
        })
        .unwrap_or_else(|| "unknown".to_string());
    let date = std::env::var("UNO_BUILD_DATE")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(utc_today);
    (commit, date)
}
