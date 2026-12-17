//! Desktop notifications on Windows.
//!
//! The page decides what is news and hands this module a title, a body and the
//! three facts an activation needs to route: the peer, the message and the
//! account that received it. Nothing here decides anything. It shows what it is
//! given, keeps one toast per chat, and reports an activation back to the page,
//! which applies the same owning-account rule the bell's click path uses.
//!
//! The application id has to match the one the installer puts on the shortcuts
//! (`System.AppUserModel.ID` in packaging/uno.wxs). A copy run from a folder has
//! no shortcut and so no registration, which is why a portable run gets no
//! toast rather than a broken one.

/// Matches `System.AppUserModel.ID` in packaging/uno.wxs, on both shortcuts.
pub const APP_ID: &str = "Bilal.Uno.Client";

/// One toast per chat replaces the last one. A burst of thirty messages would
/// otherwise put thirty toasts on screen, which is the mistake the panel's cap
/// exists to prevent.
pub const GROUP: &str = "uno-chat";

/// How many chats keep a live toast object. Each one holds an activation
/// handler, so this is a bound on what the process retains, not on what is on
/// screen: Windows keeps showing a toast after its object is gone.
#[cfg(windows)]
const LIVE_LIMIT: usize = 16;

/// The toasts this process still holds, each with the tag it was shown under.
///
/// The tag is kept beside the object because letting go of the object is not
/// the same as taking the toast off the screen: Windows keeps it in
/// Notification Center, where it can be clicked later, under whatever account
/// is signed in by then. Anything that ends this process's interest in a toast
/// therefore has to remove it from that history by tag.
#[cfg(windows)]
static LIVE: std::sync::Mutex<Vec<(String, windows::UI::Notifications::ToastNotification)>> =
    std::sync::Mutex::new(Vec::new());

/// Show a toast. `launch` is the string Windows hands back on activation; the
/// caller builds it and the page parses it, so this module never interprets it.
/// `activate` runs on the toast's own thread, so it must only post to the event
/// loop, never touch the window.
///
/// Returns whether a toast was actually shown.
#[cfg(windows)]
pub fn show(
    launch: &str,
    title: &str,
    body: &str,
    activate: impl Fn(String) + Send + 'static,
) -> Result<bool, String> {
    use windows::core::{Interface, HSTRING};
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::Foundation::TypedEventHandler;
    use windows::UI::Notifications::{ToastActivatedEventArgs, ToastNotification, ToastNotificationManager};
    use windows::core::IInspectable;

    let xml = format!(
        "<toast launch=\"{}\"><visual><binding template=\"ToastGeneric\"><text>{}</text><text>{}</text></binding></visual></toast>",
        xml_escape(launch),
        xml_escape(title),
        xml_escape(body),
    );
    let document = XmlDocument::new().map_err(|e| e.to_string())?;
    document.LoadXml(&HSTRING::from(xml)).map_err(|e| e.to_string())?;
    let toast = ToastNotification::CreateToastNotification(&document).map_err(|e| e.to_string())?;
    // Tag and group are what make the next toast for this chat replace this one
    // instead of stacking under it.
    let tag = chat_tag(launch);
    toast.SetTag(&HSTRING::from(tag.clone())).map_err(|e| e.to_string())?;
    toast.SetGroup(&HSTRING::from(GROUP)).map_err(|e| e.to_string())?;

    let handler = TypedEventHandler::<ToastNotification, IInspectable>::new(move |_sender, args| {
        if let Some(args) = args {
            if let Ok(args) = args.cast::<ToastActivatedEventArgs>() {
                if let Ok(arguments) = args.Arguments() {
                    activate(arguments.to_string());
                }
            }
        }
        Ok(())
    });
    toast.Activated(&handler).map_err(|e| e.to_string())?;

    keep_alive(tag, toast.clone());
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(APP_ID))
        .map_err(|e| e.to_string())?;
    notifier.Show(&toast).map_err(|e| e.to_string())?;
    Ok(true)
}

/// Toasts are Windows only, so there is no history to withdraw anywhere else.
#[cfg(not(windows))]
pub fn dismiss(_peer: &str) -> Result<(), String> {
    Ok(())
}

/// Toasts are Windows only, so there is no history to withdraw anywhere else.
#[cfg(not(windows))]
pub fn clear() -> Result<(), String> {
    Ok(())
}

/// Toasts are Windows only. Every other platform keeps the behaviour it had,
/// which is the taskbar and tray nudge the shell already does.
#[cfg(not(windows))]
pub fn show(
    _launch: &str,
    _title: &str,
    _body: &str,
    _activate: impl Fn(String) + Send + 'static,
) -> Result<bool, String> {
    Ok(false)
}

/// The launch string is JSON, so a peer key, a title or a preview containing any
/// character at all cannot split it into the wrong fields. The tag is the peer
/// alone, so two messages in one chat replace each other and two chats never do.
#[cfg_attr(not(windows), allow(dead_code))]
fn chat_tag(launch: &str) -> String {
    serde_json::from_str::<serde_json::Value>(launch)
        .ok()
        .and_then(|value| value.get("peer").and_then(|p| p.as_str()).map(str::to_string))
        .unwrap_or_else(|| launch.to_string())
}

/// Toast XML is XML, and a chat title is whatever the other person typed.
#[cfg_attr(not(windows), allow(dead_code))]
fn xml_escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(c),
        }
    }
    out
}

/// Keeping the object alive keeps its activation handler registered. The oldest
/// one is removed from the notification history as it is dropped here: an
/// evicted toast that stays on screen is one this process can no longer route.
#[cfg(windows)]
fn keep_alive(tag: String, toast: windows::UI::Notifications::ToastNotification) {
    let evicted = match LIVE.lock() {
        Ok(mut live) => {
            let evicted = if live.len() >= LIVE_LIMIT {
                Some(live.remove(0).0)
            } else {
                None
            };
            live.push((tag, toast));
            evicted
        }
        Err(_) => None,
    };
    // Outside the lock: a WinRT call under a lock is a place to deadlock, and
    // the eviction has to leave Notification Center, not only this process.
    if let Some(tag) = evicted {
        remove_from_history(&tag);
    }
}

/// Withdraw one chat's toast from the Windows notification history.
///
/// Reading a message on one device should not leave an unread notification on
/// the lock screen of another, and the object being gone is not enough: the
/// toast outlives it until the history is told.
#[cfg(windows)]
pub fn dismiss(peer: &str) -> Result<(), String> {
    forget(peer);
    remove_from_history(peer);
    Ok(())
}

/// Withdraw every toast this application showed.
///
/// An account switch and a sign-out are the same problem at full width: a toast
/// belongs to the account that received it, and the history outlives the
/// account, so a click would land in the next account's chat. The application
/// id scopes the clear to this app, so no other application's notifications are
/// touched.
#[cfg(windows)]
pub fn clear() -> Result<(), String> {
    use windows::core::HSTRING;
    use windows::UI::Notifications::ToastNotificationManager;

    forget_all();
    let history = ToastNotificationManager::History().map_err(|e| e.to_string())?;
    history.ClearWithId(&HSTRING::from(APP_ID)).map_err(|e| e.to_string())
}

/// Remove one tag from the notification history. Best effort: a toast Windows
/// has already dropped is not an error the page could act on.
#[cfg(windows)]
fn remove_from_history(tag: &str) {
    use windows::core::HSTRING;
    use windows::UI::Notifications::ToastNotificationManager;

    if let Ok(history) = ToastNotificationManager::History() {
        let _ = history.RemoveGroupedTagWithId(&HSTRING::from(tag), &HSTRING::from(GROUP), &HSTRING::from(APP_ID));
    }
}

#[cfg(windows)]
fn forget(tag: &str) {
    if let Ok(mut live) = LIVE.lock() {
        live.retain(|(held, _)| held != tag);
    }
}

#[cfg(windows)]
fn forget_all() {
    if let Ok(mut live) = LIVE.lock() {
        live.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tag_is_the_chat_and_not_the_message() {
        assert_eq!(chat_tag(r#"{"peer":"user:2","msg_id":1401,"owner":"7"}"#), "user:2");
        assert_eq!(chat_tag(r#"{"peer":"channel:42","msg_id":9,"owner":"7"}"#), "channel:42");
        // A peer with a pipe in it is still one field, because the launch is JSON.
        assert_eq!(chat_tag(r#"{"peer":"user:2|x","msg_id":1,"owner":"7"}"#), "user:2|x");
        assert_eq!(chat_tag("not json"), "not json");
    }

    #[test]
    fn nothing_a_chat_can_contain_breaks_the_document() {
        // The five characters that mean something to XML are the only way text
        // can end the attribute or open a tag. Everything else is literal.
        for nasty in [
            "he said \"stop\"",
            "a <b> c",
            "fish & chips",
            "]]> end of cdata",
            "line\nbreak",
            "smile \u{1f600}",
            "peer\"onload=\"x",
        ] {
            let escaped = xml_escape(nasty);
            assert!(!escaped.contains('"'), "{escaped}");
            assert!(!escaped.contains('<'), "{escaped}");
            assert!(!escaped.contains('>'), "{escaped}");
            assert!(!escaped.contains('\''), "{escaped}");
            // Every & left has to start one of the five entities, or the parser
            // has an ampersand to chase.
            for (i, c) in escaped.char_indices() {
                if c != '&' {
                    continue;
                }
                let rest = &escaped[i..];
                assert!(
                    ["&amp;", "&lt;", "&gt;", "&quot;", "&apos;"]
                        .iter()
                        .any(|entity| rest.starts_with(entity)),
                    "{escaped}"
                );
            }
            assert_eq!(unescape(&escaped), nasty);
        }
    }

    /// The inverse of the escaping, so the test can prove the text survives
    /// rather than only that the document is safe.
    fn unescape(text: &str) -> String {
        text.replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&apos;", "'")
            .replace("&amp;", "&")
    }
}
