//! Keep the existing NSUserNotificationCenter backend. Its convenience sender
//! creates an inaccessible UUID and stops listening when send returns.
#![allow(deprecated)]
use objc2::{
    define_class, msg_send, rc::Retained, runtime::ProtocolObject, sel, DefinedClass,
    MainThreadOnly,
};
use objc2_app_kit::{
    NSApplicationDidFinishLaunchingNotification, NSApplicationLaunchUserNotificationKey,
};
use objc2_foundation::{
    MainThreadMarker, NSNotification, NSNotificationCenter, NSObject, NSObjectProtocol, NSString,
    NSUserNotification, NSUserNotificationCenter, NSUserNotificationCenterDelegate,
};
use std::cell::OnceCell;

thread_local! {
    // The center has a weak delegate. Keep it alive for the main run loop.
    static DELEGATE: OnceCell<Retained<Delegate>> = const { OnceCell::new() };
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements. AppKit delivers these
    // callbacks on the main thread, with the signatures declared below.
    #[unsafe(super = NSObject)]
    #[thread_kind = MainThreadOnly]
    #[ivars = tauri::AppHandle]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl NSUserNotificationCenterDelegate for Delegate {
        #[unsafe(method(userNotificationCenter:shouldPresentNotification:))]
        fn present(&self, _center: &NSUserNotificationCenter, _note: &NSUserNotification) -> bool {
            true
        }

        #[unsafe(method(userNotificationCenter:didActivateNotification:))]
        fn clicked(&self, center: &NSUserNotificationCenter, note: &NSUserNotification) {
            self.open(note);
            center.removeDeliveredNotification(note);
        }
    }

    impl Delegate {
        #[unsafe(method(weiboDidLaunch:))]
        fn launched(&self, event: &NSNotification) {
            // SAFETY: AppKit exports a process-lifetime launch dictionary key.
            let key = unsafe { NSApplicationLaunchUserNotificationKey };
            if let Some(note) = event.userInfo().and_then(|info| info.objectForKey(key))
                .and_then(|value| value.downcast::<NSUserNotification>().ok()) {
                self.open(&note);
            }
        }
    }
);

impl Delegate {
    fn open(&self, note: &NSUserNotification) {
        if let Some(url) = note.identifier() {
            crate::notification_click::activate(self.ivars(), &url.to_string());
        }
    }
}

pub fn observe_launch(app: tauri::AppHandle) {
    let Some(main) = MainThreadMarker::new() else {
        return;
    };
    // Use the original development identity before creating the default center.
    if tauri::is_dev() {
        let _ = mac_notification_sys::set_application("com.apple.Terminal");
    }
    let this = Delegate::alloc(main).set_ivars(app);
    // SAFETY: NSObject init and the one-argument observer selector above match
    // their ObjC signatures. The observer outlives launch.
    let delegate: Retained<Delegate> = unsafe { msg_send![super(this), init] };
    unsafe {
        NSNotificationCenter::defaultCenter().addObserver_selector_name_object(
            &delegate,
            sel!(weiboDidLaunch:),
            Some(NSApplicationDidFinishLaunchingNotification),
            None,
        );
    }
    DELEGATE.with(|slot| {
        let _ = slot.set(delegate);
    });
}

pub fn enable_foreground_notification_presentation() {
    DELEGATE.with(|slot| {
        if let Some(delegate) = slot.get() {
            // SAFETY: retained for the main run loop above.
            unsafe {
                NSUserNotificationCenter::defaultUserNotificationCenter()
                    .setDelegate(Some(ProtocolObject::from_ref(&**delegate)));
            }
        }
    });
}

pub fn deliver(
    _identifier: &str,
    title: &str,
    body: &str,
    url: Option<&str>,
) -> Result<(), &'static str> {
    let note = NSUserNotification::new();
    note.setHasActionButton(false);
    note.setTitle(Some(&NSString::from_str(title)));
    note.setInformativeText(Some(&NSString::from_str(body)));
    if let Some(url) = url {
        note.setIdentifier(Some(&NSString::from_str(url)));
    }
    NSUserNotificationCenter::defaultUserNotificationCenter().deliverNotification(&note);
    Ok(())
}

#[test]
fn delegate_handles_foreground_presentation_and_both_activation_paths() {
    use objc2::ClassType;
    for method in [
        sel!(userNotificationCenter:shouldPresentNotification:),
        sel!(userNotificationCenter:didActivateNotification:),
        sel!(weiboDidLaunch:),
    ] {
        assert!(Delegate::class().instance_method(method).is_some());
    }
}
