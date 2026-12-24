//! A one-use camera permit. No camera permission lives in a profile or is
//! inferred from a random user gesture. A real core admission reply and a
//! separate native Yes are required before the permission event can consume it.
use serde_json::Value;
use std::time::{Duration, Instant};

const CORE_WINDOW: Duration = Duration::from_secs(12);
const PROMPT_WINDOW: Duration = Duration::from_secs(60);
const GRANT_WINDOW: Duration = Duration::from_secs(8);

// Fixed native text, not arbitrary renderer-supplied content.
pub fn prompt_copy(arabic: bool) -> (&'static str, &'static str) {
    if arabic {
        ("إذن الكاميرا في Uno", "هل تسمح باستخدام الكاميرا لهذه المكالمة المرئية فقط؟ لن يُحفظ هذا الإذن.")
    } else {
        ("Uno camera permission", "Allow the camera for this video call? This permission is not saved.")
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Intent {
    pub id: String,
    pub account: String,
    pub peer: String,
    pub scope: String,
    pub document: u64,
}

fn decimal_id(s: &str) -> bool {
    s.parse::<i64>().is_ok_and(|id| id > 0 && id.to_string() == s)
}
fn uuid(s: &str) -> bool {
    s.len() == 36 && s.bytes().enumerate().all(|(i,b)| {
        if matches!(i,8|13|18|23) { b == b'-' } else { b.is_ascii_hexdigit() }
    })
}
pub fn parse_intent(value: Option<&Value>, scope: &str, document: u64) -> Option<Intent> {
    let body = value?.as_object()?;
    if body.len() != 4 || body.get("video")?.as_bool()? != true ||
        scope.len() != 32 || !scope.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let id = body.get("id")?.as_str()?;
    let account = body.get("account")?.as_str()?;
    let peer = body.get("peer")?.as_str()?;
    let user = peer.strip_prefix("user:")?;
    if !uuid(id) || !decimal_id(account) || !decimal_id(user) || user == account {
        return None;
    }
    Some(Intent { id:id.to_owned(), account:account.to_owned(), peer:peer.to_owned(),
                  scope:scope.to_owned(), document })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Stage { Pending(i64), Authorized, Prompting, Armed }
struct Entry { intent: Intent, stage: Stage, deadline: Instant }
#[derive(Default)]
pub struct Gate { entry: Option<Entry> }

impl Gate {
    pub fn clear(&mut self) { self.entry = None; }
    pub fn begin(&mut self, request_id: i64, intent: Intent, now: Instant) {
        self.entry = Some(Entry { intent, stage: Stage::Pending(request_id),
                                 deadline: now + CORE_WINDOW });
    }
    pub fn core_reply(&mut self, request_id:i64, status:i64, scope:&str, body:&Value, now:Instant) {
        let Some(entry) = self.entry.as_mut() else { return };
        if entry.stage != Stage::Pending(request_id) { return; }
        let i = &entry.intent;
        let valid = status == 200 && now <= entry.deadline && scope == i.scope
            && body.get("camera_intent").and_then(Value::as_bool) == Some(true)
            && body.get("id").and_then(Value::as_str) == Some(i.id.as_str())
            && body.get("account").and_then(Value::as_str) == Some(i.account.as_str())
            && body.get("peer").and_then(Value::as_str) == Some(i.peer.as_str());
        if valid {
            entry.stage = Stage::Authorized;
            entry.deadline = now + CORE_WINDOW;
        } else { self.clear(); }
    }
    pub fn core_event(&mut self, name:&str, scope:&str, data:&Value) {
        if name == "reset" || name == "core_exit" { self.clear(); return; }
        if name != "state" { return; }
        let Some(entry) = &self.entry else { return; };
        let same = scope == entry.intent.scope
            && data.get("state").and_then(Value::as_str) == Some("ready")
            && data.get("caps").and_then(|v|v.get("outgoing_calls")).and_then(Value::as_bool) == Some(true)
            && data.get("self").and_then(|v|v.get("id")).and_then(Value::as_i64)
                .is_some_and(|id| id.to_string() == entry.intent.account);
        if !same { self.clear(); }
    }
    pub fn begin_prompt(&mut self, intent:&Intent, now:Instant) -> bool {
        let Some(e)=self.entry.as_mut() else {return false};
        if e.intent != *intent || e.stage != Stage::Authorized || now > e.deadline { return false; }
        e.stage = Stage::Prompting;
        e.deadline = now + PROMPT_WINDOW;
        true
    }
    pub fn prompt_current(&self, intent:&Intent, document:u64, now:Instant) -> bool {
        self.entry.as_ref().is_some_and(|e| e.intent == *intent && e.stage == Stage::Prompting
            && document == intent.document && now <= e.deadline)
    }
    pub fn finish_prompt(&mut self, intent:&Intent, approved:bool, document:u64, now:Instant) -> bool {
        let Some(e)=self.entry.as_mut() else {return false};
        if e.intent != *intent || e.stage != Stage::Prompting { return false; }
        if !approved || document != intent.document || now > e.deadline {
            self.clear(); return false;
        }
        e.stage = Stage::Armed;
        e.deadline = now + GRANT_WINDOW;
        true
    }
    pub fn revoke(&mut self, intent:&Intent) {
        if self.entry.as_ref().is_some_and(|e| e.intent == *intent) { self.clear(); }
    }
    pub fn consume(&mut self, document:u64, internal:bool, nonpersistent:bool, now:Instant) -> bool {
        let Some(e)=self.entry.as_ref() else {return false};
        if !internal || !nonpersistent || e.intent.document != document ||
            e.stage != Stage::Armed || now > e.deadline { return false; }
        self.clear();
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    const ID:&str="f768145d-7772-45fe-a8ef-58c92cdc2577";
    const SCOPE:&str="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    fn intent()->Intent {
        parse_intent(Some(&json!({"id":ID,"account":"42","peer":"user:8","video":true})),SCOPE,7).unwrap()
    }
    #[test]
    fn native_prompt_uses_fixed_localized_copy() {
        assert_eq!(prompt_copy(false).0, "Uno camera permission");
        assert_eq!(prompt_copy(true).0, "إذن الكاميرا في Uno");
        assert!(prompt_copy(false).1.contains("not saved"));
        assert!(prompt_copy(true).1.contains("لن يُحفظ"));
    }
    fn reply()->Value {json!({"camera_intent":true,"id":ID,"account":"42","peer":"user:8"})}
    #[test]
    fn requires_core_then_native_yes_then_exact_one_shot() {
        let i=intent(); let now=Instant::now(); let mut g=Gate::default();
        assert!(!g.consume(7,true,true,now));
        g.begin(1,i.clone(),now);
        assert!(!g.begin_prompt(&i,now));
        g.core_reply(2,200,SCOPE,&reply(),now);
        assert!(!g.begin_prompt(&i,now));
        g.core_reply(1,200,SCOPE,&reply(),now);
        assert!(g.begin_prompt(&i,now));
        assert!(!g.consume(7,true,true,now));
        assert!(g.finish_prompt(&i,true,7,now));
        assert!(!g.consume(8,true,true,now));
        assert!(!g.consume(7,false,true,now));
        assert!(!g.consume(7,true,false,now));
        assert!(g.consume(7,true,true,now));
        assert!(!g.consume(7,true,true,now));
    }
    #[test]
    fn deny_retire_expire_and_mismatched_core_receipt() {
        let i=intent(); let n=Instant::now(); let mut g=Gate::default();
        g.begin(1,i.clone(),n);
        g.core_reply(1,200,"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",&reply(),n);
        assert!(!g.begin_prompt(&i,n));
        for reason in 0..4 {
            g.begin(1,i.clone(),n);
            g.core_reply(1,200,SCOPE,&reply(),n);
            assert!(g.begin_prompt(&i,n));
            match reason {
                0 => assert!(!g.finish_prompt(&i,false,7,n)),
                1 => {g.revoke(&i);assert!(!g.finish_prompt(&i,true,7,n));},
                2 => {g.core_event("state",SCOPE,&json!({"state":"ready","caps":{"outgoing_calls":true},"self":{"id":43}}));assert!(!g.finish_prompt(&i,true,7,n));},
                _ => {assert!(g.finish_prompt(&i,true,7,n));assert!(!g.consume(7,true,true,n+GRANT_WINDOW+Duration::from_secs(1)));},
            }
            assert!(!g.consume(7,true,true,n+GRANT_WINDOW+Duration::from_secs(1)));
        }
    }
    #[test]
    fn refuses_malformed_or_non_video_intent() {
        for body in [json!({"id":ID,"account":"42","peer":"user:42","video":true}),
                     json!({"id":ID,"account":"42","peer":"user:8","video":false}),
                     json!({"id":ID,"account":"42","peer":"user:8","video":true,"extra":1})] {
            assert!(parse_intent(Some(&body),SCOPE,7).is_none());
        }
        assert!(parse_intent(Some(&json!({"id":ID,"account":"42","peer":"user:8","video":true})),"",7).is_none());
    }
}
