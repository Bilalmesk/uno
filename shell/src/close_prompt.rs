//! Exact native ownership of the renderer's close prompt. No process effects.
use std::time::{Duration, Instant};

pub(crate) const RENDER_TIMEOUT: Duration = Duration::from_millis(1100);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Choice {
    Tray,
    Quit,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Reply {
    Presented(String),
    Alive(String, String),
    Answer(String, Choice),
}
impl Reply {
    fn id(&self) -> &str {
        match self {
            Self::Presented(id) | Self::Alive(id, _) | Self::Answer(id, _) => id,
        }
    }
    fn kind(&self) -> &'static str {
        match self {
            Self::Presented(_) => "presented",
            Self::Alive(_, _) => "alive",
            Self::Answer(_, _) => "answer",
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum RendererCall {
    Show(String),
    Probe(String, String),
    Noop,
    NativeFallback,
}

struct Pending {
    id: String,
    document: u64,
    asked_at: Instant,
    deadline: Option<Instant>,
    shown: bool,
    probe: Option<String>,
}

/// What a reply did to the session. `log` carries the lines a person's log
/// needs to explain a close that went wrong, and nothing on the ordinary path:
/// a dialog that presents and answers in time says nothing.
#[derive(Default)]
pub(crate) struct Received {
    pub(crate) answer: Option<(String, Choice)>,
    pub(crate) log: Option<String>,
}

#[derive(Default)]
pub(crate) struct Prompt(Option<Pending>);

impl Prompt {
    pub(crate) fn request(
        &mut self,
        now: Instant,
        document: u64,
        mint: impl FnOnce() -> Option<String>,
    ) -> RendererCall {
        match self.0.as_mut() {
            Some(p) => {
                // One modal and one watchdog. A repeated native close asks
                // whether the existing renderer is still there; never exits.
                if p.document != document {
                    return RendererCall::NativeFallback;
                }
                if !p.shown || p.probe.is_some() {
                    return RendererCall::Noop;
                }
                let Some(nonce) = mint() else {
                    return RendererCall::NativeFallback;
                };
                p.probe = Some(nonce.clone());
                p.deadline = Some(now + RENDER_TIMEOUT);
                RendererCall::Probe(p.id.clone(), nonce)
            }
            None => {
                let Some(id) = mint() else {
                    return RendererCall::NativeFallback;
                };
                self.0 = Some(Pending {
                    id: id.clone(),
                    document,
                    asked_at: now,
                    deadline: Some(now + RENDER_TIMEOUT),
                    shown: false,
                    probe: None,
                });
                RendererCall::Show(id)
            }
        }
    }

    /// A reply is never discarded for being late. The render deadline decides
    /// when to stop waiting for a dialog that never appeared; it must not turn a
    /// dialog that is on the person's screen into a panel whose buttons do
    /// nothing, which is what a slow first paint used to do here.
    pub(crate) fn receive(&mut self, now: Instant, document: u64, reply: Reply) -> Received {
        let Some(p) = self.0.as_mut() else {
            // The session was dismissed, answered, or never started, so there is
            // nothing this reply can act on. Say which reply it was: a renderer
            // still posting after the shell has fallen back is the shape of a
            // dialog that draws over the native one.
            return Received {
                answer: None,
                log: Some(format!(
                    "close: dropped a {} reply for {}: there is no session",
                    reply.kind(),
                    reply.id()
                )),
            };
        };
        if p.id != reply.id() || p.document != document {
            return Received::default();
        }
        let late = p.deadline.is_some_and(|d| now >= d);
        let waited = now.saturating_duration_since(p.asked_at).as_millis();
        match reply {
            Reply::Presented(_) if !p.shown => {
                p.shown = true;
                p.deadline = None;
                if late {
                    return Received {
                        answer: None,
                        log: Some(format!(
                            "close: {} presented {waited} ms after the ask, past the {} ms render deadline; taking it",
                            p.id,
                            RENDER_TIMEOUT.as_millis()
                        )),
                    };
                }
            }
            Reply::Alive(_, probe) if p.shown && p.probe.as_ref() == Some(&probe) => {
                p.probe = None;
                p.deadline = None;
            }
            Reply::Answer(_, choice) if p.shown => {
                let Some(p) = self.0.take() else {
                    return Received::default();
                };
                let log = late.then(|| {
                    format!(
                        "close: {} was answered {waited} ms after the ask, past the deadline; taking it because the dialog was presented",
                        p.id
                    )
                });
                return Received {
                    answer: Some((p.id, choice)),
                    log,
                };
            }
            Reply::Answer(_, _) => {
                // Never presented, so there was never a dialog to click. Say so
                // instead of dropping the answer silently, which is what made a
                // dead dialog look like a page bug.
                return Received {
                    answer: None,
                    log: Some(format!(
                        "close: dropped an answer for {} {waited} ms after the ask: the session never presented",
                        p.id
                    )),
                };
            }
            _ => {}
        }
        Received::default()
    }

    /// What a fallback is happening over, in the words a log line needs: whether
    /// there is a session at all, and if there is, whether it ever presented and
    /// whether a liveness probe is outstanding. A fallback over a dialog the
    /// person can see is a second bug behind the first, and the silent case is
    /// the one where the page drew the dialog but the shell never heard it
    /// presented, so this names the state rather than only the two loud ones.
    pub(crate) fn describe(&self) -> String {
        let Some(p) = self.0.as_ref() else {
            return "no session".to_owned();
        };
        let state = if self.awaiting_probe() {
            "presented, liveness probe outstanding"
        } else if self.presented() {
            "presented"
        } else {
            "asked but never presented"
        };
        format!("session {} {state}", p.id)
    }

    /// Whether the renderer has told us the dialog is on screen.
    pub(crate) fn presented(&self) -> bool {
        self.0.as_ref().is_some_and(|p| p.shown)
    }

    /// Whether a liveness probe is outstanding, which is the only case where a
    /// deadline with a presented dialog means the renderer stopped answering.
    pub(crate) fn awaiting_probe(&self) -> bool {
        self.0.as_ref().is_some_and(|p| p.probe.is_some())
    }

    pub(crate) fn deadline(&self) -> Option<Instant> {
        self.0.as_ref()?.deadline
    }
    pub(crate) fn cancel(&mut self) -> Option<String> {
        self.0.take().map(|p| p.id)
    }
}

/// One native dialog may be outstanding. Only the worker which was asked to
/// display it can return its decision; renderer IPC has no native-result route.
#[derive(Default)]
pub(crate) struct NativePrompt(Option<String>);
impl NativePrompt {
    pub(crate) fn pending(&self) -> bool {
        self.0.is_some()
    }
    pub(crate) fn begin(&mut self, mint: impl FnOnce() -> Option<String>) -> Option<String> {
        if self.pending() {
            return None;
        }
        let id = mint()?;
        self.0 = Some(id.clone());
        Some(id)
    }
    pub(crate) fn finish(&mut self, id: &str) -> bool {
        if self.0.as_deref() != Some(id) {
            return false;
        }
        self.0.take();
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_one_owned_native_fallback_can_resolve() {
        let mut p = NativePrompt::default();
        assert!(!p.pending());
        assert_eq!(p.begin(|| None), None);
        assert_eq!(p.begin(|| Some("first".into())), Some("first".into()));
        assert_eq!(p.begin(|| panic!()), None);
        assert!(!p.finish("unrelated"));
        assert!(p.pending());
        assert!(p.finish("first"));
        assert!(!p.finish("first"));
        assert_eq!(p.begin(|| Some("second".into())), Some("second".into()));
        assert!(!p.finish("first"));
        assert!(p.finish("second"));
    }

    #[test]
    fn prompt_only_accepts_its_own_session_and_says_why_it_drops_one() {
        let t = Instant::now();
        let mut p = Prompt::default();
        assert_eq!(
            p.request(t, 1, || Some("old".into())),
            RendererCall::Show("old".into())
        );
        assert_eq!(p.request(t, 1, || panic!()), RendererCall::Noop);
        // An answer from a session that never presented is dropped, and the
        // drop names it. Dropping it in silence is what made a dead dialog look
        // like a bug on the page.
        let early = p.receive(t, 1, Reply::Answer("old".into(), Choice::Quit));
        assert_eq!(early.answer, None);
        assert!(early
            .log
            .as_deref()
            .is_some_and(|l| l.contains("old") && l.contains("never presented")));
        assert_eq!(p.receive(t, 2, Reply::Presented("old".into())).answer, None);
        assert_eq!(
            p.receive(t, 1, Reply::Presented("forged".into())).answer,
            None
        );
        assert_eq!(p.deadline(), Some(t + RENDER_TIMEOUT));
        let presented = p.receive(t, 1, Reply::Presented("old".into()));
        assert_eq!(presented.answer, None);
        assert!(presented.log.is_none(), "an on-time presentation says nothing");
        assert_eq!(p.deadline(), None);
        assert_eq!(
            p.receive(t, 2, Reply::Answer("old".into(), Choice::Quit))
                .answer,
            None
        );
        assert_eq!(
            p.receive(t, 1, Reply::Answer("wrong".into(), Choice::Quit))
                .answer,
            None
        );
        assert_eq!(
            p.receive(t, 1, Reply::Answer("old".into(), Choice::Tray))
                .answer,
            Some(("old".into(), Choice::Tray))
        );
        assert_eq!(p.cancel(), None);
        assert_eq!(
            p.receive(t, 1, Reply::Answer("old".into(), Choice::Quit))
                .answer,
            None
        );
    }

    #[test]
    fn retrying_native_close_uses_one_probe_and_a_late_dialog_stays_answerable() {
        let t = Instant::now();
        let mut p = Prompt::default();
        p.request(t, 4, || Some("id".into()));
        p.receive(t, 4, Reply::Presented("id".into()));
        assert_eq!(
            p.request(t, 4, || Some("probe".into())),
            RendererCall::Probe("id".into(), "probe".into())
        );
        assert_eq!(p.request(t, 4, || panic!()), RendererCall::Noop);
        p.receive(t, 4, Reply::Alive("id".into(), "prior-probe".into()));
        assert_eq!(p.deadline(), Some(t + RENDER_TIMEOUT));
        p.receive(t, 4, Reply::Alive("id".into(), "probe".into()));
        assert_eq!(p.deadline(), None);
        assert_eq!(p.request(t, 5, || panic!()), RendererCall::NativeFallback);
        p.cancel();
        p.request(t, 5, || Some("fresh".into()));
        // A dialog that presents after the render deadline is slow, not wrong.
        // Taking the presentation keeps the session answerable; rejecting it is
        // what left a dialog on screen whose buttons did nothing.
        let slow = p.receive(t + RENDER_TIMEOUT, 5, Reply::Presented("fresh".into()));
        assert_eq!(slow.answer, None);
        assert!(slow
            .log
            .as_deref()
            .is_some_and(|l| l.contains("render deadline")));
        assert_eq!(p.deadline(), None);
        assert!(p.presented());
        assert_eq!(
            p.receive(
                t + RENDER_TIMEOUT,
                5,
                Reply::Answer("fresh".into(), Choice::Quit)
            )
            .answer,
            Some(("fresh".into(), Choice::Quit))
        );
    }

    #[test]
    fn every_fallback_describes_the_session_it_falls_back_over() {
        let t = Instant::now();
        let mut p = Prompt::default();
        assert_eq!(p.describe(), "no session");
        p.request(t, 9, || Some("id".into()));
        assert_eq!(p.describe(), "session id asked but never presented");
        p.receive(t, 9, Reply::Presented("id".into()));
        assert_eq!(p.describe(), "session id presented");
        p.request(t, 9, || Some("probe".into()));
        assert_eq!(p.describe(), "session id presented, liveness probe outstanding");
        p.cancel();
        assert_eq!(p.describe(), "no session");
    }

    #[test]
    fn a_reply_with_no_session_is_named_rather_than_dropped_in_silence() {
        let t = Instant::now();
        let mut p = Prompt::default();
        for (reply, kind, id) in [
            (Reply::Presented("gone".into()), "presented", "gone"),
            (Reply::Alive("gone".into(), "nonce".into()), "alive", "gone"),
            (Reply::Answer("gone".into(), Choice::Quit), "answer", "gone"),
        ] {
            let got = p.receive(t, 1, reply);
            assert_eq!(got.answer, None);
            let log = got.log.unwrap_or_default();
            assert!(log.contains(kind) && log.contains(id), "{log}");
            assert!(log.contains("no session"), "{log}");
        }
    }

    #[test]
    fn a_presented_dialog_is_reported_so_a_fallback_over_it_is_named() {
        let t = Instant::now();
        let mut p = Prompt::default();
        assert_eq!(p.describe(), "no session");
        p.request(t, 7, || Some("id".into()));
        assert_eq!(p.describe(), "session id asked but never presented");
        p.receive(t, 7, Reply::Presented("id".into()));
        assert_eq!(p.describe(), "session id presented");
        p.request(t, 7, || Some("probe".into()));
        assert_eq!(p.describe(), "session id presented, liveness probe outstanding");
    }
}
