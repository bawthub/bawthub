// BawtHub avatar window: transparent, undecorated, always on top, showing the
// server's /avatar page in desktop mode.
// The page reports a coarse alpha mask of what it drew; a cursor poller makes
// the window ignore the mouse wherever that mask is empty, so clicks and
// scrolling fall through to the app behind.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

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
fn set_mask(cols: usize, rows: usize, bits: Vec<u8>, state: State<'_, Shared>) {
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
    let target = tauri::Url::parse(&format!("{origin}/avatar?desktop=1")).map_err(|e| e.to_string())?;
    window.navigate(target).map_err(|e| e.to_string())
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
    let url = format!("{}/chat/{bot}", here.origin().ascii_serialization());
    #[cfg(windows)]
    let mut cmd = std::process::Command::new("rundll32");
    #[cfg(windows)]
    cmd.args(["url.dll,FileProtocolHandler", &url]);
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

#[cfg(windows)]
fn cursor_pos() -> Option<(i32, i32)> {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;
    let mut p = POINT { x: 0, y: 0 };
    if unsafe { GetCursorPos(&mut p) } != 0 { Some((p.x, p.y)) } else { None }
}

#[cfg(not(windows))]
fn cursor_pos() -> Option<(i32, i32)> {
    None
}

fn main() {
    let mask: Shared = Arc::new(Mutex::new(Mask::default()));
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(mask.clone())
        .manage(updates::Updates::default())
        .invoke_handler(tauri::generate_handler![
            set_mask,
            diag,
            start_drag,
            quit,
            get_servers,
            server_answers,
            set_server,
            open_chat,
            updates::update_status,
            updates::check_update,
            updates::set_update_check,
            updates::skip_update,
            updates::install_update
        ])
        .on_page_load({
            let mask = mask.clone();
            move |_webview, _payload| {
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
            let win = app.get_webview_window("avatar").expect("avatar window");
            let mask = mask.clone();
            std::thread::spawn(move || {
                let mut ignoring: Option<bool> = None;
                loop {
                    std::thread::sleep(Duration::from_millis(16));
                    let (Some((cx, cy)), Ok(pos), Ok(size)) =
                        (cursor_pos(), win.outer_position(), win.outer_size())
                    else {
                        continue;
                    };
                    let (lx, ly) = (cx - pos.x, cy - pos.y);
                    let inside = lx >= 0 && ly >= 0 && (lx as u32) < size.width && (ly as u32) < size.height;
                    // No mask means the page isn't the avatar (a sign-in
                    // page, an error): the whole window takes the mouse and
                    // keyboard so it can be used.
                    let opaque = inside && {
                        let m = mask.lock().unwrap();
                        if m.cols == 0 || m.rows == 0 {
                            true
                        } else {
                            let c = (lx as usize * m.cols) / size.width as usize;
                            let r = (ly as usize * m.rows) / size.height as usize;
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
        .run(tauri::generate_context!())
        .expect("error while running avatar overlay");
}
