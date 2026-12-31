//! TASK-3790: a bot sees and uses this computer, while its user allows it.
//!
//! The server's page only relays a request here and the answer back. The
//! switch, the banner and Stop are this app's own windows showing its own
//! bundled pages, which no server page can reach, and every action is checked
//! against them (`gate`) before and while it runs.

mod always;
mod busy;
mod gate;
mod keys;
mod screen;
#[cfg_attr(windows, path = "watch_windows.rs")]
#[cfg_attr(target_os = "macos", path = "watch_mac.rs")]
#[cfg_attr(not(any(windows, target_os = "macos")), path = "watch_none.rs")]
mod watch;

use enigo::{Axis, Button, Coordinate, Direction, Enigo, Keyboard, Mouse, Settings};
use gate::{Ended, Gate, UserInput};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// Marks this app's own input, so it isn't taken for the user's.
const MARK: i64 = 0x4241_5754;
/// Told of each input; None once input can no longer be seen.
type Seen = Arc<dyn Fn(Option<UserInput>) + Send + Sync>;

const PANEL: &str = "control";
const BANNER: &str = "control-banner";
/// The switch opens this size, then fits what it shows.
const PANEL_SIZE: (f64, f64) = (420.0, 430.0);
const CHOICES_MINUTES: [u64; 3] = [15, 60, 240];
/// The banner opens this size, unseen, then fits what it shows.
const BANNER_SIZE: (f64, f64) = (240.0, 32.0);
/// Between the banner and the top of the screen.
const BANNER_GAP: f64 = 6.0;
/// From the banner's right end to the middle of its Stop.
const STOP_MIDDLE: f64 = 28.0;
/// A banner that just appeared may still move to the middle: too soon for
/// anyone to have aimed at Stop.
const BANNER_FRESH: Duration = Duration::from_millis(400);
/// Between two tries to bring "always" back.
const RETRY: Duration = Duration::from_secs(5);
const LOOK_EVERY: Duration = Duration::from_millis(200);
/// How long to look for the effect of an action, and of "wait".
const SETTLE: Duration = Duration::from_millis(1500);
const WAIT: Duration = Duration::from_secs(8);
/// Characters typed between two checks for Stop.
const TYPE_CHUNK: usize = 8;

#[derive(Default)]
pub struct Control {
    gate: Mutex<Gate>,
    watch: Mutex<Option<watch::Watch>>,
    /// While a bot is at work.
    busy: Mutex<Option<busy::Busy>>,
    /// Where each bot's last screenshot lies on the screen.
    maps: Mutex<HashMap<String, screen::Map>>,
    /// One action at a time.
    acting: Mutex<()>,
    /// Held while switching on or clearing up after a session.
    changing: Mutex<()>,
    /// The avatar window finished loading its page.
    loaded: AtomicBool,
    /// "Always" is saved for the next start.
    kept: AtomicBool,
    /// It was turned off, but erasing that failed so far.
    stuck: AtomicBool,
    /// Something is already bringing "always" back, and what is in its way.
    resuming: AtomicBool,
    problem: Mutex<Option<String>>,
    /// Which banner window counts: a deliberate close raises it first.
    banner: AtomicU64,
    /// Held to show, move or resize the banner, and while a bot's click or
    /// scroll is on its way, so the banner can't come to lie under it.
    still: Mutex<Placed>,
}

#[derive(Default)]
struct Placed {
    /// Where the app last put the banner. Found elsewhere, the user dragged it.
    at: Option<(i32, i32)>,
    /// When it appeared for the bot now about; None while there is none.
    since: Option<Instant>,
}

impl Placed {
    fn dragged(&self, x: i32, y: i32) -> bool {
        self.at.is_some_and(|(px, py)| (px - x).abs() > 2 || (py - y).abs() > 2)
    }

    /// Not seen long enough for Stop, at its right end, to have to stay put.
    fn fresh(&self, now: Instant) -> bool {
        self.since.is_none_or(|t| now.duration_since(t) < BANNER_FRESH)
    }
}

/// The banner's left and top at its new size. Stop is at the right end, which
/// holds still: with no room to grow, the left end leaves the screen instead.
/// A fresh one is brought wholly onto the screen.
fn place(at: (i32, i32), old_width: i32, new: (i32, i32), screen: (i32, i32, i32, i32), fresh: bool) -> (i32, i32) {
    let left = at.0 + old_width - new.0;
    if !fresh {
        return (left, at.1);
    }
    let (x, y, width, height) = screen;
    (left.min(x + width - new.0).max(x), at.1.min(y + height - new.1).max(y))
}

/// For the tray icon.
#[derive(Clone, Debug, PartialEq)]
pub struct Glance {
    pub on: bool,
    /// On, or "always" and only not possible right now.
    pub chosen: bool,
    pub bot: Option<String>,
    pub waiting: bool,
    /// None under "always".
    pub minutes_left: Option<u64>,
}

#[derive(serde::Serialize, Clone)]
pub struct Shown {
    on: bool,
    /// "Always" is chosen, also while it can't be on.
    always: bool,
    bot: Option<String>,
    /// That bot is held up by the user's own mouse or keyboard.
    waiting: bool,
    seconds_left: u64,
    ended: Option<Ended>,
    problem: Option<String>,
    /// Off, but still saved: a restart could bring it back.
    stuck: bool,
    server: Option<String>,
}

#[derive(serde::Deserialize, Debug)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Action {
    Screenshot,
    Wait,
    Click { x: u32, y: u32, button: String, count: u8 },
    Type { text: String },
    Key { text: String },
    Scroll { amount: i32, x: Option<u32>, y: Option<u32> },
}

#[derive(serde::Serialize)]
pub struct Answer {
    status: &'static str,
    computer: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    changed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    image: Option<String>,
}

fn computer() -> String {
    let name = std::env::var("COMPUTERNAME").ok().or_else(|| {
        let out = std::process::Command::new("hostname").output().ok()?;
        String::from_utf8(out.stdout).ok()
    });
    let name = name.unwrap_or_default();
    let name = name.trim().trim_end_matches(".local");
    if name.is_empty() { "this computer".into() } else { name.chars().take(100).collect() }
}

/// The server whose avatar this page is, or None for the app's own pages and
/// any other: signing in can pass through another company's page.
fn avatar_origin(url: &tauri::Url) -> Option<String> {
    (url.scheme() == "https" && url.host_str() != Some("tauri.localhost") && url.path() == "/avatar").then(|| url.origin().ascii_serialization())
}

/// The server whose avatar the window shows.
fn page_origin(app: &AppHandle) -> Option<String> {
    avatar_origin(&app.get_webview_window("avatar")?.url().ok()?)
}

/// As above, but None until it has loaded.
fn loaded_origin(app: &AppHandle) -> Option<String> {
    page_origin(app).filter(|_| app.state::<Control>().loaded.load(Ordering::Relaxed))
}

fn shown(app: &AppHandle) -> Shown {
    // Read first: it asks the main thread, which may be waiting for the gate.
    let server = loaded_origin(app);
    let c = app.state::<Control>();
    let mut g = c.gate.lock().unwrap();
    let now = Instant::now();
    let on = g.origin(now).is_some();
    let waiting = g.waiting(now).is_some();
    let problem = c.problem.lock().unwrap().clone().filter(|_| !on && g.always.is_some());
    Shown {
        on,
        always: g.always.is_some(),
        bot: g.bot(now).or(g.waiting(now)).map(str::to_string),
        waiting,
        seconds_left: g.left(now).map_or(0, |d| d.as_secs()),
        ended: g.ended,
        problem,
        stuck: c.stuck.load(Ordering::SeqCst),
        // The one it was chosen for, wherever the avatar is now.
        server: g.always.clone().or(server),
    }
}

pub fn glance(app: &AppHandle) -> Glance {
    let c = app.state::<Control>();
    let mut g = c.gate.lock().unwrap();
    let now = Instant::now();
    let on = g.origin(now).is_some();
    let waiting = g.waiting(now).is_some();
    Glance { on, chosen: on || g.always.is_some(), bot: g.bot(now).or(g.waiting(now)).map(str::to_string), waiting, minutes_left: minutes_left(&g, now) }
}

fn minutes_left(g: &Gate, now: Instant) -> Option<u64> {
    g.left(now).map(|d| d.as_secs().div_ceil(60))
}

/// Bring the windows, the input watch and the screen in line with the gate.
fn refresh(app: &AppHandle) {
    let c = app.state::<Control>();
    // Held from reading "off" to clearing up, so a late refresh for the last
    // session can't take away the watch of one being switched on.
    let changing = c.changing.lock().unwrap();
    let now = shown(app);
    let mut busy = c.busy.lock().unwrap();
    if now.bot.is_none() || now.waiting {
        busy.take();
    } else if busy.is_none() {
        *busy = Some(busy::Busy::start());
    }
    drop(busy);
    if !now.on || now.waiting {
        // The user may have moved everything a bot had seen.
        c.maps.lock().unwrap().clear();
    }
    for label in [PANEL, BANNER] {
        let _ = app.emit_to(label, "control", now.clone());
    }
    if now.on {
        // Only while a bot is about; the rest of the time the tray icon tells.
        let mut still = c.still.lock().unwrap();
        show_banner(app, &mut still, now.bot.is_some());
        if now.bot.is_none() {
            still.since = None;
        }
    } else {
        c.watch.lock().unwrap().take();
        if let Some(w) = app.get_webview_window(BANNER) {
            c.banner.fetch_add(1, Ordering::SeqCst);
            let _ = w.destroy();
        }
    }
    forget(app);
    drop(changing);
    crate::tray::update(app);
}

/// Once "always" is off, erase it for the next start too. Every Stop does this
/// before anything else, so quitting right after can't leave it behind.
pub fn forget(app: &AppHandle) {
    let c = app.state::<Control>();
    if c.gate.lock().unwrap().always.is_some() || !c.kept.load(Ordering::SeqCst) {
        return;
    }
    let Err(e) = always::forget(app) else {
        c.kept.store(false, Ordering::SeqCst);
        c.stuck.store(false, Ordering::SeqCst);
        crate::diag_line("control: always is off");
        return;
    };
    if c.stuck.swap(true, Ordering::SeqCst) {
        return;
    }
    crate::diag_line(&format!("control: couldn't forget always: {e}"));
    let app = app.clone();
    std::thread::spawn(move || {
        // The user has to know: a restart now could turn it on again.
        let _ = tauri::async_runtime::block_on(control_open(app.clone()));
        while app.state::<Control>().stuck.load(Ordering::SeqCst) {
            std::thread::sleep(RETRY);
            refresh(&app);
        }
    });
}

fn end(app: &AppHandle, why: Ended) {
    app.state::<Control>().gate.lock().unwrap().end(why);
    forget(app);
    crate::diag_line(&format!("control ended: {why:?}"));
    refresh(app);
}

/// The tray's Stop.
pub fn stop(app: &AppHandle) {
    // At once, whatever the clearing up waits for.
    app.state::<Control>().gate.lock().unwrap().end(Ended::Stopped);
    forget(app);
    crate::diag_line("control ended: stopped from the tray");
    refresh_soon(app);
}

pub use always::autostart_chosen;

/// On another thread: callers include the input hook and window events.
fn refresh_soon(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || refresh(&app));
}

/// The avatar window is loading or has loaded a page: control ends when it
/// leaves the avatar it was allowed for, and an open switch shows where it is.
pub fn page_changed(app: &AppHandle, url: &tauri::Url, loaded: bool) {
    let c = app.state::<Control>();
    c.loaded.store(loaded, Ordering::Relaxed);
    c.gate.lock().unwrap().page(avatar_origin(url).as_deref(), Instant::now());
    refresh_soon(app);
    if loaded {
        resume_soon(app, Duration::ZERO);
    }
}

/// The app opens: take up an "always" from an earlier run. It comes on once
/// that server's avatar has loaded.
pub fn start(app: &AppHandle) {
    let Some(origin) = always::kept(app) else { return };
    let c = app.state::<Control>();
    c.kept.store(true, Ordering::SeqCst);
    c.gate.lock().unwrap().always = Some(origin);
}

/// The server "always" should be on for right now but isn't.
fn to_resume(app: &AppHandle) -> Option<(String, u64)> {
    let here = loaded_origin(app)?;
    app.state::<Control>().gate.lock().unwrap().to_resume(&here, Instant::now())
}

/// Bring "always" back, trying until it works or no longer applies.
fn resume_soon(app: &AppHandle, after: Duration) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(after);
        let c = app.state::<Control>();
        // Asked again after letting go, so a page that loads right then counts.
        while to_resume(&app).is_some() && !c.resuming.swap(true, Ordering::SeqCst) {
            while let Some((origin, changes)) = to_resume(&app) {
                let problem = turn_on(&app, &origin, None, Some(changes)).err();
                let news = problem != *c.problem.lock().unwrap();
                *c.problem.lock().unwrap() = problem.clone();
                if let Some(why) = problem {
                    if news {
                        crate::diag_line(&format!("control: always can't come on: {why}"));
                        refresh(&app);
                    }
                    std::thread::sleep(RETRY);
                }
            }
            c.resuming.store(false, Ordering::SeqCst);
        }
    });
}

/// One of the app's own windows, above the avatar.
pub fn window<'a>(app: &'a AppHandle, label: &str, page: &str) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    // On a Mac, the first click would otherwise only bring the app forward:
    // Stop has to work at once.
    let b = WebviewWindowBuilder::new(app, label, WebviewUrl::App(page.into())).resizable(false).maximizable(false).always_on_top(true).accept_first_mouse(true);
    // Every WebView2 window of one app must start with the same arguments.
    #[cfg(windows)]
    let b = match app.config().app.windows.first().and_then(|w| w.additional_browser_args.clone()) {
        Some(args) => b.additional_browser_args(&args),
        None => b,
    };
    b
}

/// The banner's place until the user drags it: the top of the main screen.
fn banner_spot(app: &AppHandle, width: f64) -> Option<tauri::LogicalPosition<f64>> {
    let main = app.primary_monitor().ok().flatten()?;
    let scale = main.scale_factor();
    let left = main.position().x as f64 / scale + (main.size().width as f64 / scale - width) / 2.0;
    Some(tauri::LogicalPosition::new(left, main.work_area().position.y as f64 / scale + BANNER_GAP))
}

/// Give the banner this size. It appears in the middle, or where the user
/// dragged it; after that Stop doesn't move away from a pointer on its way
/// there, as long as it is on a screen at all.
fn settle_banner(app: &AppHandle, w: &WebviewWindow, placed: &mut Placed, size: Option<(u32, u32)>) {
    let (Ok(at), Ok(old)) = (w.outer_position(), w.outer_size()) else { return };
    let new = size.map_or(old, |(width, height)| tauri::PhysicalSize::new(width, height));
    if new != old {
        let _ = w.set_size(new);
    }
    let scale = w.scale_factor().unwrap_or(1.0);
    let stop = (at.x + old.width as i32 - (STOP_MIDDLE * scale) as i32, at.y + old.height as i32 / 2);
    let screens = app.available_monitors().unwrap_or_default();
    let on = screens.iter().find(|m| {
        let (p, s) = (m.position(), m.size());
        (p.x..p.x + s.width as i32).contains(&stop.0) && (p.y..p.y + s.height as i32).contains(&stop.1)
    });
    let dragged = placed.dragged(at.x, at.y);
    let fresh = placed.fresh(Instant::now());
    let Some(on) = on.filter(|_| dragged || !fresh) else {
        if let Some(spot) = banner_spot(app, new.width as f64 / scale) {
            let spot = spot.to_physical::<i32>(scale);
            let _ = w.set_position(spot);
            placed.at = Some((spot.x, spot.y));
        }
        return;
    };
    let screen = (on.position().x, on.position().y, on.size().width as i32, on.size().height as i32);
    let (left, top) = place((at.x, at.y), old.width as i32, (new.width as i32, new.height as i32), screen, fresh);
    if (left, top) != (at.x, at.y) {
        let _ = w.set_position(tauri::PhysicalPosition::new(left, top));
    }
    if !dragged {
        placed.at = Some((left, top));
    }
}

/// Never takes the keyboard from the window in use, as Tauri's own `show` can.
fn show_banner(app: &AppHandle, placed: &mut Placed, on: bool) {
    let Some(w) = app.get_webview_window(BANNER) else { return };
    if w.is_visible().unwrap_or(!on) == on {
        return;
    }
    if on {
        settle_banner(app, &w, placed, None);
        placed.since.get_or_insert_with(Instant::now);
    }
    #[cfg(windows)]
    if let Ok(h) = w.hwnd() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowPos, HWND_TOPMOST, SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW};
        let flags = SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | if on { SWP_SHOWWINDOW } else { SWP_HIDEWINDOW };
        unsafe { SetWindowPos(h.0 as _, HWND_TOPMOST, 0, 0, 0, 0, flags) };
    }
    #[cfg(target_os = "macos")]
    crate::mac::show_quietly(&w, on);
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = if on { w.show() } else { w.hide() };
}

/// Opened with control and kept, unseen while no bot is about.
fn open_banner(app: &AppHandle) -> Result<(), String> {
    let at = banner_spot(app, BANNER_SIZE.0).ok_or("No main display found.")?;
    let c = app.state::<Control>();
    let this = c.banner.fetch_add(1, Ordering::SeqCst) + 1;
    *c.still.lock().unwrap() = Placed::default();
    let banner = window(app, BANNER, "control-banner.html")
        .title("A bot can use this computer")
        .inner_size(BANNER_SIZE.0, BANNER_SIZE.1)
        .position(at.x, at.y)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .visible_on_all_workspaces(true)
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .visible(false)
        .focused(false)
        .focusable(false)
        .build()
        .map_err(|e| e.to_string())?;
    #[cfg(windows)]
    leave_alt_tab(&banner);
    let handle = app.clone();
    banner.on_window_event(move |e| {
        // No banner, no control.
        let c = handle.state::<Control>();
        let why = match e {
            tauri::WindowEvent::CloseRequested { .. } => Ended::Stopped,
            tauri::WindowEvent::Destroyed if c.banner.load(Ordering::SeqCst) == this => Ended::WatchLost,
            _ => return,
        };
        c.gate.lock().unwrap().end(why);
        forget(&handle);
        refresh_soon(&handle);
        resume_soon(&handle, RETRY);
    });
    Ok(())
}

/// It comes and goes with the bots, so it is no window to switch to.
#[cfg(windows)]
fn leave_alt_tab(banner: &WebviewWindow) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetWindowLongW, SetWindowLongW, GWL_EXSTYLE, WS_EX_TOOLWINDOW};
    if let Ok(h) = banner.hwnd() {
        unsafe { SetWindowLongW(h.0 as _, GWL_EXSTYLE, GetWindowLongW(h.0 as _, GWL_EXSTYLE) | WS_EX_TOOLWINDOW as i32) };
    }
}

/// Only this app's own windows may switch it on or read it.
fn own(window: &WebviewWindow) -> Result<(), String> {
    [PANEL, BANNER].contains(&window.label()).then_some(()).ok_or_else(|| "not allowed".into())
}

// ---- the app's own pages ---------------------------------------------------

#[tauri::command]
pub async fn control_shown(window: WebviewWindow) -> Result<Shown, String> {
    own(&window)?;
    Ok(shown(window.app_handle()))
}

/// Switch it on for `server`, the one the user was shown, for a number of
/// minutes or for always. Err says what is in the way.
#[tauri::command]
pub async fn control_start(minutes: Option<u64>, always: Option<bool>, server: String, window: WebviewWindow) -> Result<(), String> {
    own(&window)?;
    let app = window.app_handle().clone();
    let minutes = match (minutes, always.unwrap_or(false)) {
        (Some(m), false) if CHOICES_MINUTES.contains(&m) => Some(m),
        (None, true) => None,
        _ => return Err("bad time".into()),
    };
    turn_on(&app, &server, minutes, None)?;
    // The banner takes over from the switch.
    if let Some(w) = app.get_webview_window(PANEL) {
        let _ = w.destroy();
    }
    Ok(())
}

fn watch_input(app: &AppHandle) -> Result<watch::Watch, String> {
    let handle = app.clone();
    watch::Watch::start(Arc::new(move |input| {
        let c = handle.state::<Control>();
        let news = {
            let mut g = c.gate.lock().unwrap();
            match input {
                Some(input) => g.user_input(input, Instant::now()),
                None => {
                    g.end(Ended::WatchLost);
                    true
                }
            }
        };
        if news {
            forget(&handle);
            refresh_soon(&handle);
        }
        if input.is_none() {
            resume_soon(&handle, RETRY);
        }
    }))
}

/// `minutes` None is "always". `resumes`: the gate's `changes` when it was
/// found to come back by itself; None when the user has just chosen it.
fn turn_on(app: &AppHandle, server: &str, minutes: Option<u64>, resumes: Option<u64>) -> Result<(), String> {
    let app = app.clone();
    let c = app.state::<Control>();
    let by_hand = resumes.is_none();
    // Read before the server, so a page change from here on is noticed below.
    let changes = match resumes {
        Some(changes) => changes,
        None => c.gate.lock().unwrap().changes_by_hand(Instant::now())?,
    };
    let origin = loaded_origin(&app).ok_or("Connect the avatar to your BawtHub first.")?;
    if origin != server {
        refresh(&app);
        return Err("The avatar moved to another BawtHub. Check the address above, then turn it on again.".into());
    }
    #[cfg(target_os = "macos")]
    {
        let missing = watch::missing_permissions(by_hand);
        if !missing.is_empty() {
            return Err(format!(
                "Your Mac hasn't allowed this yet. In System Settings, under Privacy & Security, turn on BawtHub Avatar for {}. Then close and reopen the avatar and switch this on again.",
                missing.join(" and ")
            ));
        }
    }
    let changing = c.changing.lock().unwrap();
    // Stop has to work before anything else does.
    c.watch.lock().unwrap().take();
    let watch = watch_input(&app)?;
    *c.watch.lock().unwrap() = Some(watch);
    let ready = (|| {
        if minutes.is_none() && by_hand {
            c.kept.store(true, Ordering::SeqCst); // also for half of it
            always::keep(&app, &origin)?;
        }
        if app.get_webview_window(BANNER).is_none() {
            open_banner(&app)?;
        }
        Ok(())
    })();
    if let Err(e) = ready {
        drop(changing);
        refresh(&app); // takes away again what had been set up
        return Err(e);
    }
    let lasts = minutes.map(|m| Duration::from_secs(m * 60));
    let until = lasts.map(|l| SystemTime::now() + l);
    let session = c.gate.lock().unwrap().start(changes, origin, lasts, Instant::now());
    drop(changing);
    let Some(session) = session else {
        refresh(&app); // takes the watch and the banner away again
        return Err("Something changed while this was turning on. Check the address above, then turn it on again.".into());
    };
    crate::diag_line(&minutes.map_or("control on for always".into(), |m| format!("control on for {m} min")));
    refresh(&app);
    let mut named = (None, false, None);
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(1));
        let c = app.state::<Control>();
        let mut g = c.gate.lock().unwrap();
        if until.is_some_and(|t| SystemTime::now() >= t) {
            g.expire(session);
        }
        g.origin(Instant::now());
        if !g.is_on(session) {
            drop(g);
            refresh(&app);
            break;
        }
        // The banner goes when the bot does, and the tray tells the time left.
        let now = Instant::now();
        let bot = (g.bot(now).map(str::to_string), g.waiting(now).is_some(), minutes_left(&g, now));
        drop(g);
        if bot != named {
            named = bot;
            refresh(&app);
        }
    });
    Ok(())
}

/// Make the switch as tall as what it shows, so its button is never out of
/// sight (`by` is measured against the size it opened with), or the banner
/// exactly as big as its content, in pixels.
#[tauri::command]
pub async fn control_fit(by: Option<f64>, width: Option<u32>, height: Option<u32>, window: WebviewWindow) -> Result<(), String> {
    match (window.label(), by, width, height) {
        (PANEL, Some(by), None, None) if by.is_finite() => {
            let height = (PANEL_SIZE.1 + by).clamp(150.0, 640.0);
            window.set_size(tauri::LogicalSize::new(PANEL_SIZE.0, height)).map_err(|e| e.to_string())
        }
        (BANNER, None, Some(width), Some(height)) if width <= 4000 && height <= 400 => {
            let app = window.app_handle();
            let c = app.state::<Control>();
            settle_banner(app, &window, &mut c.still.lock().unwrap(), Some((width, height)));
            Ok(())
        }
        _ => Err("not allowed".into()),
    }
}

#[tauri::command]
pub async fn control_stop(window: WebviewWindow) -> Result<(), String> {
    own(&window)?;
    end(window.app_handle(), Ended::Stopped);
    Ok(())
}

// ---- the server's page -----------------------------------------------------

/// Open the switch. The page can show it, not press it.
#[tauri::command]
pub async fn control_open(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(PANEL) {
        let _ = w.unminimize();
        return w.set_focus().map_err(|e| e.to_string());
    }
    window(&app, PANEL, "control.html")
        .title("Let bots use this computer")
        .inner_size(PANEL_SIZE.0, PANEL_SIZE.1)
        .center()
        .build()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[derive(serde::Serialize)]
pub struct Ready {
    computer: String,
    on: bool,
}

/// Whether a request from this page's server could run here now.
#[tauri::command]
pub async fn control_ready(app: AppHandle) -> Ready {
    let page = page_origin(&app);
    let c = app.state::<Control>();
    let on = page.is_some() && c.gate.lock().unwrap().origin(Instant::now()) == page.as_deref();
    Ready { computer: computer(), on }
}

#[tauri::command]
pub async fn control_act(request: String, bot: String, action: Action, app: AppHandle) -> Result<Answer, String> {
    let bot: String = bot.chars().filter(|c| !c.is_control()).take(40).collect();
    tauri::async_runtime::spawn_blocking(move || {
        let done = act(&app, &request, &bot, action);
        refresh(&app);
        done.unwrap_or_else(|message| Answer {
            status: "refused",
            computer: computer(),
            message: Some(message),
            changed: None,
            width: None,
            height: None,
            image: None,
        })
    })
    .await
    .map_err(|e| e.to_string())
}

/// Windows drops an input hook that was once too slow, and tells nobody. Over
/// days that will happen, so each time a bot starts, the watch starts anew.
fn watch_afresh(app: &AppHandle) -> Result<(), String> {
    if !cfg!(windows) {
        return Ok(());
    }
    let c = app.state::<Control>();
    let changing = c.changing.lock().unwrap();
    if c.gate.lock().unwrap().origin(Instant::now()).is_none() {
        return Err("Bot control is off.".into());
    }
    c.watch.lock().unwrap().take();
    match watch_input(app) {
        Ok(watch) => {
            *c.watch.lock().unwrap() = Some(watch);
            Ok(())
        }
        Err(e) => {
            drop(changing);
            end(app, Ended::WatchLost);
            resume_soon(app, RETRY);
            Err(e)
        }
    }
}

/// Wake a sleeping screen, or end a screen saver, as a touch of the mouse does.
fn wake_screen() {
    let Ok(mut input) = input() else { return };
    let dark = busy::screen_dark();
    busy::wake();
    for step in [1, -1] {
        let _ = input.move_mouse(step, 0, Coordinate::Rel);
        std::thread::sleep(Duration::from_millis(60));
    }
    let started = Instant::now();
    while dark && started.elapsed() < Duration::from_secs(5) {
        std::thread::sleep(LOOK_EVERY);
        if !busy::screen_dark() {
            // It takes a moment more to draw.
            std::thread::sleep(Duration::from_secs(1));
            break;
        }
    }
}

/// Where a visible window is, in input coordinates.
fn area(w: &WebviewWindow) -> Option<screen::Area> {
    if !w.is_visible().unwrap_or(false) {
        return None;
    }
    let (at, size) = (w.outer_position().ok()?, w.outer_size().ok()?);
    // Input is in points on a Mac and in pixels on Windows.
    let scale = if cfg!(target_os = "macos") { w.scale_factor().ok()? } else { 1.0 };
    let (left, top) = (at.x as f64 / scale, at.y as f64 / scale);
    Some((left, top, left + size.width as f64 / scale, top + size.height as f64 / scale))
}

/// Held while a bot clicks or scrolls at a point. The banner stays where it is
/// meanwhile, or goes if it lies there: the bot gets what is under it, and
/// can't press Stop by accident.
fn clear_way(app: &AppHandle, x: i32, y: i32) -> ClearWay<'_> {
    let mut still = app.state::<Control>().inner().still.lock().unwrap();
    let at = app.get_webview_window(BANNER).and_then(|w| area(&w));
    let (x, y) = (x as f64, y as f64);
    let hidden = at.is_some_and(|(left, top, right, bottom)| x >= left && x < right && y >= top && y < bottom);
    if hidden {
        show_banner(app, &mut still, false);
    }
    ClearWay { app, hidden, still: Some(still) }
}

struct ClearWay<'a> {
    app: &'a AppHandle,
    hidden: bool,
    still: Option<std::sync::MutexGuard<'a, Placed>>,
}

impl Drop for ClearWay<'_> {
    fn drop(&mut self) {
        // The input has to arrive first.
        std::thread::sleep(Duration::from_millis(80));
        self.still.take();
        if self.hidden {
            refresh(self.app);
        }
    }
}

fn act(app: &AppHandle, request: &str, bot: &str, action: Action) -> Result<Answer, String> {
    let c = app.state::<Control>();
    let _one = c.acting.lock().unwrap_or_else(|e| e.into_inner());
    let origin = page_origin(app).ok_or("Bot control is off.")?;
    let (ticket, wake) = {
        let mut g = c.gate.lock().unwrap();
        // Under "always" nobody may have been here for hours.
        let wake = g.always.is_some() && g.bot(Instant::now()).is_none();
        let ticket = g.begin(&origin, bot, Instant::now())?;
        if !g.take(request) {
            return Err("This request already ran.".into());
        }
        (ticket, wake)
    };
    if wake {
        watch_afresh(app)?;
    }
    refresh(app); // the banner names the bot before anything happens
    let check = || c.gate.lock().unwrap().check(ticket, Instant::now()).map_err(String::from);
    if wake || busy::screen_dark() {
        check()?;
        wake_screen();
    }

    let ours: Vec<_> = app.webview_windows().values().filter_map(area).collect();
    let before = screen::grab()?;
    check()?;
    let at = |x: u32, y: u32| {
        let maps = c.maps.lock().unwrap();
        let map = maps.get(bot).ok_or("Take a screenshot first: positions come from your last one.")?;
        map.point(x, y).ok_or_else(|| format!("{x},{y} is outside the last screenshot, which is {}x{}.", map.shot.0, map.shot.1))
    };
    let look_for = match &action {
        Action::Screenshot => Duration::ZERO,
        Action::Wait => WAIT,
        _ => SETTLE,
    };
    match action {
        Action::Screenshot | Action::Wait => {}
        Action::Click { x, y, button, count } => {
            let (x, y) = at(x, y)?;
            let _clear = clear_way(app, x, y);
            let button = match button.as_str() {
                "right" => Button::Right,
                "middle" => Button::Middle,
                _ => Button::Left,
            };
            let mut input = input()?;
            point(&mut input, x, y)?;
            check()?;
            for _ in 0..count.clamp(1, 3) {
                input.button(button, Direction::Click).map_err(failed)?;
            }
        }
        Action::Scroll { amount, x, y } => {
            let mut input = input()?;
            let to = if let (Some(x), Some(y)) = (x, y) { Some(at(x, y)?) } else { None };
            let _clear = to.or_else(|| input.location().ok()).map(|(x, y)| clear_way(app, x, y));
            if let Some((x, y)) = to {
                point(&mut input, x, y)?;
                check()?;
            }
            input.scroll(amount.clamp(-50, 50), Axis::Vertical).map_err(failed)?;
        }
        Action::Type { text } => {
            let mut input = input()?;
            let text: Vec<char> = text.replace("\r\n", "\n").chars().filter(|c| *c == '\n' || *c == '\t' || !c.is_control()).collect();
            for part in text.chunks(TYPE_CHUNK) {
                check()?;
                input.text(&part.iter().collect::<String>()).map_err(failed)?;
                std::thread::sleep(Duration::from_millis(20));
            }
        }
        Action::Key { text } => {
            let (held, last) = keys::parse(&text)?;
            check()?;
            press(app, held, last)?;
        }
    }

    let started = Instant::now();
    let mut after = if look_for.is_zero() { None } else { Some(screen::grab()?) };
    let mut changed = false;
    while let Some(now) = after.as_ref() {
        check()?;
        changed = now.differs(&before, &ours);
        if changed || started.elapsed() >= look_for {
            break;
        }
        std::thread::sleep(LOOK_EVERY);
        after = Some(screen::grab()?);
    }
    if changed {
        // Let a menu or page finish drawing.
        std::thread::sleep(LOOK_EVERY * 2);
        after = Some(screen::grab()?);
    }
    let (jpeg, map) = after.as_ref().unwrap_or(&before).jpeg()?;
    // Nothing leaves the computer once the user has stopped it.
    check()?;
    c.maps.lock().unwrap().insert(bot.to_string(), map);
    Ok(Answer {
        status: "done",
        computer: computer(),
        message: None,
        changed: (!look_for.is_zero()).then_some(changed),
        width: Some(map.shot.0),
        height: Some(map.shot.1),
        image: Some(base64(&jpeg)),
    })
}

fn base64(data: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(data)
}

fn failed(e: enigo::InputError) -> String {
    format!("The computer refused the input: {e}")
}

/// Releases anything still held when it goes out of scope.
fn input() -> Result<Enigo, String> {
    Enigo::new(&Settings {
        windows_dw_extra_info: Some(MARK as usize),
        event_source_user_data: Some(MARK),
        open_prompt_to_get_permissions: false,
        ..Settings::default()
    })
    .map_err(|e| format!("The computer doesn't allow input: {e}"))
}

fn point(input: &mut Enigo, x: i32, y: i32) -> Result<(), String> {
    input.move_mouse(x, y, Coordinate::Abs).map_err(failed)?;
    // Give the app under the pointer time to notice it, as a hand would.
    std::thread::sleep(Duration::from_millis(60));
    Ok(())
}

/// On the main thread: macOS only reads the keyboard layout there.
fn press(app: &AppHandle, held: Vec<enigo::Key>, last: enigo::Key) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let run = || {
            let mut input = input()?;
            for key in &held {
                input.key(*key, Direction::Press).map_err(failed)?;
            }
            input.key(last, Direction::Click).map_err(failed)?;
            for key in held.iter().rev() {
                input.key(*key, Direction::Release).map_err(failed)?;
            }
            Ok(())
        };
        let _ = tx.send(run());
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(5)).map_err(|_| "The key press didn't finish.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: (i32, i32, i32, i32) = (0, 0, 1920, 1080);

    #[test]
    fn a_banner_is_fresh_only_as_it_appears() {
        let t = Instant::now();
        assert!(Placed::default().fresh(t));
        let p = Placed { at: None, since: Some(t) };
        assert!(p.fresh(t + Duration::from_millis(100)));
        assert!(!p.fresh(t + BANNER_FRESH));
    }

    #[test]
    fn rounding_is_no_drag() {
        let p = Placed { at: Some((900, 6)), since: None };
        assert!(p.dragged(700, 106));
        assert!(!p.dragged(901, 6));
        assert!(!Placed::default().dragged(700, 106));
    }

    #[test]
    fn stop_never_moves_while_the_banner_is_seen() {
        for left in [900, 0, -60, 1800] {
            let (x, y) = place((left, 6), 140, (233, 32), SCREEN, false);
            assert_eq!((x + 233, y), (left + 140, 6));
            assert_eq!(place((x, y), 233, (140, 32), SCREEN, false), (left, 6));
        }
    }

    #[test]
    fn it_appears_wholly_on_the_screen() {
        assert_eq!(place((-93, -5), 233, (233, 32), SCREEN, true), (0, 0));
        assert_eq!(place((1800, 1070), 233, (233, 32), SCREEN, true), (1687, 1048));
    }
}
