//! TASK-3790: a bot sees and uses this computer, while its user allows it.
//!
//! The server's page only relays a request here and the answer back. The
//! switch, the banner and Stop are this app's own windows showing its own
//! bundled pages, which no server page can reach, and every action is checked
//! against them (`gate`) before and while it runs.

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
use std::sync::atomic::{AtomicBool, Ordering};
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
}

#[derive(serde::Serialize, Clone)]
pub struct Shown {
    on: bool,
    bot: Option<String>,
    seconds_left: u64,
    ended: Option<Ended>,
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
    Shown {
        on,
        bot: g.bot(now).map(str::to_string),
        seconds_left: g.left(now).map_or(0, |d| d.as_secs()),
        ended: g.ended,
        server,
    }
}

/// Bring the windows, the input watch and the screen in line with the gate.
fn refresh(app: &AppHandle) {
    let c = app.state::<Control>();
    // Held from reading "off" to clearing up, so a late refresh for the last
    // session can't take away the watch of one being switched on.
    let changing = c.changing.lock().unwrap();
    let now = shown(app);
    let mut busy = c.busy.lock().unwrap();
    if now.bot.is_none() {
        busy.take();
    } else if busy.is_none() {
        *busy = Some(busy::Busy::start());
    }
    drop(busy);
    if !now.on {
        c.watch.lock().unwrap().take();
        c.maps.lock().unwrap().clear();
        if let Some(w) = app.get_webview_window(BANNER) {
            let _ = w.destroy();
        }
    }
    drop(changing);
    for label in [PANEL, BANNER] {
        let _ = app.emit_to(label, "control", now.clone());
    }
}

fn end(app: &AppHandle, why: Ended) {
    app.state::<Control>().gate.lock().unwrap().end(why);
    crate::diag_line(&format!("control ended: {why:?}"));
    refresh(app);
}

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
}

fn window<'a>(app: &'a AppHandle, label: &str, page: &str) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    // On a Mac, the first click would otherwise only bring the app forward:
    // Stop has to work at once.
    let b = WebviewWindowBuilder::new(app, label, WebviewUrl::App(page.into())).resizable(false).always_on_top(true).accept_first_mouse(true);
    // Every WebView2 window of one app must start with the same arguments.
    #[cfg(windows)]
    let b = match app.config().app.windows.first().and_then(|w| w.additional_browser_args.clone()) {
        Some(args) => b.additional_browser_args(&args),
        None => b,
    };
    b
}

fn open_banner(app: &AppHandle) -> Result<(), String> {
    const WIDTH: f64 = 460.0;
    let main = app.primary_monitor().ok().flatten().ok_or("No main display found.")?;
    let scale = main.scale_factor();
    let left = main.position().x as f64 / scale + (main.size().width as f64 / scale - WIDTH) / 2.0;
    let top = main.work_area().position.y as f64 / scale;
    let banner = window(app, BANNER, "control-banner.html")
        .title("A bot can use this computer")
        .inner_size(WIDTH, 40.0)
        .position(left, top)
        .decorations(false)
        .skip_taskbar(true)
        .focused(false)
        .build()
        .map_err(|e| e.to_string())?;
    let handle = app.clone();
    banner.on_window_event(move |e| {
        // No banner, no control.
        if matches!(e, tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed) {
            handle.state::<Control>().gate.lock().unwrap().end(Ended::Stopped);
            refresh_soon(&handle);
        }
    });
    Ok(())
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

/// Switch it on for `server`, the one the user was shown. Err says what is in
/// the way.
#[tauri::command]
pub async fn control_start(minutes: u64, server: String, window: WebviewWindow) -> Result<(), String> {
    own(&window)?;
    let app = window.app_handle().clone();
    if !CHOICES_MINUTES.contains(&minutes) {
        return Err("bad time".into());
    }
    let c = app.state::<Control>();
    // Read before the server, so a page change from here on is noticed below.
    let changes = c.gate.lock().unwrap().changes();
    let origin = loaded_origin(&app).ok_or("Connect the avatar to your BawtHub first.")?;
    if origin != server {
        refresh(&app);
        return Err("The avatar moved to another BawtHub. Check the address above, then turn it on again.".into());
    }
    #[cfg(target_os = "macos")]
    {
        let missing = watch::ask_permissions();
        if !missing.is_empty() {
            return Err(format!(
                "Your Mac hasn't allowed this yet. In System Settings, under Privacy & Security, turn on BawtHub Avatar for {}. Then close and reopen the avatar and switch this on again.",
                missing.join(" and ")
            ));
        }
    }
    let handle = app.clone();
    let seen: Seen = Arc::new(move |input| {
        let c = handle.state::<Control>();
        let ended = {
            let mut g = c.gate.lock().unwrap();
            match input {
                Some(input) => g.user_input(input, Instant::now()),
                None => {
                    g.end(Ended::WatchLost);
                    true
                }
            }
        };
        if ended {
            refresh_soon(&handle);
        }
    });
    let changing = c.changing.lock().unwrap();
    // Stop has to work before anything else does.
    c.watch.lock().unwrap().take();
    let watch = watch::Watch::start(seen)?;
    *c.watch.lock().unwrap() = Some(watch);
    if app.get_webview_window(BANNER).is_none() {
        if let Err(e) = open_banner(&app) {
            c.watch.lock().unwrap().take();
            return Err(e);
        }
    }
    let lasts = Duration::from_secs(minutes * 60);
    let until = SystemTime::now() + lasts;
    let session = c.gate.lock().unwrap().start(changes, origin, lasts, Instant::now());
    drop(changing);
    let Some(session) = session else {
        refresh(&app); // takes the watch and the banner away again
        return Err("Something changed while this was turning on. Check the address above, then turn it on again.".into());
    };
    crate::diag_line(&format!("control on for {minutes} min"));
    refresh(&app);
    // The banner takes over from the switch.
    if let Some(w) = app.get_webview_window(PANEL) {
        let _ = w.destroy();
    }
    let mut named = None;
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(1));
        let c = app.state::<Control>();
        let mut g = c.gate.lock().unwrap();
        if SystemTime::now() >= until {
            g.expire(session);
        }
        g.origin(Instant::now());
        if !g.is_on(session) {
            drop(g);
            refresh(&app);
            break;
        }
        // The banner stops naming a bot that has gone quiet.
        let bot = g.bot(Instant::now()).map(str::to_string);
        drop(g);
        if bot != named {
            named = bot;
            refresh(&app);
        }
    });
    Ok(())
}

/// Make the switch as tall as what it shows, so its button is never out of
/// sight. `by` is measured against the size it opened with.
#[tauri::command]
pub async fn control_fit(by: f64, window: WebviewWindow) -> Result<(), String> {
    if window.label() != PANEL || !by.is_finite() {
        return Err("not allowed".into());
    }
    let height = (PANEL_SIZE.1 + by).clamp(150.0, 640.0);
    window.set_size(tauri::LogicalSize::new(PANEL_SIZE.0, height)).map_err(|e| e.to_string())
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

fn act(app: &AppHandle, request: &str, bot: &str, action: Action) -> Result<Answer, String> {
    let c = app.state::<Control>();
    let _one = c.acting.lock().unwrap_or_else(|e| e.into_inner());
    let origin = page_origin(app).ok_or("Bot control is off.")?;
    let ticket = {
        let mut g = c.gate.lock().unwrap();
        let ticket = g.begin(&origin, bot, Instant::now())?;
        if !g.take(request) {
            return Err("This request already ran.".into());
        }
        ticket
    };
    refresh(app); // the banner names the bot before anything happens
    let check = || c.gate.lock().unwrap().check(ticket, Instant::now()).map_err(String::from);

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
            if let (Some(x), Some(y)) = (x, y) {
                let (x, y) = at(x, y)?;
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
        changed = now.differs(&before);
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
