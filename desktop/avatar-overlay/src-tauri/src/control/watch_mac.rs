//! The user's own mouse and keyboard, seen through a listen-only event tap, and
//! the two permissions macOS wants before a bot can see or use the Mac.

use super::gate::UserInput;
use super::{Seen, MARK};
use core_foundation::base::TCFType;
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::runloop::{kCFRunLoopDefaultMode, CFRunLoop};
use core_foundation::string::{CFString, CFStringRef};
use core_graphics::event::{
    CGEventTap, CGEventTapLocation, CGEventTapOptions, CGEventTapPlacement, CGEventType, CallbackResult, EventField,
};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::time::Duration;

const KEY_ESC: i64 = 53;

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    static kAXTrustedCheckOptionPrompt: CFStringRef;
    fn AXIsProcessTrustedWithOptions(options: CFDictionaryRef) -> bool;
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
}

/// What macOS hasn't allowed yet. `ask` for it on the way only when the user
/// has just switched bot control on.
pub fn missing_permissions(ask: bool) -> Vec<&'static str> {
    let mut missing = Vec::new();
    unsafe {
        if !CGPreflightScreenCaptureAccess() && !(ask && CGRequestScreenCaptureAccess()) {
            missing.push("Screen Recording");
        }
        let prompt = CFString::wrap_under_get_rule(kAXTrustedCheckOptionPrompt);
        let options = CFDictionary::from_CFType_pairs(&[(prompt, CFBoolean::from(ask))]);
        if !AXIsProcessTrustedWithOptions(options.as_concrete_TypeRef()) {
            missing.push("Accessibility");
        }
    }
    missing
}

pub struct Watch(Arc<AtomicBool>);

impl Watch {
    pub fn start(seen: Seen) -> Result<Watch, String> {
        let stop = Arc::new(AtomicBool::new(false));
        let (ready, started) = mpsc::channel();
        let ended = stop.clone();
        std::thread::spawn(move || {
            use CGEventType::*;
            let lost = Arc::new(AtomicBool::new(false));
            let (tell, gone) = (seen.clone(), lost.clone());
            let ran = CGEventTap::with_enabled(
                CGEventTapLocation::Session,
                CGEventTapPlacement::HeadInsertEventTap,
                CGEventTapOptions::ListenOnly,
                vec![
                    KeyDown, FlagsChanged, LeftMouseDown, RightMouseDown, OtherMouseDown, ScrollWheel, MouseMoved,
                    LeftMouseDragged, RightMouseDragged, OtherMouseDragged,
                ],
                move |_, kind, event| {
                    let own = event.get_integer_value_field(EventField::EVENT_SOURCE_USER_DATA) == MARK;
                    let at = event.location();
                    match kind {
                        TapDisabledByTimeout | TapDisabledByUserInput => gone.store(true, Ordering::SeqCst),
                        MouseMoved | LeftMouseDragged | RightMouseDragged | OtherMouseDragged => tell(Some(if own {
                            UserInput::BotMoved(at.x, at.y)
                        } else {
                            UserInput::Move(at.x, at.y)
                        })),
                        _ if own => {}
                        KeyDown if event.get_integer_value_field(EventField::KEYBOARD_EVENT_KEYCODE) == KEY_ESC => {
                            tell(Some(UserInput::Esc))
                        }
                        _ => tell(Some(UserInput::Press)),
                    }
                    CallbackResult::Keep
                },
                || {
                    let _ = ready.send(());
                    while !ended.load(Ordering::SeqCst) && !lost.load(Ordering::SeqCst) {
                        CFRunLoop::run_in_mode(unsafe { kCFRunLoopDefaultMode }, Duration::from_millis(250), false);
                    }
                },
            );
            if ran.is_ok() && lost.load(Ordering::SeqCst) {
                seen(None);
            }
        });
        // The sender is dropped unsent when macOS refuses the tap.
        started
            .recv_timeout(Duration::from_secs(5))
            .map(|_| Watch(stop))
            .map_err(|_| "macOS wouldn't let the app watch for your Stop keys.".into())
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}
