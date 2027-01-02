//! Opening a `tg://` link in Uno.
//!
//! Two halves, and both are needed for a link clicked anywhere on Windows to
//! end up in this app rather than in a browser or in nothing at all:
//!
//! 1. the installer registers `tg` as a URL protocol under the user's classes
//!    (`packaging/uno.wxs`), so Windows starts `uno-shell.exe "<the link>"`;
//! 2. this module takes that argument, checks it is one of ours, and hands it
//!    to the page.
//!
//! The second half has two cases. The first Uno of the session owns the page and
//! can evaluate a script into it; a later Uno has no page of its own, so it
//! leaves the link in a handoff file and rings a named event the first one is
//! waiting on. That mirrors `--quit`, which the installer already uses for the
//! same reason: a second process has to talk to the first one and then go away.
//!
//! What this module will not do is decide what a link means. `t.me` and
//! `tg://resolve` and `tg://join` are the page's business; the shell's only job
//! is to hand over a string that Windows gave it, after checking it is a
//! Telegram link and not, say, a file path or something with a newline in it.

/// The only scheme the installer registers.
///
/// `uno://` is deliberately not registered: it is the origin this app already
/// serves its own pages from (`uno://localhost/index.html`), and claiming it in
/// the registry would hand every internal page load to Windows.
pub const SCHEME: &str = "tg";

/// A link longer than this is not a Telegram link, it is a mistake or an attack.
/// Telegram's own deepest links (a message inside a topic of a private channel)
/// are well under 200 characters.
pub const MAX_LINK_BYTES: usize = 2048;

/// The link in an argument list, if there is one.
///
/// Windows passes a registered URL as the first argument, quoted when it
/// contains spaces. Anything that is not a `tg:` link is ignored rather than
/// forwarded: this binary is also started by the installer, by `--quit`, by
/// `--version` and by the toast activator, and none of those should be able to
/// push a string into the page by looking like an argument.
pub fn argument<I: IntoIterator<Item = String>>(args: I) -> Option<String> {
    for raw in args {
        if let Some(link) = normalise(&raw) {
            return Some(link);
        }
    }
    None
}

/// One argument as a Telegram link, or nothing.
///
/// The checks are deliberately narrow. A scheme match is case-insensitive
/// because Windows upper-cases what it echoes back. Control characters are
/// refused outright: the link is going into a JavaScript string, and while the
/// serialiser escapes them, a link carrying a newline was never a link.
pub fn normalise(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let unquoted = trimmed
        .strip_prefix('"')
        .and_then(|rest| rest.strip_suffix('"'))
        .unwrap_or(trimmed)
        .trim();
    if unquoted.len() > MAX_LINK_BYTES || unquoted.len() <= SCHEME.len() + 1 {
        return None;
    }
    let (scheme, rest) = unquoted.split_once(':')?;
    if !scheme.eq_ignore_ascii_case(SCHEME) {
        return None;
    }
    if !rest.starts_with("//") {
        return None;
    }
    if unquoted.chars().any(|c| c.is_control()) {
        return None;
    }
    Some(unquoted.to_string())
}

/// The event name the page listens for.
pub const EVENT: &str = "link";

/// The script that hands one link to the page.
///
/// The link goes in as a JSON string, which is also a JavaScript string, so no
/// character a link can contain ends the literal. The wait is the cold-start
/// case: Windows starts this executable and passes the link before `app.js` has
/// run, and an event evaluated into a page that has no handler yet is a click
/// that silently does nothing. Ten minutes of 100ms ticks is longer than any
/// page load this app has and still ends.
pub fn script(link: &str) -> String {
    let literal = serde_json::to_string(link).unwrap_or_else(|_| "\"\"".to_string());
    let event = serde_json::to_string(EVENT).unwrap_or_else(|_| "\"link\"".to_string());
    format!(
        "(function(){{var n=0;var t=setInterval(function(){{if(typeof window.__unoEvent==='function'){{clearInterval(t);window.__unoEvent({event},{{url:{literal}}},'');}}else if(++n>6000){{clearInterval(t);}}}},100);}})();"
    )
}

/// Where a second Uno leaves the link for the first one.
///
/// A file rather than a message because the link has to survive the sender
/// exiting immediately, and because a file is inspectable when something goes
/// wrong. The name is fixed: one link at a time is enough, and a queue would
/// need an owner, a lock and a cleanup path for no benefit.
pub fn handoff_path() -> std::path::PathBuf {
    super::state_dir().join("open-link.txt")
}

/// Leaves a link for the running Uno. Returns false when it could not be
/// written, which the caller reports rather than pretending the link landed.
pub fn write_handoff(link: &str) -> bool {
    std::fs::write(handoff_path(), link).is_ok()
}

/// Takes the link a second Uno left behind, if there is one.
pub fn take_handoff() -> Option<String> {
    let path = handoff_path();
    let text = std::fs::read_to_string(&path).ok()?;
    let _ = std::fs::remove_file(&path);
    normalise(&text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn takes_a_telegram_link() {
        assert_eq!(
            argument(args(&["uno-shell.exe", "tg://resolve?domain=telegram"])),
            Some("tg://resolve?domain=telegram".to_string())
        );
    }

    #[test]
    fn takes_a_quoted_link() {
        assert_eq!(
            argument(args(&["\"tg://resolve?domain=telegram\"", "--quit"])),
            Some("tg://resolve?domain=telegram".to_string())
        );
    }

    #[test]
    fn scheme_is_case_insensitive() {
        assert_eq!(
            argument(args(&["TG://resolve?domain=telegram"])),
            Some("TG://resolve?domain=telegram".to_string())
        );
    }

    #[test]
    fn ignores_other_schemes_and_switches() {
        assert_eq!(argument(args(&["--quit"])), None);
        assert_eq!(argument(args(&["https://telegram.org"])), None);
        assert_eq!(argument(args(&["uno://localhost/index.html"])), None);
        assert_eq!(argument(args(&["tg:resolve"])), None);
        assert_eq!(argument(args(&["C:\\Users\\bilal\\tg://x"])), None);
    }

    #[test]
    fn refuses_control_characters_and_oversized_links() {
        assert_eq!(normalise("tg://resolve?domain=a\nb"), None);
        assert_eq!(normalise(&format!("tg://resolve?domain={}", "a".repeat(MAX_LINK_BYTES))), None);
    }

    #[test]
    fn the_script_carries_the_link_as_one_literal() {
        let script = script("tg://resolve?domain=a\"b");
        assert!(script.contains(r#""tg://resolve?domain=a\"b""#));
        assert!(script.contains("window.__unoEvent("));
        assert!(script.contains(r#""link""#));
    }

    #[test]
    fn the_handoff_round_trips_through_the_file() {
        let link = "tg://join?invite=abc";
        assert!(write_handoff(link));
        assert_eq!(take_handoff(), Some(link.to_string()));
        // taken once: the file is gone
        assert_eq!(take_handoff(), None);
    }
}
