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
    toast.SetTag(&HSTRING::from(chat_tag(launch))).map_err(|e| e.to_string())?;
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

    keep_alive(toast.clone());
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(APP_ID))
        .map_err(|e| e.to_string())?;
    notifier.Show(&toast).map_err(|e| e.to_string())?;
    Ok(true)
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

/// The launch string is `peer|msg_id|owner`. The tag is the peer alone, so two
/// messages in one chat replace each other and two chats never do.
#[cfg_attr(not(windows), allow(dead_code))]
fn chat_tag(launch: &str) -> &str {
    launch.split('|').next().unwrap_or(launch)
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

/// Keeping the object alive keeps its activation handler registered.
#[cfg(windows)]
fn keep_alive(toast: windows::UI::Notifications::ToastNotification) {
    use std::sync::Mutex;
    static LIVE: Mutex<Vec<windows::UI::Notifications::ToastNotification>> = Mutex::new(Vec::new());
    if let Ok(mut live) = LIVE.lock() {
        if live.len() >= LIVE_LIMIT {
            live.remove(0);
        }
        live.push(toast);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tag_is_the_chat_and_not_the_message() {
        assert_eq!(chat_tag("user:2|1401|7"), "user:2");
        assert_eq!(chat_tag("channel:42|9|7"), "channel:42");
        assert_eq!(chat_tag(""), "");
    }

    #[test]
    fn a_title_with_markup_cannot_break_the_toast() {
        assert_eq!(xml_escape("A & B <script>\"x\""), "A &amp; B &lt;script&gt;&quot;x&quot;");
    }
}
