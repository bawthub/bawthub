//! TASK-3949: what the avatar window needs on macOS that Tauri leaves out.
//! AppKit objects are only touched on the main thread; `on_main` gets there.

use block2::Block;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Imp, NSObjectProtocol, ProtocolObject, Sel};
use objc2::{sel, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{NSAlert, NSAlertFirstButtonReturn, NSEvent, NSTextField, NSWindow};
use objc2_foundation::{ns_string, NSActivityOptions, NSPoint, NSProcessInfo, NSRect, NSSize, NSString};
use objc2_web_kit::WKWebView;
use std::sync::mpsc;
use std::time::Duration;
use tauri::WebviewWindow;

const MIN_SIZE: f64 = 160.0;

fn on_main<T: Send + 'static>(win: &WebviewWindow, f: impl FnOnce(&NSWindow) -> T + Send + 'static) -> Option<T> {
    let (tx, rx) = mpsc::channel();
    let w = win.clone();
    win.run_on_main_thread(move || {
        if let Ok(p) = w.ns_window() {
            // The window outlives this call: `w` holds it, on its own thread.
            let _ = tx.send(f(unsafe { &*p.cast::<NSWindow>() }));
        }
    })
    .ok()?;
    rx.recv_timeout(Duration::from_secs(5)).ok()
}

/// Show it above the others or hide it, without making it the one in use.
pub fn show_quietly(win: &WebviewWindow, on: bool) {
    on_main(win, move |w| if on { w.orderFrontRegardless() } else { w.orderOut(None) });
}

fn button_held() -> bool {
    NSEvent::pressedMouseButtons() & 1 == 1
}

/// The cursor from the window's top left, and the window's size. Both come
/// from AppKit in points on one shared desktop, so Retina and displays of
/// different scales need no conversion. None while a button is held: a drag
/// or resize that outruns the window must not make it let go.
pub fn cursor_in_window(win: &WebviewWindow) -> Option<(i32, i32, u32, u32)> {
    on_main(win, |w| {
        if button_held() {
            return None;
        }
        let (at, f) = (NSEvent::mouseLocation(), w.frame());
        let x = at.x - f.origin.x;
        let y = f.origin.y + f.size.height - at.y;
        Some((x.floor() as i32, y.floor() as i32, f.size.width as u32, f.size.height as u32))
    })?
}

/// Resize from the bottom right corner until the button is released; Tauri's
/// own resize dragging doesn't exist on macOS.
pub fn resize(win: WebviewWindow) {
    std::thread::spawn(move || {
        let Some((from, start)) = on_main(&win, |w| (NSEvent::mouseLocation(), w.frame())) else { return };
        while on_main(&win, move |w| {
            if !button_held() {
                return false;
            }
            let at = NSEvent::mouseLocation();
            let width = (start.size.width + at.x - from.x).max(MIN_SIZE);
            let height = (start.size.height + from.y - at.y).max(MIN_SIZE);
            let top = start.origin.y + start.size.height;
            let frame = NSRect::new(NSPoint::new(start.origin.x, top - height), NSSize::new(width, height));
            w.setFrame_display(frame, true);
            true
        }) == Some(true)
        {
            std::thread::sleep(Duration::from_millis(16));
        }
    });
}

/// Hidden, the app has only its icon in the menu bar, and macOS must not slow
/// it down as one nobody is using.
pub fn run_hidden(app: &tauri::AppHandle, hidden: bool) {
    thread_local! {
        static AWAKE: std::cell::RefCell<Option<Retained<ProtocolObject<dyn NSObjectProtocol>>>> = const { std::cell::RefCell::new(None) };
    }
    let policy = if hidden { tauri::ActivationPolicy::Accessory } else { tauri::ActivationPolicy::Regular };
    let _ = app.set_activation_policy(policy);
    AWAKE.with_borrow_mut(|awake| {
        let info = NSProcessInfo::processInfo();
        if hidden && awake.is_none() {
            let why = ns_string!("Passes on what bots ask of this computer");
            *awake = Some(info.beginActivityWithOptions_reason(NSActivityOptions::UserInitiatedAllowingIdleSystemSleep, why));
        } else if !hidden {
            if let Some(token) = awake.take() {
                unsafe { info.endActivity(&token) };
            }
        }
    });
}

/// The web view shows nothing for a page's alert, confirm and prompt unless
/// its delegate does (alert is silent, confirm says no, prompt says nothing),
/// so give the delegate those three.
pub fn add_dialogs(win: &WebviewWindow) {
    let _ = win.with_webview(|view| unsafe {
        let view = &*view.inner().cast::<WKWebView>();
        let Some(delegate) = view.UIDelegate() else { return };
        let object: &AnyObject = (*delegate).as_ref();
        let class = object.class() as *const _ as *mut _;
        let add = |name: Sel, imp: Imp, types: &std::ffi::CStr| {
            objc2::ffi::class_addMethod(class, name, imp, types.as_ptr());
        };
        add(
            sel!(webView:runJavaScriptAlertPanelWithMessage:initiatedByFrame:completionHandler:),
            std::mem::transmute::<AlertFn, Imp>(alert),
            c"v@:@@@@?",
        );
        add(
            sel!(webView:runJavaScriptConfirmPanelWithMessage:initiatedByFrame:completionHandler:),
            std::mem::transmute::<ConfirmFn, Imp>(confirm),
            c"v@:@@@@?",
        );
        add(
            sel!(webView:runJavaScriptTextInputPanelWithPrompt:defaultText:initiatedByFrame:completionHandler:),
            std::mem::transmute::<PromptFn, Imp>(prompt),
            c"v@:@@@@@?",
        );
        // The view notes what its delegate can do when it is set.
        view.setUIDelegate(None);
        view.setUIDelegate(Some(&delegate));
    });
}

type AlertFn = unsafe extern "C-unwind" fn(&AnyObject, Sel, &AnyObject, &NSString, &AnyObject, &Block<dyn Fn()>);
type ConfirmFn = unsafe extern "C-unwind" fn(&AnyObject, Sel, &AnyObject, &NSString, &AnyObject, &Block<dyn Fn(objc2::runtime::Bool)>);
type PromptFn =
    unsafe extern "C-unwind" fn(&AnyObject, Sel, &AnyObject, &NSString, Option<&NSString>, &AnyObject, &Block<dyn Fn(*mut NSString)>);

/// Show `message`; with `text`, a field to type in. The field's text when OK
/// was chosen, otherwise None.
fn ask(message: &NSString, cancel: bool, text: Option<&NSString>) -> Option<Retained<NSString>> {
    let mtm = MainThreadMarker::new()?;
    let panel = NSAlert::new(mtm);
    panel.setMessageText(message);
    panel.addButtonWithTitle(&NSString::from_str("OK"));
    if cancel {
        panel.addButtonWithTitle(&NSString::from_str("Cancel"));
    }
    let field = text.map(|t| {
        let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(260.0, 24.0));
        let field = NSTextField::initWithFrame(NSTextField::alloc(mtm), frame);
        field.setStringValue(t);
        panel.setAccessoryView(Some(&field));
        panel.window().setInitialFirstResponder(Some(&field));
        field
    });
    let ok = panel.runModal() == NSAlertFirstButtonReturn;
    ok.then(|| field.map(|f| f.stringValue()).unwrap_or_default())
}

unsafe extern "C-unwind" fn alert(_: &AnyObject, _: Sel, _: &AnyObject, message: &NSString, _: &AnyObject, done: &Block<dyn Fn()>) {
    ask(message, false, None);
    done.call(());
}

unsafe extern "C-unwind" fn confirm(
    _: &AnyObject, _: Sel, _: &AnyObject, message: &NSString, _: &AnyObject, done: &Block<dyn Fn(objc2::runtime::Bool)>,
) {
    done.call((ask(message, true, None).is_some().into(),));
}

unsafe extern "C-unwind" fn prompt(
    _: &AnyObject, _: Sel, _: &AnyObject, message: &NSString, text: Option<&NSString>, _: &AnyObject, done: &Block<dyn Fn(*mut NSString)>,
) {
    let empty = NSString::new();
    let answer = ask(message, true, Some(text.unwrap_or(&empty)));
    done.call((answer.as_ref().map_or(std::ptr::null_mut(), |a| Retained::as_ptr(a).cast_mut()),));
}
