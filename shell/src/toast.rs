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

/// What one live toast is: the tag it was shown under, the account that
/// received it, the message it names, and the object that keeps its activation
/// handler registered.
///
/// The account and the message are kept because a withdrawal has to be about
/// this toast and not merely about this chat: a read cursor that has moved past
/// message 40 must not take a toast for message 41 off the screen, and a
/// withdrawal from another account must not touch this one at all.
///
/// There is exactly one entry per tag. Windows replaces the visible toast for a
/// tag, so a second entry for the same tag would be a toast the reader can no
/// longer see, and evicting it would remove the newer one that replaced it.
#[cfg(windows)]
type LiveToast = (String, String, i64, windows::UI::Notifications::ToastNotification);

#[cfg(windows)]
static LIVE: std::sync::Mutex<Vec<LiveToast>> = std::sync::Mutex::new(Vec::new());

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
        // windows 0.62 hands delegate arguments over as `Ref`, which may be
        // null, instead of `Option<&T>`: same meaning, different spelling.
        if let Some(args) = args.as_ref() {
            if let Ok(args) = args.cast::<ToastActivatedEventArgs>() {
                if let Ok(arguments) = args.Arguments() {
                    activate(arguments.to_string());
                }
            }
        }
        Ok(())
    });
    toast.Activated(&handler).map_err(|e| e.to_string())?;

    keep_alive(tag, owner_of(launch), message_of(launch), toast.clone());
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(APP_ID))
        .map_err(|e| e.to_string())?;
    notifier.Show(&toast).map_err(|e| e.to_string())?;
    Ok(true)
}

/// Toasts are Windows only, so there is no history to withdraw anywhere else.
#[cfg(not(windows))]
pub fn withdraw(_peer: &str, _owner: &str, _upto: i64) -> Result<(), String> {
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
/// tag is removed from the notification history as it falls out here: an evicted
/// toast that stays on screen is one this process can no longer route.
#[cfg(windows)]
fn keep_alive(
    tag: String,
    owner: String,
    msg_id: i64,
    toast: windows::UI::Notifications::ToastNotification,
) {
    let evicted = match LIVE.lock() {
        Ok(mut live) => {
            // Spelled out rather than relying on the guard's deref in the
            // argument position: the generic place() needs the Vec's type.
            let entries: &mut Vec<LiveToast> = &mut live;
            place(entries, (tag, owner, msg_id, toast), LIVE_LIMIT, |held| held.0.as_str())
        }
        Err(_) => None,
    };
    // Outside the lock: a WinRT call under a lock is a place to deadlock, and
    // the eviction has to leave Notification Center, not only this process.
    if let Some(tag) = evicted {
        let _ = remove_from_history(&tag);
    }
}

/// Keep one entry per tag, newest last, and return the tag that fell out.
///
/// A replacement is not a second entry: Windows shows one toast per tag, so
/// keeping the old one would let an eviction remove the newer, visible toast
/// while the stale object stayed behind. Recency is refreshed on replacement for
/// the same reason.
#[cfg_attr(not(windows), allow(dead_code))]
fn place<T>(entries: &mut Vec<T>, entry: T, limit: usize, tag_of: impl Fn(&T) -> &str) -> Option<String> {
    let tag = tag_of(&entry).to_string();
    entries.retain(|held| tag_of(held) != tag);
    entries.push(entry);
    if entries.len() > limit {
        Some(tag_of(&entries.remove(0)).to_string())
    } else {
        None
    }
}

/// Withdraw one chat's toast from the Windows notification history, if it is
/// still a toast about a message at or below the confirmed read cursor.
///
/// Reading a message on one device should not leave an unread notification on
/// the lock screen of another, and the object being gone is not enough: the
/// toast outlives it until the history is told. Two things are checked first.
/// The toast has to belong to the account that is signed in now, and its message
/// has to be one the read cursor has passed: a newer arrival in the same chat is
/// still news and keeps its toast.
///
/// The object is forgotten only after Windows accepts the removal, so a failed
/// removal leaves the activation handler registered for a toast that is still
/// on screen, and the failure is returned rather than swallowed.
#[cfg(windows)]
pub fn withdraw(peer: &str, owner: &str, upto: i64) -> Result<(), String> {
    let held = match LIVE.lock() {
        Ok(live) => live
            .iter()
            .find(|(tag, _, _, _)| tag.as_str() == peer)
            .map(|(_, held_owner, msg_id, _)| (held_owner.clone(), *msg_id)),
        Err(_) => return Err("the live toast list is poisoned".to_string()),
    };
    let Some((held_owner, msg_id)) = held else {
        // Nothing this process showed for that chat. The notification may still
        // be in the history from an earlier session, but its message cannot be
        // compared with the read cursor, and guessing is what this guard exists
        // to stop.
        return Ok(());
    };
    if held_owner != owner || msg_id > upto {
        // Not this account's toast, or a newer message than the cursor covers.
        return Ok(());
    }
    remove_from_history(peer)?;
    forget(peer);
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

    let history = ToastNotificationManager::History().map_err(|e| e.to_string())?;
    history.ClearWithId(&HSTRING::from(APP_ID)).map_err(|e| e.to_string())?;
    // Only once Windows has let go: a failed clear leaves the toasts on screen
    // and their handlers with them.
    forget_all();
    Ok(())
}

/// Remove one tag from the notification history, returning what Windows said
/// when it refuses: a toast that stays on screen after being withdrawn is a
/// click the page will refuse, and that is worth reporting rather than hiding.
#[cfg(windows)]
fn remove_from_history(tag: &str) -> Result<(), String> {
    use windows::core::HSTRING;
    use windows::UI::Notifications::ToastNotificationManager;

    let history = ToastNotificationManager::History().map_err(|e| e.to_string())?;
    history
        .RemoveGroupedTagWithId(&HSTRING::from(tag), &HSTRING::from(GROUP), &HSTRING::from(APP_ID))
        .map_err(|e| e.to_string())
}

/// The account a launch names, for the withdrawal guard. An unreadable launch
/// gives an empty owner, which matches no account.
#[cfg_attr(not(windows), allow(dead_code))]
fn owner_of(launch: &str) -> String {
    launch_field(launch, "owner")
}

/// The message a launch names, or 0, which no read cursor can have passed.
#[cfg_attr(not(windows), allow(dead_code))]
fn message_of(launch: &str) -> i64 {
    serde_json::from_str::<serde_json::Value>(launch)
        .ok()
        .and_then(|value| value.get("msg_id").and_then(|m| m.as_i64()))
        .unwrap_or(0)
}

#[cfg_attr(not(windows), allow(dead_code))]
fn launch_field(launch: &str, name: &str) -> String {
    serde_json::from_str::<serde_json::Value>(launch)
        .ok()
        .and_then(|value| value.get(name).and_then(|v| v.as_str()).map(str::to_string))
        .unwrap_or_default()
}

#[cfg(windows)]
fn forget(tag: &str) {
    if let Ok(mut live) = LIVE.lock() {
        live.retain(|(held, _, _, _)| held.as_str() != tag);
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
    fn one_entry_per_tag_with_the_newest_last() {
        let mut entries: Vec<(String, u32)> = Vec::new();
        // The same chat three times is one entry, because Windows shows one
        // toast per tag; a second entry would be an invisible stale copy.
        place(&mut entries, ("user:2".to_string(), 1), 4, |held| held.0.as_str());
        place(&mut entries, ("user:3".to_string(), 2), 4, |held| held.0.as_str());
        place(&mut entries, ("user:2".to_string(), 3), 4, |held| held.0.as_str());
        assert_eq!(entries, vec![("user:3".to_string(), 2), ("user:2".to_string(), 3)]);
    }

    #[test]
    fn eviction_takes_the_oldest_tag_and_never_the_one_just_replaced() {
        let mut entries: Vec<(String, u32)> = Vec::new();
        place(&mut entries, ("a".to_string(), 1), 2, |held| held.0.as_str());
        place(&mut entries, ("b".to_string(), 2), 2, |held| held.0.as_str());
        // Replacing a is a replacement, not a new entry: it refreshes a's
        // recency and evicts nothing.
        assert_eq!(place(&mut entries, ("a".to_string(), 3), 2, |held| held.0.as_str()), None);
        assert_eq!(entries, vec![("b".to_string(), 2), ("a".to_string(), 3)]);
        // The next new chat takes b, the oldest tag, and leaves the replaced a.
        assert_eq!(place(&mut entries, ("c".to_string(), 4), 2, |held| held.0.as_str()), Some("b".to_string()));
        assert_eq!(entries, vec![("a".to_string(), 3), ("c".to_string(), 4)]);
    }

    #[test]
    fn a_launch_carries_the_account_and_the_message_the_guard_compares() {
        let launch = r#"{"peer":"user:2","msg_id":1401,"owner":"7"}"#;
        assert_eq!(owner_of(launch), "7");
        assert_eq!(message_of(launch), 1401);
        // An unreadable launch matches no account and no cursor.
        assert_eq!(owner_of("not json"), "");
        assert_eq!(message_of("not json"), 0);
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
