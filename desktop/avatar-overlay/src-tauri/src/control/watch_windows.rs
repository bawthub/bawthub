//! The user's own mouse and keyboard, seen through low-level hooks on a thread
//! with its own message loop. Nothing is blocked or changed. Windows holds each
//! input back until its hook returns, so the hooks only pass it on to another
//! thread. Adapted from Freefall (MIT, see web/third-party.txt).

use super::gate::UserInput;
use super::{Seen, MARK};
use std::sync::mpsc::{self, Sender};
use std::sync::Mutex;
use std::time::Duration;
use windows_sys::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Threading::GetCurrentThreadId;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::VK_ESCAPE;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, DispatchMessageW, GetMessageW, PostThreadMessageW, SetWindowsHookExW, UnhookWindowsHookEx, HC_ACTION,
    KBDLLHOOKSTRUCT, MSG, MSLLHOOKSTRUCT, WH_KEYBOARD_LL, WH_MOUSE_LL, WM_KEYDOWN, WM_LBUTTONUP, WM_MBUTTONUP, WM_MOUSEMOVE,
    WM_QUIT, WM_RBUTTONUP, WM_SYSKEYDOWN, WM_XBUTTONUP,
};

static SINK: Mutex<Option<Sender<Option<UserInput>>>> = Mutex::new(None);

fn tell(input: Option<UserInput>) {
    if let Some(sink) = SINK.lock().ok().as_ref().and_then(|s| s.as_ref()) {
        let _ = sink.send(input);
    }
}

unsafe extern "system" fn keyboard(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 && matches!(wparam as u32, WM_KEYDOWN | WM_SYSKEYDOWN) {
        // For HC_ACTION, lparam points to a KBDLLHOOKSTRUCT.
        let k = &*(lparam as *const KBDLLHOOKSTRUCT);
        if k.dwExtraInfo != MARK as usize {
            tell(Some(if k.vkCode == VK_ESCAPE as u32 { UserInput::Esc } else { UserInput::Press }));
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}

unsafe extern "system" fn mouse(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        // For HC_ACTION, lparam points to an MSLLHOOKSTRUCT.
        let m = &*(lparam as *const MSLLHOOKSTRUCT);
        let (x, y) = (m.pt.x as f64, m.pt.y as f64);
        match (wparam as u32, m.dwExtraInfo == MARK as usize) {
            (WM_MOUSEMOVE, true) => tell(Some(UserInput::BotMoved(x, y))),
            (WM_MOUSEMOVE, false) => tell(Some(UserInput::Move(x, y))),
            (WM_LBUTTONUP | WM_RBUTTONUP | WM_MBUTTONUP | WM_XBUTTONUP, _) | (_, true) => {}
            _ => tell(Some(UserInput::Press)),
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}

pub struct Watch(u32);

impl Watch {
    pub fn start(seen: Seen) -> Result<Watch, String> {
        let (sink, inputs) = mpsc::channel();
        *SINK.lock().map_err(|e| e.to_string())? = Some(sink);
        // Ends when the sink is dropped.
        std::thread::spawn(move || inputs.into_iter().for_each(|input| seen(input)));
        let (ready, started) = mpsc::channel();
        std::thread::spawn(move || unsafe {
            let module = GetModuleHandleW(std::ptr::null());
            let keys = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard), module, 0);
            let pointer = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse), module, 0);
            let ok = !keys.is_null() && !pointer.is_null();
            let _ = ready.send(ok.then(|| GetCurrentThreadId()));
            if ok {
                let mut msg: MSG = std::mem::zeroed();
                loop {
                    match GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) {
                        0 => break,
                        -1 => {
                            tell(None);
                            break;
                        }
                        _ => {
                            DispatchMessageW(&msg);
                        }
                    }
                }
            }
            for hook in [keys, pointer] {
                if !hook.is_null() {
                    UnhookWindowsHookEx(hook);
                }
            }
        });
        match started.recv_timeout(Duration::from_secs(5)) {
            Ok(Some(thread)) => Ok(Watch(thread)),
            _ => Err("Windows wouldn't let the app watch for your Stop keys.".into()),
        }
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        if let Ok(mut s) = SINK.lock() {
            *s = None;
        }
        // Ends that thread's message loop; it removes its own hooks.
        unsafe { PostThreadMessageW(self.0, WM_QUIT, 0, 0) };
    }
}
