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
    deadline: Option<Instant>,
    shown: bool,
    probe: Option<String>,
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
                    deadline: Some(now + RENDER_TIMEOUT),
                    shown: false,
                    probe: None,
                });
                RendererCall::Show(id)
            }
        }
    }

    pub(crate) fn receive(
        &mut self,
        now: Instant,
        document: u64,
        reply: Reply,
    ) -> Option<(String, Choice)> {
        let p = self.0.as_mut()?;
        if p.id != reply.id() || p.document != document || p.deadline.is_some_and(|d| now >= d) {
            return None;
        }
        match reply {
            Reply::Presented(_) if !p.shown => {
                p.shown = true;
                p.deadline = None;
            }
            Reply::Alive(_, probe) if p.shown && p.probe.as_ref() == Some(&probe) => {
                p.probe = None;
                p.deadline = None;
            }
            Reply::Answer(_, choice) if p.shown => {
                let id = self.0.take()?.id;
                return Some((id, choice));
            }
            _ => {}
        }
        None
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
    fn prompt_only_accepts_exact_presented_unexpired_session() {
        let t = Instant::now();
        let mut p = Prompt::default();
        assert_eq!(
            p.request(t, 1, || Some("old".into())),
            RendererCall::Show("old".into())
        );
        assert_eq!(p.request(t, 1, || panic!()), RendererCall::Noop);
        assert_eq!(
            p.receive(t, 1, Reply::Answer("old".into(), Choice::Quit)),
            None
        );
        assert_eq!(p.receive(t, 2, Reply::Presented("old".into())), None);
        assert_eq!(p.receive(t, 1, Reply::Presented("forged".into())), None);
        assert_eq!(p.deadline(), Some(t + RENDER_TIMEOUT));
        assert_eq!(p.receive(t, 1, Reply::Presented("old".into())), None);
        assert_eq!(p.deadline(), None);
        assert_eq!(
            p.receive(t, 2, Reply::Answer("old".into(), Choice::Quit)),
            None
        );
        assert_eq!(
            p.receive(t, 1, Reply::Answer("wrong".into(), Choice::Quit)),
            None
        );
        assert_eq!(
            p.receive(t, 1, Reply::Answer("old".into(), Choice::Tray)),
            Some(("old".into(), Choice::Tray))
        );
        assert_eq!(p.cancel(), None);
        assert_eq!(
            p.receive(t, 1, Reply::Answer("old".into(), Choice::Quit)),
            None
        );
    }

    #[test]
    fn retrying_native_close_uses_one_probe_and_stale_timers_cannot_resolve() {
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
        assert_eq!(
            p.receive(t + RENDER_TIMEOUT, 5, Reply::Presented("fresh".into())),
            None
        );
        assert_eq!(
            p.receive(
                t + RENDER_TIMEOUT,
                5,
                Reply::Answer("fresh".into(), Choice::Quit)
            ),
            None
        );
        assert_eq!(p.deadline(), Some(t + RENDER_TIMEOUT));
    }
}
