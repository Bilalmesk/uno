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

/// The product's class id, spelled once here.
///
/// The installer carries the same text in one WiX define, which both shortcuts
/// and the LocalServer32 key are built from, and `test/toast_clsid_test.go`
/// fails if the two disagree. The GUID this process registers is parsed from
/// this string rather than written a second time, so there is one value and one
/// check instead of five copies and a length test.
pub const CLSID_TEXT: &str = "7b1f2c40-9d3a-4e6b-a1c2-5f0d8e3b7a91";

/// The class id as the number the GUID is built from.
///
/// The canonical text form is eight, four, four, four and twelve hexadecimal
/// digits. Anything else is not this app's class id, and returning nothing here
/// is better than registering a class object under a value nobody will look for.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn clsid_u128(text: &str) -> Option<u128> {
    let hex: String = text.chars().filter(|c| *c != '-').collect();
    let groups: Vec<usize> = text.split('-').map(str::len).collect();
    if groups != [8, 4, 4, 4, 12] || hex.len() != 32 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    u128::from_str_radix(&hex, 16).ok()
}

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
    // windows 0.62 still has the macro: it lives in windows-implement and
    // windows-core re-exports it, so `#[implement]` keeps working through the
    // same path. What moved is the types the macro and the interface traits
    // name, and that is the whole of this migration on the toast side:
    //
    // - `BOOL` left `Win32::Foundation` for `windows_core` (it is windows-result's
    //   `BOOL(i32)` now), and `IClassFactory_Impl::LockServer` names it there.
    // - `IClassFactory_Impl::CreateInstance` takes `Ref<IUnknown>` instead of
    //   `Option<&IUnknown>`, so the aggregation check asks `is_null()`.
    // - `INotificationActivationCallback_Impl::Activate` did not change shape:
    //   `&PCWSTR`, `&PCWSTR`, `*const NOTIFICATION_USER_INPUT_DATA`, `u32`.
    use windows::Win32::Foundation::CLASS_E_NOAGGREGATION;
    use windows::Win32::System::Com::{
        CoIncrementMTAUsage, CoInitializeEx, CoRegisterClassObject, IClassFactory, IClassFactory_Impl,
        CLSCTX_LOCAL_SERVER, COINIT_MULTITHREADED, REGCLS_MULTIPLEUSE,
    };
    use windows::Win32::UI::Notifications::{
        INotificationActivationCallback, INotificationActivationCallback_Impl, NOTIFICATION_USER_INPUT_DATA,
    };
    use windows_core::{implement, Ref, BOOL, GUID, Interface, IUnknown, PCWSTR};

    pub(super) type Deliver = Arc<dyn Fn(String) + Send + Sync>;

    fn clsid() -> GUID {
        GUID::from_u128(super::clsid_u128(CLSID_TEXT).expect("CLSID_TEXT is a class id"))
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
    pub(super) struct Activator {
        pub(super) deliver: Deliver,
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
    pub(super) struct Factory {
        pub(super) deliver: Deliver,
    }

    impl IClassFactory_Impl for Factory_Impl {
        fn CreateInstance(
            &self,
            outer: Ref<'_, IUnknown>,
            interface: *const GUID,
            object: *mut *mut core::ffi::c_void,
        ) -> windows::core::Result<()> {
            // `Ref` is the new spelling of "an interface pointer that may be
            // null", and this check is the one line in the migration that fails
            // silently if it is got wrong: dropping it compiles, and the class
            // object then accepts aggregation it must refuse. A null `outer` is
            // still the ordinary case; only the way it is asked changed.
            if !outer.is_null() {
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

}

#[cfg(test)]
mod tests {
    use super::*;

    /// The JSON string literal the script passes to the page, as the page will
    /// read it back.
    fn literal_of(script: &str) -> String {
        let after = script.split("window.__unoToastActivated(").nth(1).expect("a call");
        let literal = after.split(");").next().expect("a literal");
        serde_json::from_str::<String>(literal).expect("the literal is a JSON string")
    }

    #[test]
    fn the_script_hands_the_launch_over_once_the_page_can_take_it() {
        let launch = r#"{"peer":"user:2","msg_id":1401,"owner":"7"}"#;
        let script = activation_script(launch);
        assert!(script.contains("window.__unoToastActivated("));
        // The page receives the launch exactly as it was built: the shell does
        // not interpret it and must not alter a byte of it on the way.
        assert_eq!(literal_of(&script), launch);
        assert!(script.contains("setInterval"));
        // It gives up rather than ticking for ever on a page that never loads.
        assert!(script.contains("clearInterval"));
    }

    #[test]
    fn the_class_id_is_parsed_from_the_one_text_that_is_written_down() {
        let parsed = clsid_u128(CLSID_TEXT).expect("the constant is a class id");
        assert_eq!(parsed, 0x7b1f2c40_9d3a_4e6b_a1c2_5f0d8e3b7a91);
        // A GUID that is the right length but not a GUID is not accepted: the
        // length check alone is what would let a wrong id through.
        for wrong in [
            "7b1f2c40-9d3a-4e6b-a1c2-5f0d8e3b7a9",
            "9a1f2c40-9d3a-4e6b-a1c2-5f0d8e3b7a91-extra",
            "7b1f2c40-9d3a-4e6b-a1c2-5f0d8e3b7a9z",
            "7b1f2c40x9d3a-4e6b-a1c2-5f0d8e3b7a91",
            "not a guid at all but the same length!!!!!",
        ] {
            assert_eq!(clsid_u128(wrong), None, "{wrong}");
        }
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

/// The activation path on its own: no toast, no window, no notification centre.
///
/// This is the half a compile cannot check and a screenshot checks only once. A
/// toast click reaches the process through exactly two COM objects built in this
/// module, so both are built here and asked to deliver a launch string: the
/// activator Windows calls, and the factory that produces it on a cold start.
#[cfg(all(test, windows))]
mod activation_tests {
    use super::windows_impl::{Activator, Deliver, Factory};
    use std::sync::{Arc, Mutex};
    use windows::core::{HSTRING, IUnknown, PCWSTR};
    use windows::Win32::System::Com::IClassFactory;
    use windows::Win32::UI::Notifications::INotificationActivationCallback;

    const LAUNCH: &str = r#"{"peer":"user:2","msg_id":1401,"owner":"7"}"#;

    /// A deliver callback that remembers what it was handed.
    fn sink() -> (Deliver, Arc<Mutex<Vec<String>>>) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let into = seen.clone();
        let deliver: Deliver = Arc::new(move |launch| {
            if let Ok(mut held) = into.lock() {
                held.push(launch);
            }
        });
        (deliver, seen)
    }

    /// `Activate` is the method Windows calls on a toast click. Calling it here
    /// exercises the generated vtable, the UTF-16 decode and the hand-off to the
    /// page, which is every line on the toast side a wrong rewrite would break.
    #[test]
    fn the_activator_hands_the_launch_to_the_page() {
        let (deliver, seen) = sink();
        let activator: INotificationActivationCallback = Activator { deliver }.into();
        let args = HSTRING::from(LAUNCH);
        unsafe { activator.Activate(PCWSTR::null(), &PCWSTR(args.as_ptr()), &[]) }
            .expect("Activate returns Ok");
        let delivered = seen.lock().expect("sink");
        assert_eq!(delivered.len(), 1);
        assert_eq!(delivered[0], LAUNCH);
    }

    /// An activation with no launch string is not routed: the page would open
    /// nothing for it, so nothing is delivered.
    #[test]
    fn an_empty_launch_is_not_delivered() {
        let (deliver, seen) = sink();
        let activator: INotificationActivationCallback = Activator { deliver }.into();
        let args = HSTRING::from("");
        unsafe { activator.Activate(PCWSTR::null(), &PCWSTR(args.as_ptr()), &[]) }
            .expect("Activate returns Ok");
        assert!(seen.lock().expect("sink").is_empty());
    }

    /// The factory is what Windows gets on a cold start: it asks for
    /// INotificationActivationCallback and calls Activate on what comes back.
    #[test]
    fn the_factory_builds_an_activator_that_delivers() {
        let (deliver, seen) = sink();
        let factory: IClassFactory = Factory { deliver }.into();
        let activator: INotificationActivationCallback =
            unsafe { factory.CreateInstance(None::<&IUnknown>) }.expect("CreateInstance");
        let args = HSTRING::from(LAUNCH);
        unsafe { activator.Activate(PCWSTR::null(), &PCWSTR(args.as_ptr()), &[]) }
            .expect("Activate returns Ok");
        let delivered = seen.lock().expect("sink");
        assert_eq!(delivered.len(), 1);
        assert_eq!(delivered[0], LAUNCH);
    }

    /// Aggregation is still refused. A rewrite that ignored `outer` would compile
    /// and hand back a class object that lies about its identity.
    #[test]
    fn the_factory_refuses_aggregation() {
        let (deliver, _seen) = sink();
        let factory: IClassFactory = Factory { deliver }.into();
        let (outer_deliver, _outer_seen) = sink();
        let outer: IUnknown = Activator { deliver: outer_deliver }.into();
        let built: windows::core::Result<INotificationActivationCallback> =
            unsafe { factory.CreateInstance(Some(&outer)) };
        assert!(built.is_err());
    }

    /// The registration itself: `CoRegisterClassObject` accepting this product's
    /// CLSID is what lets a cold click start the app at all.
    #[test]
    fn the_class_factory_registers_for_the_product_class_id() {
        let (deliver, _seen) = sink();
        let registered = super::start(move |launch| deliver(launch));
        assert!(registered.is_ok(), "{registered:?}");
    }
}
