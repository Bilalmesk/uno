use serde_json::{json, Value};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

const MAX_SETTINGS: u64 = 16 * 1024;
pub const SETTINGS_ROUTE: &str = "/__shell/download-preferences";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Preferences {
    pub ask: bool,
    pub folder: Option<PathBuf>,
}

impl Default for Preferences {
    fn default() -> Self {
        // This was always a file picker before the device had a preference.
        Self { ask: true, folder: None }
    }
}

impl Preferences {
    pub fn load(path: &Path) -> Self {
        let Ok(file) = File::open(path) else { return Self::default() };
        let mut raw = Vec::new();
        if file.take(MAX_SETTINGS + 1).read_to_end(&mut raw).is_err()
            || raw.len() as u64 > MAX_SETTINGS
        {
            return Self::default();
        }
        let Ok(value) = serde_json::from_slice::<Value>(&raw) else { return Self::default() };
        let Some(ask) = value.get("always_ask").and_then(Value::as_bool) else { return Self::default() };
        let folder = match value.get("folder") {
            Some(Value::Null) => None,
            Some(Value::String(value)) if !value.is_empty() && value.len() <= 3800 => {
                let path = PathBuf::from(value);
                if !path.is_absolute() { return Self::default() }
                Some(path)
            }
            _ => return Self::default(),
        };
        Self { ask, folder }
    }

    pub fn save(&self, path: &Path) -> io::Result<()> {
        let mut nonce = [0_u8; 12];
        getrandom::getrandom(&mut nonce).map_err(|_| io::Error::other("download preferences unavailable"))?;
        let suffix: String = nonce.iter().map(|byte| format!("{byte:02x}")).collect();
        let temp = path.with_file_name(format!(".download-preferences-{suffix}.tmp"));
        let mut out = OpenOptions::new().write(true).create_new(true).open(&temp)?;
        let result = (|| {
            let raw = json!({ "always_ask": self.ask, "folder": self.folder });
            out.write_all(raw.to_string().as_bytes())?;
            out.sync_all()?;
            drop(out);
            fs::rename(&temp, path)
        })();
        if result.is_err() { let _ = fs::remove_file(&temp); }
        result
    }

    pub fn response(&self, cancelled: bool) -> Value {
        let label = self.folder.as_ref().and_then(|path| path.file_name()).and_then(|name| name.to_str()).unwrap_or("");
        json!({
            "supported": cfg!(windows),
            "always_ask": self.ask,
            "custom": self.folder.is_some(),
            "folder_name": label,
            "cancelled": cancelled,
        })
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Command {
    Read,
    Choose,
    Reset,
    Ask(bool),
}

pub fn command(method: &str, body: Option<&Value>) -> Option<Command> {
    if method == "GET" && body.is_none_or(Value::is_null) {
        return Some(Command::Read);
    }
    if method != "POST" { return None }
    let props = body?.as_object()?;
    match (props.get("action").and_then(Value::as_str), props.len()) {
        (Some("choose"), 1) => Some(Command::Choose),
        (Some("reset"), 1) => Some(Command::Reset),
        (Some("ask"), 2) => Some(Command::Ask(props.get("always_ask")?.as_bool()?)),
        _ => None,
    }
}

pub fn selected_local_folder(path: &Path) -> bool {
    let Some(display) = path.to_str() else { return false };
    if !path.is_absolute() || display.len() > 3800 || path.file_name().is_none() {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use std::path::{Component, Prefix};
        // Explicitly support ordinary drive-letter paths only. The Go core
        // repeats path and reparse validation with live directory handles.
        if !matches!(path.components().next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_))) {
            return false;
        }
        if display.get(2..).is_none_or(|rest| rest.contains(':')) {
            return false;
        }
        for ancestor in path.ancestors().filter(|entry| entry.has_root()) {
            let Ok(meta) = fs::symlink_metadata(ancestor) else { return false };
            if !meta.is_dir() || meta.file_attributes() & 0x400 != 0 {
                return false; // FILE_ATTRIBUTE_REPARSE_POINT
            }
        }
        true
    }
    #[cfg(not(windows))]
    { fs::canonicalize(path).is_ok_and(|resolved| resolved == path) && path.is_dir() }
}

// All paths and pipe grants are native choices, not renderer intent.
pub fn video_intent(body: Option<&Value>) -> bool {
    body.and_then(Value::as_object).is_some_and(|fields|
        fields.keys().all(|key| matches!(key.as_str(), "peer" | "msg_id" | "format")))
}

pub enum VideoDestination<'a> {
    Picked(&'a Path),
    Automatic(Option<&'a Path>),
}

pub fn video_line(id: i64, scope: &str, peer: &str, msg_id: i64, destination: VideoDestination<'_>) -> Option<Value> {
    // The exact same shell-only grant covers one native-selected target.
    let mut line = json!({ "id": id, "method": "POST", "path": "/api/video/save", "account_scope": scope, "picked_video": true });
    match destination {
        VideoDestination::Picked(path) => {
            line["body"] = json!({ "peer": peer, "msg_id": msg_id, "destination": path.to_str()? });
        }
        VideoDestination::Automatic(folder) => {
            let directory = match folder { Some(path) => path.to_str()?, None => "" };
            line["body"] = json!({ "peer": peer, "msg_id": msg_id, "directory": directory });
        }
    }
    Some(line)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_preferences_accept_intent_only_never_a_destination() {
        assert_eq!(command("GET", None), Some(Command::Read));
        assert_eq!(command("POST", Some(&json!({"action":"ask","always_ask":false}))), Some(Command::Ask(false)));
        assert_eq!(command("POST", Some(&json!({"action":"reset"}))), Some(Command::Reset));
        assert_eq!(command("POST", Some(&json!({"action":"choose"}))), Some(Command::Choose));
        for body in [json!({"action":"choose","directory":"arbitrary"}),
            json!({"action":"reset","folder":"arbitrary"}),
            json!({"action":"ask","always_ask":false,"automatic_video":true}),
            json!({"action":"ask","always_ask":"false"}), json!({"action":"ask","directory":"x"})] {
            assert_eq!(command("POST", Some(&body)), None);
        }
    }

    #[test]
    fn renderer_video_intent_cannot_supply_a_path_or_grant() {
        assert!(video_intent(Some(&json!({"peer":"user:9","msg_id":21,"format":"mp4"}))));
        for extra in ["destination", "directory", "picked_video", "automatic_video", "path"] {
            let mut body = json!({"peer":"user:9","msg_id":21});
            body[extra] = json!("not a native choice");
            assert!(!video_intent(Some(&body)));
        }
        assert!(!video_intent(Some(&json!("not an object"))));
        assert!(!video_intent(None));
    }

    #[test]
    fn preference_roundtrips_and_only_the_native_line_gets_the_path() {
        let mut nonce = [0;12];
        getrandom::getrandom(&mut nonce).unwrap();
        let path = std::env::temp_dir().join(format!("uno-prefs-{nonce:?}"));
        fs::create_dir(&path).unwrap();
        let config = path.join("test.json");
        let picked = path.join("Test Folder");
        assert!(Preferences::load(&config).ask);
        let prefs = Preferences { ask: false, folder: Some(picked.clone()) };
        prefs.save(&config).unwrap();
        assert_eq!(Preferences::load(&config), prefs);
        assert_eq!(prefs.response(false)["folder_name"], "Test Folder");
        assert!(!prefs.response(false).to_string().contains(&path.file_name().unwrap().to_string_lossy().to_string()));
        let automatic = video_line(15, "a", "user:9", 21, VideoDestination::Automatic(Some(&picked))).unwrap();
        assert_eq!(automatic["picked_video"], true);
        assert_eq!(automatic["body"]["directory"], picked.to_str().unwrap());
        assert!(automatic.get("automatic_video").is_none());
        assert!(automatic["body"].get("destination").is_none());
        let default = video_line(15, "a", "user:9", 21, VideoDestination::Automatic(None)).unwrap();
        assert_eq!(default["body"]["directory"], "");
        let chosen = video_line(15, "a", "user:9", 21, VideoDestination::Picked(&picked)).unwrap();
        assert_eq!(chosen["picked_video"], true);
        assert!(chosen.get("automatic_video").is_none());
        assert!(chosen["body"].get("directory").is_none());
        let reset = Preferences { ask: false, folder: None };
        reset.save(&config).unwrap();
        assert_eq!(Preferences::load(&config), reset);
        fs::write(&config, r#"{"always_ask":false,"folder":"relative"}"#).unwrap();
        assert_eq!(Preferences::load(&config), Preferences::default());
        assert_eq!(fs::read_dir(&path).unwrap().count(), 1, "no temporary settings files are left behind");
        fs::remove_file(config).unwrap();
        fs::remove_dir(path).unwrap();
    }
}
