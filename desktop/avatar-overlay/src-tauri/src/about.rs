//! TASK-4738: About, and the answer to the tray's "Check for updates", in a
//! window of the app's own: it has to work with the avatar hidden, or with a
//! page that never loaded. Checking and installing are updates.rs's.

use crate::{control, signin, updates};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WindowEvent};

pub const ABOUT: &str = "about";
const SIZE: (f64, f64) = (380.0, 310.0);
const RELEASES: &str = "https://github.com/bawthub/bawthub/releases/tag/v";

/// Open it, or bring it forward; with `check`, look for a new version too.
pub fn open(app: &AppHandle, check: bool) {
    let app = app.clone();
    // Not from the menu's own event: on Windows a window can't be made there.
    tauri::async_runtime::spawn(async move {
        let window = match app.get_webview_window(ABOUT) {
            Some(w) => {
                let _ = w.unminimize();
                let _ = w.set_always_on_top(true);
                if check {
                    let _ = app.emit_to(ABOUT, "check", ());
                }
                Ok(w)
            }
            None => control::window(&app, ABOUT, "about.html")
                .title("About BawtHub Avatar")
                .inner_size(SIZE.0, SIZE.1)
                .center()
                .initialization_script(format!("window.__check = {check}; window.__version = \"{}\";", app.package_info().version))
                .build()
                .inspect(|w| {
                    let app = app.clone();
                    w.on_window_event(move |event| {
                        if let WindowEvent::Destroyed = event {
                            updates::about(&app, false);
                        }
                    });
                }),
        };
        if let Err(e) = window.and_then(|w| w.set_focus()) {
            crate::diag_line(&format!("about: {e}"));
        }
    });
}

#[derive(serde::Serialize)]
pub struct Shown {
    server: Option<String>,
    /// A newer version already found, by either window.
    offer: Option<String>,
}

#[tauri::command]
pub fn about_shown(app: AppHandle) -> Shown {
    Shown { server: crate::current_server(&app), offer: updates::about(&app, true) }
}

/// The version in a server's /api/health answer. Servers that aren't a
/// release have none.
fn version_in(health: &str) -> Option<String> {
    let health: serde_json::Value = serde_json::from_str(health).ok()?;
    let version = health.get("release")?.get("version")?.as_str()?;
    (!version.is_empty() && version.len() <= 40).then(|| version.to_string())
}

/// The server's version, None if it answers without one. It is asked with the
/// avatar window's cookies: a server can sit behind a sign-in of its own.
#[tauri::command]
pub async fn about_server_version(server: String, app: AppHandle) -> Result<Option<String>, String> {
    if crate::current_server(&app).as_deref() != Some(server.as_str()) {
        return Err("not this app's server".into());
    }
    let url = tauri::Url::parse(&format!("{server}/api/health")).map_err(|e| e.to_string())?;
    let cookies = app
        .get_webview_window("avatar")
        .and_then(|w| w.cookies_for_url(url.clone()).ok())
        .unwrap_or_default()
        .iter()
        .map(|c| format!("{}={}", c.name(), c.value()))
        .collect::<Vec<_>>()
        .join("; ");
    let failed = |e: reqwest::Error| {
        crate::diag_line(&format!("about: server version: {e}"));
        e.to_string()
    };
    let mut ask = signin::client(Duration::from_secs(10)).map_err(failed)?.get(url.as_str());
    if !cookies.is_empty() {
        ask = ask.header("Cookie", cookies);
    }
    let answer = ask.send().await.map_err(failed)?.text().await.map_err(failed)?;
    Ok(version_in(&answer))
}

/// Open what's new in the version the window names.
#[tauri::command]
pub fn about_notes(version: String, app: AppHandle) -> Result<(), String> {
    // Or it would cover the page it opens. The menu puts it back on top.
    if let Some(w) = app.get_webview_window(ABOUT) {
        let _ = w.set_always_on_top(false);
    }
    crate::open_in_browser(&format!("{RELEASES}{version}"))
}

#[cfg(test)]
mod tests {
    use super::version_in;

    #[test]
    fn the_server_version_comes_from_its_health() {
        assert_eq!(version_in(r#"{"status":"healthy","release":{"version":"1.2.3"}}"#).as_deref(), Some("1.2.3"));
        assert_eq!(version_in(r#"{"status":"healthy","release":null}"#), None);
        assert_eq!(version_in("<html>Sign in</html>"), None);
    }
}
