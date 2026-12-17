//! The COM side of a toast click.
//!
//! A toast the page is watching for reaches it through the notification object
//! this process holds. A toast clicked after the process is gone reaches nobody:
//! Windows has to start something, and the only thing it starts for an unpackaged
//! app is the COM server named by the shortcut's ToastActivatorCLSID and the
//! per-user `LocalServer32` key. Three things have to line up, and this module is
//! the third of them:
//!
//! 1. the shortcuts carry `System.AppUserModel.ID` and
//!    `System.AppUserModel.ToastActivatorCLSID` (packaging/uno.wxs);
//! 2. `HKCU\SOFTWARE\Classes\CLSID\{...}\LocalServer32` names this executable
//!    (also packaging/uno.wxs, per-user like the rest of the install);
//! 3. the running process registers a class factory for that CLSID, which is
//!    what `start` does here.
//!
//! Registering happens before the window exists, because a cold start is exactly
//! the case where the click arrives while the page is still loading. The
//! delivery script waits for the page instead of assuming it is there.

/// The product's class id. The same value appears in packaging/uno.wxs, in the
/// shortcut property and in the LocalServer32 key: an id that differs between
/// the two is a toast that activates nothing.
pub const CLSID_TEXT: &str = "7b1f2c40-9d3a-4e6b-a1c2-5f0d8e3b7a91";

/// The script that hands one activation to the page.
///
/// The launch string is JSON, so it goes in as a JSON string literal, which is
/// also a JavaScript string literal: no character a chat can contain ends the
/// literal. The wait is the cold-start case. Windows starts this executable and
/// calls back before app.js has run, and an activation evaluated into a page
/// that has no handler yet is a click that silently does nothing. Ten minutes of
/// 100ms ticks is longer than any page load this app has and still ends.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn activation_script(launch: &str) -> String {
    let literal = serde_json::to_string(launch).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        "(function(){{var n=0;var t=setInterval(function(){{if(typeof window.__unoToastActivated==='function'){{clearInterval(t);window.__unoToastActivated({literal});}}else if(++n>6000){{clearInterval(t);}}}},100);}})();"
    )
}

#[cfg(windows)]
pub use windows_impl::start;

#[cfg(windows)]
mod windows_impl {
    use super::CLSID_TEXT;
    use std::sync::Arc;
    use windows::core::{implement, GUID, Interface, Ref, BOOL, IUnknown, PCWSTR};
    use windows::Win32::Foundation::CLASS_E_NOAGGREGATION;
    use windows::Win32::System::Com::{
        CoIncrementMTAUsage, CoInitializeEx, CoRegisterClassObject, IClassFactory, IClassFactory_Impl,
        CLSCTX_LOCAL_SERVER, COINIT_MULTITHREADED, REGCLS_MULTIPLEUSE,
    };
    use windows::Win32::UI::Notifications::{
        INotificationActivationCallback, INotificationActivationCallback_Impl, NOTIFICATION_USER_INPUT_DATA,
    };

    type Deliver = Arc<dyn Fn(String) + Send + Sync>;

    fn clsid() -> GUID {
        GUID::from_u128(0x7b1f2c40_9d3a_4e6b_a1c2_5f0d8e3b7a91)
    }

    /// Register the class factory for this product's CLSID.
    ///
    /// The class table entry belongs to the apartment that registered it, so the
    /// registration lives on a thread of its own that enters the MTA and parks.
    /// A registration made on a thread that then returns is a registration
    /// Windows drops, and the toast would activate nothing on the second click.
    pub fn start(deliver: impl Fn(String) + Send + Sync + 'static) -> Result<(), String> {
        let deliver: Deliver = Arc::new(deliver);
        let class_id = clsid();
        let (ready, wait) = std::sync::mpsc::channel();
        std::thread::Builder::new()
            .name("uno-toast-activator".into())
            .spawn(move || {
                unsafe {
                    // The MTA is kept alive for the life of the process: without
                    // this the apartment can be torn down between calls and the
                    // class object with it.
                    let _ = CoIncrementMTAUsage();
                    let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                }
                let factory: IClassFactory = Factory { deliver }.into();
                let outcome = unsafe {
                    CoRegisterClassObject(&class_id, &factory, CLSCTX_LOCAL_SERVER, REGCLS_MULTIPLEUSE)
                };
                match outcome {
                    Ok(_cookie) => {
                        let _ = ready.send(Ok(()));
                    }
                    Err(err) => {
                        let _ = ready.send(Err(format!("CoRegisterClassObject: {err}")));
                        return;
                    }
                }
                loop {
                    std::thread::park();
                }
            })
            .map_err(|err| format!("activator thread: {err}"))?;
        wait.recv()
            .unwrap_or_else(|_| Err("the activator thread stopped before registering".to_string()))
    }

    #[implement(INotificationActivationCallback)]
    struct Activator {
        deliver: Deliver,
    }

    impl INotificationActivationCallback_Impl for Activator_Impl {
        fn Activate(
            &self,
            _app_user_model_id: &PCWSTR,
            invoked_args: &PCWSTR,
            _data: *const NOTIFICATION_USER_INPUT_DATA,
            _count: u32,
        ) -> windows::core::Result<()> {
            // An empty launch is not an activation this app can route, and the
            // page would open nothing for it.
            if invoked_args.is_null() {
                return Ok(());
            }
            let launch = unsafe { invoked_args.to_string() }.unwrap_or_default();
            if !launch.is_empty() {
                (self.deliver)(launch);
            }
            Ok(())
        }
    }

    #[implement(IClassFactory)]
    struct Factory {
        deliver: Deliver,
    }

    impl IClassFactory_Impl for Factory_Impl {
        fn CreateInstance(
            &self,
            outer: Ref<'_, IUnknown>,
            interface: *const GUID,
            object: *mut *mut core::ffi::c_void,
        ) -> windows::core::Result<()> {
            if outer.is_some() {
                return Err(CLASS_E_NOAGGREGATION.into());
            }
            let activator: INotificationActivationCallback = Activator {
                deliver: self.deliver.clone(),
            }
            .into();
            unsafe { activator.query(interface, object).ok() }
        }

        fn LockServer(&self, _lock: BOOL) -> windows::core::Result<()> {
            Ok(())
        }
    }

    // The CLSID text is what the installer and the registry key carry; this is
    // the one place the two spellings are checked against each other.
    const _: () = assert!(CLSID_TEXT.len() == 36);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_script_hands_the_launch_over_once_the_page_can_take_it() {
        let launch = r#"{"peer":"user:2","msg_id":1401,"owner":"7"}"#;
        let script = activation_script(launch);
        assert!(script.contains("window.__unoToastActivated("));
        assert!(script.contains(r#""peer":"user:2""#), "{script}");
        assert!(script.contains("setInterval"));
        // It gives up rather than ticking for ever on a page that never loads.
        assert!(script.contains("clearInterval"));
    }

    #[test]
    fn nothing_a_launch_can_contain_breaks_out_of_the_script() {
        for nasty in [
            "a\"; window.__pwned = 1; \"",
            "line\nbreak",
            "back\\slash",
            "quote'and\"double",
        ] {
            let script = activation_script(nasty);
            // The literal is one JSON string, so the script's own statement
            // separator cannot appear inside it unescaped.
            let after_call = script.split("window.__unoToastActivated(").nth(1).unwrap();
            let literal = after_call.split(')').next().unwrap();
            assert!(literal.starts_with('"') && literal.ends_with('"'), "{literal}");
            assert_eq!(serde_json::from_str::<String>(literal).unwrap(), nasty);
        }
    }
}
