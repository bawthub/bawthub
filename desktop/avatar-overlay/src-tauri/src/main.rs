// BawtHub avatar window: transparent, undecorated, showing the server's /avatar
// page in desktop mode, always on top once the avatar is drawn.
// The page reports a coarse alpha mask of what it drew; a cursor poller makes
// the window ignore the mouse wherever that mask is empty, so clicks and
// scrolling fall through to the app behind.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod about;
mod autostart;
mod control;
#[cfg(target_os = "macos")]
mod mac;
mod page;
mod place;
mod signin;
mod tray;
mod updates;

use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{Manager, State};

#[derive(Default)]
struct Mask {
    cols: usize,
    rows: usize,
    bits: Vec<u8>, // 1 = opaque cell
}

type Shared = Arc<Mutex<Mask>>;

#[tauri::command]
fn set_mask(cols: usize, rows: usize, bits: Vec<u8>, state: State<'_, Shared>, page: State<'_, page::Shared>) {
    if let Ok(mut p) = page.lock() {
        p.drawn(cols > 0 && rows > 0);
    }
    if let Ok(mut m) = state.lock() {
        *m = Mask { cols, rows, bits };
    }
}

/// TASK-3635: a small diagnostics log (avatar.log in the app's log folder,
/// trimmed at 1 MB) so a glitch nobody can reproduce leaves a trail.
static LOG_PATH: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

fn diag_line(msg: &str) {
    use std::io::Write;
    let Some(path) = LOG_PATH.get() else { return };
    if std::fs::metadata(path).map(|m| m.len() > 1_000_000).unwrap_or(false) {
        let _ = std::fs::rename(path, path.with_extension("log.1"));
    }
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{ts} {msg}");
    }
}

/// The page reports drag/resize outcomes here (text only, capped).
#[tauri::command]
fn diag(msg: String) {
    let msg: String = msg.chars().take(300).filter(|c| !c.is_control()).collect();
    diag_line(&format!("page: {msg}"));
}

#[tauri::command]
fn start_drag(window: tauri::WebviewWindow) {
    let r = window.start_dragging();
    diag_line(&format!("start_drag (fallback) -> {r:?}"));
}

/// The page's fallback where Tauri can't resize by dragging (macOS).
#[tauri::command]
fn start_resize(window: tauri::WebviewWindow) {
    diag_line("start_resize (fallback)");
    #[cfg(target_os = "macos")]
    mac::resize(window);
    #[cfg(not(target_os = "macos"))]
    let _ = window;
}

/// Servers this install has used, most recent first; the first is opened at
/// start. Kept in the app's config folder as servers.json.
#[derive(Default, serde::Serialize, serde::Deserialize)]
struct Servers {
    recent: Vec<String>,
}

const MAX_SERVERS: usize = 6;
const BAD_ADDRESS: &str = "Enter an https address, like bawthub.example.com";

fn servers_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("servers.json"))
}

fn load_servers(app: &tauri::AppHandle) -> Servers {
    servers_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

/// The server being used: the one opened last.
fn current_server(app: &tauri::AppHandle<impl tauri::Runtime>) -> Option<String> {
    app.state::<Current>().lock().ok()?.clone()
}

type Current = Mutex<Option<String>>;

fn open_avatar(window: &tauri::WebviewWindow, origin: &str) -> Result<(), String> {
    let target = tauri::Url::parse(&format!("{origin}/avatar?desktop=1")).map_err(|e| e.to_string())?;
    window.navigate(target).map_err(|e| e.to_string())
}

/// An https origin (scheme + host[:port]), or None.
fn clean_origin(raw: &str) -> Option<String> {
    let raw = raw.trim();
    let with_scheme = if raw.contains("://") { raw.to_string() } else { format!("https://{raw}") };
    let url = tauri::Url::parse(&with_scheme).ok()?;
    if url.scheme() != "https" || url.host_str().is_none() {
        return None;
    }
    Some(url.origin().ascii_serialization())
}

#[tauri::command]
fn get_servers(app: tauri::AppHandle) -> Vec<String> {
    load_servers(&app).recent
}

/// Whether anything answers at this address, for the first-run page: a typo
/// is caught there instead of leaving the window on a browser error.
#[tauri::command]
async fn server_answers(url: String) -> Result<bool, String> {
    use std::net::{TcpStream, ToSocketAddrs};
    let origin = clean_origin(&url).ok_or(BAD_ADDRESS)?;
    let url = tauri::Url::parse(&origin).map_err(|e| e.to_string())?;
    let host = url.host_str().unwrap_or_default().trim_matches(['[', ']']).to_string();
    let port = url.port_or_known_default().unwrap_or(443);
    tauri::async_runtime::spawn_blocking(move || {
        (host.as_str(), port)
            .to_socket_addrs()
            .map(|mut all| all.any(|a| TcpStream::connect_timeout(&a, Duration::from_secs(4)).is_ok()))
            .unwrap_or(false)
    })
    .await
    .map_err(|e| e.to_string())
}

/// Switch the window to another BawtHub server and remember it.
#[tauri::command]
fn set_server(url: String, app: tauri::AppHandle, window: tauri::WebviewWindow) -> Result<(), String> {
    let origin = clean_origin(&url).ok_or(BAD_ADDRESS)?;
    let mut s = load_servers(&app);
    s.recent.retain(|u| u != &origin);
    s.recent.insert(0, origin.clone());
    s.recent.truncate(MAX_SERVERS);
    if let Some(p) = servers_path(&app) {
        if let Some(dir) = p.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(p, serde_json::to_string(&s).unwrap_or_default());
    }
    if let Ok(mut c) = app.state::<Current>().lock() {
        *c = Some(origin.clone());
    }
    signin::cancel();
    tray::update(&app);
    open_avatar(&window, &origin)
}

/// Open this server's chat for a bot in the default browser. Only the
/// window's own server, so a page can't send the browser elsewhere.
#[tauri::command]
fn open_chat(bot: String, window: tauri::WebviewWindow) -> Result<(), String> {
    let ok = !bot.is_empty() && bot.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !ok {
        return Err("bad bot".into());
    }
    let here = window.url().map_err(|e| e.to_string())?;
    if here.scheme() != "https" {
        return Err("not an https server".into());
    }
    open_in_browser(&format!("{}/chat/{bot}", here.origin().ascii_serialization()))
}

fn open_in_browser(url: &str) -> Result<(), String> {
    #[cfg(windows)]
    let mut cmd = std::process::Command::new("rundll32");
    #[cfg(windows)]
    cmd.args(["url.dll,FileProtocolHandler", url]);
    #[cfg(target_os = "macos")]
    let mut cmd = std::process::Command::new("open");
    #[cfg(target_os = "macos")]
    cmd.arg(&url);
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = std::process::Command::new("xdg-open");
    #[cfg(all(unix, not(target_os = "macos")))]
    cmd.arg(&url);
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
fn quit(app: tauri::AppHandle) {
    app.exit(0);
}

/// The cursor from the window's top left, and the window's size, in one unit.
#[cfg(windows)]
fn cursor_in_window(win: &tauri::WebviewWindow) -> Option<(i32, i32, u32, u32)> {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;
    let mut p = POINT { x: 0, y: 0 };
    if unsafe { GetCursorPos(&mut p) } == 0 {
        return None;
    }
    let (pos, size) = (win.outer_position().ok()?, win.outer_size().ok()?);
    Some((p.x - pos.x, p.y - pos.y, size.width, size.height))
}

#[cfg(target_os = "macos")]
use mac::cursor_in_window;

#[cfg(not(any(windows, target_os = "macos")))]
fn cursor_in_window(_win: &tauri::WebviewWindow) -> Option<(i32, i32, u32, u32)> {
    None
}

fn main() {
    let mask: Shared = Arc::new(Mutex::new(Mask::default()));
    let builder = tauri::Builder::default();
    // Opening the app again brings back a hidden avatar. macOS does this by
    // itself (Reopen, below). Has to be the first plugin.
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| tray::show(app)));
    builder
        // By default the window library reads the keyboard itself while one of
        // our windows is in front, and Windows then skips control's key hook:
        // Esc would not stop a bot.
        .device_event_filter(tauri::DeviceEventFilter::Always)
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(page::watch())
        .manage(mask.clone())
        .manage(page::Shared::default())
        .manage(Current::default())
        .manage(updates::Updates::default())
        .manage(control::Control::default())
        .manage(tray::Hidden::default())
        .invoke_handler(tauri::generate_handler![
            set_mask,
            diag,
            start_drag,
            start_resize,
            quit,
            get_servers,
            server_answers,
            set_server,
            open_chat,
            tray::hide_avatar,
            tray::avatar_hidden,
            page::needs_frame,
            page::needs_user,
            page::sign_in_here,
            signin::can_browser_sign_in,
            signin::browser_sign_in,
            updates::update_status,
            updates::check_update,
            updates::set_update_check,
            updates::skip_update,
            updates::install_update,
            about::about_shown,
            about::about_server_version,
            about::about_notes,
            control::control_ready,
            control::control_open,
            control::control_act,
            control::control_shown,
            control::control_start,
            control::control_stop,
            control::control_fit
        ])
        .on_page_load({
            let mask = mask.clone();
            move |webview, payload| {
                if webview.label() != "avatar" {
                    return;
                }
                let started = payload.event() == tauri::webview::PageLoadEvent::Started;
                control::page_changed(webview.app_handle(), payload.url(), !started);
                if !started {
                    return;
                }
                let server = current_server(webview.app_handle());
                if let Ok(mut p) = webview.state::<page::Shared>().lock() {
                    p.started(payload.url(), server.as_deref());
                }
                // A new page has drawn nothing yet: forget the old avatar's
                // mask until this page reports its own.
                if let Ok(mut m) = mask.lock() {
                    *m = Mask::default();
                }
            }
        })
        .setup(move |app| {
            // TASK-3635: diagnostics log.
            if let Ok(dir) = app.path().app_log_dir() {
                let _ = std::fs::create_dir_all(&dir);
                let _ = LOG_PATH.set(dir.join("avatar.log"));
            }
            diag_line(&format!("start v{}", app.package_info().version));
            updates::start(app.handle());
            // Known before the page asks for it.
            if let Ok(mut c) = app.state::<Current>().lock() {
                *c = load_servers(app.handle()).recent.first().cloned();
            }
            autostart::start(app.handle());
            control::start(app.handle());
            let win = app.get_webview_window("avatar").expect("avatar window");
            #[cfg(target_os = "macos")]
            mac::add_dialogs(&win);
            if let Ok(mut p) = app.state::<page::Shared>().lock() {
                p.set_home(win.url().ok());
            }
            // The title bar's close button does what the avatar's ✕ does.
            let handle = app.handle().clone();
            win.on_window_event(move |e| {
                if let tauri::WindowEvent::CloseRequested { api, .. } = e {
                    api.prevent_close();
                    tray::close(&handle);
                }
            });
            let mut place = place::Keeper::restore(&win);
            tray::start(app.handle());
            let mask = mask.clone();
            std::thread::spawn(move || {
                let mut ignoring: Option<bool> = None;
                let mut framed = false;
                let mut floating = false;
                let mut asking = false;
                loop {
                    std::thread::sleep(Duration::from_millis(16));
                    let (needs_user, failed) = win.state::<page::Shared>().lock().map_or((false, false), |mut p| (p.needs_user(), p.failed()));
                    if let (true, Some(server)) = (failed, current_server(win.app_handle())) {
                        diag_line("the avatar page didn't come up: opening it again");
                        let _ = open_avatar(&win, &server);
                    }
                    let asks = needs_user && !std::mem::replace(&mut asking, needs_user);
                    if tray::is_hidden(win.app_handle()) {
                        if asks {
                            diag_line("shown: it needs the user");
                            tray::show_once(win.app_handle());
                        }
                        if ignoring.take() == Some(false) {
                            let _ = win.eval("window.__setHover && window.__setHover(false)");
                        }
                        std::thread::sleep(Duration::from_millis(200));
                        continue;
                    }
                    let (want_frame, want_float) =
                        win.state::<page::Shared>().lock().map(|p| (p.wants_frame(), p.floats())).unwrap_or((framed, floating));
                    if want_float != floating {
                        floating = want_float;
                        let r = win.set_always_on_top(floating);
                        diag_line(&format!("floating={floating} -> {r:?}"));
                        // The page has only now drawn the avatar (or stopped):
                        // tell it again whether the cursor is over it.
                        ignoring = None;
                    }
                    if want_frame != framed {
                        framed = want_frame;
                        let r = win.set_decorations(framed);
                        // Changing the frame takes the keyboard from the page.
                        let _ = AsRef::<tauri::Webview>::as_ref(&win).set_focus();
                        diag_line(&format!("frame={framed} -> {r:?}"));
                    }
                    place.look(&win, framed);
                    let Some((lx, ly, width, height)) = cursor_in_window(&win) else {
                        continue;
                    };
                    let inside = lx >= 0 && ly >= 0 && (lx as u32) < width && (ly as u32) < height;
                    // No mask means the page isn't the avatar (a sign-in
                    // page, an error): the whole window takes the mouse and
                    // keyboard so it can be used.
                    let opaque = inside && {
                        let m = mask.lock().unwrap();
                        if m.cols == 0 || m.rows == 0 {
                            true
                        } else {
                            let c = (lx as usize * m.cols) / width as usize;
                            let r = (ly as usize * m.rows) / height as usize;
                            m.bits.get(r * m.cols + c).copied().unwrap_or(0) == 1
                        }
                    };
                    // Hovering the avatar shows the frame and its title bar;
                    // the whole window then stays interactive until the
                    // cursor leaves it, so the bar's buttons can be reached.
                    let hovered = opaque || (ignoring == Some(false) && inside);
                    let want_ignore = !hovered;
                    if ignoring != Some(want_ignore) {
                        let r = win.set_ignore_cursor_events(want_ignore);
                        let e = win.eval(&format!("window.__setHover && window.__setHover({hovered})"));
                        diag_line(&format!(
                            "hover={hovered} opaque={opaque} inside={inside} at=({lx},{ly}) ignore->{r:?} eval->{}",
                            if e.is_ok() { "ok" } else { "err" }
                        ));
                        ignoring = Some(want_ignore);
                    }
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running avatar overlay")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                control::forget(app);
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                tray::show(app);
            }
        });
}
