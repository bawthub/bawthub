//! While a bot is at work: a ding as it starts, and a screen that stays on.
//! A screen that goes off can lock, and a bot can't see or use a locked one.

/// Held while a bot works. Dropping it gives the screen back to the user's own
/// settings, with their time until it goes off counted from then.
pub struct Busy(#[allow(dead_code)] Option<os::ScreenOn>);

impl Busy {
    pub fn start() -> Busy {
        os::ding();
        let screen = os::ScreenOn::hold();
        if screen.is_none() {
            crate::diag_line("control: couldn't keep the screen on");
        }
        Busy(screen)
    }
}

#[cfg(target_os = "macos")]
mod os {
    use core_foundation::base::TCFType;
    use core_foundation::string::{CFString, CFStringRef};
    use objc2_app_kit::NSSound;
    use objc2_foundation::ns_string;

    const LEVEL_ON: u32 = 255;
    const USER_ACTIVE_LOCAL: u32 = 0;

    #[link(name = "IOKit", kind = "framework")]
    extern "C" {
        fn IOPMAssertionCreateWithName(kind: CFStringRef, level: u32, name: CFStringRef, id: *mut u32) -> i32;
        fn IOPMAssertionRelease(id: u32) -> i32;
        fn IOPMAssertionDeclareUserActivity(name: CFStringRef, kind: u32, id: *mut u32) -> i32;
    }

    fn name() -> CFString {
        CFString::from_static_string("A bot is using this computer")
    }

    pub fn ding() {
        if let Some(sound) = NSSound::soundNamed(ns_string!("Glass")) {
            sound.play();
        }
    }

    pub struct ScreenOn(u32);

    impl ScreenOn {
        pub fn hold() -> Option<ScreenOn> {
            let kind = CFString::from_static_string("PreventUserIdleDisplaySleep");
            let mut id = 0;
            let result = unsafe { IOPMAssertionCreateWithName(kind.as_concrete_TypeRef(), LEVEL_ON, name().as_concrete_TypeRef(), &mut id) };
            (result == 0).then_some(ScreenOn(id))
        }
    }

    impl Drop for ScreenOn {
        fn drop(&mut self) {
            // Without the first, a screen left alone for longer than the user's
            // setting would go off at once. macOS ends it by itself.
            let mut ends_itself = 0;
            unsafe {
                IOPMAssertionDeclareUserActivity(name().as_concrete_TypeRef(), USER_ACTIVE_LOCAL, &mut ends_itself);
                IOPMAssertionRelease(self.0);
            }
        }
    }
}

#[cfg(windows)]
mod os {
    use windows_sys::core::w;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_ALIAS, SND_ASYNC, SND_NODEFAULT};
    use windows_sys::Win32::System::Power::{
        PowerCreateRequest, PowerRequestDisplayRequired, PowerSetRequest, SetThreadExecutionState, ES_DISPLAY_REQUIRED,
    };
    use windows_sys::Win32::System::Threading::{POWER_REQUEST_CONTEXT_SIMPLE_STRING, REASON_CONTEXT, REASON_CONTEXT_0};

    /// Windows' own notification sound, so it follows the user's sound settings.
    pub fn ding() {
        unsafe { PlaySoundW(w!("SystemAsterisk"), std::ptr::null_mut(), SND_ALIAS | SND_ASYNC | SND_NODEFAULT) };
    }

    pub struct ScreenOn(HANDLE);

    // A power request belongs to the process, not to the thread that made it.
    unsafe impl Send for ScreenOn {}

    impl ScreenOn {
        pub fn hold() -> Option<ScreenOn> {
            let why = REASON_CONTEXT {
                Version: 0,
                Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
                Reason: REASON_CONTEXT_0 { SimpleReasonString: w!("A bot is using this computer").cast_mut() },
            };
            unsafe {
                let request = PowerCreateRequest(&why);
                if request.is_null() || request == INVALID_HANDLE_VALUE {
                    return None;
                }
                let held = ScreenOn(request);
                (PowerSetRequest(request, PowerRequestDisplayRequired) != 0).then_some(held)
            }
        }
    }

    impl Drop for ScreenOn {
        fn drop(&mut self) {
            unsafe {
                // Restarts the time until the screen goes off.
                SetThreadExecutionState(ES_DISPLAY_REQUIRED);
                CloseHandle(self.0);
            }
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod os {
    pub fn ding() {}
    pub struct ScreenOn;
    impl ScreenOn {
        pub fn hold() -> Option<ScreenOn> {
            None
        }
    }
}
