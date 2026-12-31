//! TASK-3803: optional check for new versions. The page shows the notice and
//! the menu rows; this side asks GitHub for the newest release, keeps the
//! user's choice, and installs. Only a setup file signed with the release key
//! (tauri.conf.json's pubkey) is ever run.

use std::sync::Mutex;
use std::time::Duration;
use tauri::{Emitter, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};

/// What survives a restart, in updates.json beside servers.json.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(default)]
struct Saved {
    /// "Check for updates when it opens".
    auto: bool,
    /// The version "Later" was chosen for.
    skipped: Option<String>,
    /// The version an install was started for; still set at the next start.
    installing: Option<String>,
}

impl Default for Saved {
    fn default() -> Self {
        Saved { auto: true, skipped: None, installing: None }
    }
}

impl Saved {
    /// Called once at start: the version whose install did not take, if any.
    fn take_failed(&mut self, running: &str) -> Option<String> {
        self.installing.take().filter(|v| v != running)
    }

    /// Whether to offer `version`; asking by hand ignores an earlier "Later".
    fn offers(&self, version: &str, by_hand: bool) -> bool {
        by_hand || self.skipped.as_deref() != Some(version)
    }
}

#[derive(Default)]
struct Inner {
    saved: Saved,
    failed: Option<String>,
    /// The automatic check runs once per start, not once per page load.
    checked: bool,
    found: Option<Update>,
    /// About is open, and shows what was found instead of the avatar window.
    about: bool,
    /// The version the avatar window was last given to show: what an Update
    /// click there means when its page doesn't say.
    shown: Option<String>,
}

/// The second lock is held for a whole install, so a page that reloads and
/// asks again waits for the first instead of downloading twice.
#[derive(Default)]
pub struct Updates(Mutex<Inner>, tauri::async_runtime::Mutex<()>);

#[derive(serde::Serialize)]
pub struct Status {
    version: String,
    auto: bool,
    failed: Option<String>,
}

fn path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("updates.json"))
}

fn save(app: &tauri::AppHandle, saved: &Saved) {
    let Some(p) = path(app) else { return };
    if let Some(dir) = p.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(p, serde_json::to_string(saved).unwrap_or_default());
}

/// Read the saved choices and notice an install that did not take.
pub fn start(app: &tauri::AppHandle) {
    let mut saved: Saved = path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let had_install = saved.installing.is_some();
    let failed = saved.take_failed(&app.package_info().version.to_string());
    if had_install {
        save(app, &saved);
    }
    if let Some(v) = &failed {
        crate::diag_line(&format!("update to {v} did not install"));
    }
    let state = app.state::<Updates>();
    let mut s = state.0.lock().unwrap();
    s.saved = saved;
    s.failed = failed;
}

#[tauri::command]
pub fn update_status(app: tauri::AppHandle, state: State<'_, Updates>) -> Status {
    if let Ok(mut p) = app.state::<crate::page::Shared>().lock() {
        p.runs(); // servers older than hiding call this, not avatar_hidden
    }
    tell(&app); // a page that just loaded doesn't know whether About is open
    let mut s = state.0.lock().unwrap();
    if s.failed.is_some() {
        s.shown = s.failed.clone(); // the page offers to try that one again
    }
    Status { version: app.package_info().version.to_string(), auto: s.saved.auto, failed: s.failed.clone() }
}

#[tauri::command]
pub fn set_update_check(on: bool, app: tauri::AppHandle, state: State<'_, Updates>) {
    let mut s = state.0.lock().unwrap();
    s.saved.auto = on;
    save(&app, &s.saved);
}

/// "Later": say nothing more about this version.
#[tauri::command]
pub fn skip_update(version: String, app: tauri::AppHandle, state: State<'_, Updates>) {
    let mut s = state.0.lock().unwrap();
    s.saved.skipped = Some(version);
    s.failed = None;
    save(&app, &s.saved);
}

impl Inner {
    fn version(&self) -> Option<String> {
        self.found.as_ref().map(|u| u.version.clone())
    }
}

/// Tell both windows which version is on offer, and the avatar window whether
/// About is the one showing it.
fn tell(app: &tauri::AppHandle) {
    let (version, about) = {
        let state = app.state::<Updates>();
        let s = state.0.lock().unwrap();
        (s.version(), s.about)
    };
    if about {
        let _ = app.emit_to(crate::about::ABOUT, "offer", version.clone());
    }
    if let Some(win) = app.get_webview_window("avatar") {
        let offer = serde_json::json!({ "version": version, "about": about });
        let _ = win.eval(format!("window.__setUpdateOffer && window.__setUpdateOffer({offer})"));
    }
}

/// About opened or closed. The answer is the version on offer, if any.
pub fn about(app: &tauri::AppHandle, open: bool) -> Option<String> {
    let (changed, version) = {
        let state = app.state::<Updates>();
        let mut s = state.0.lock().unwrap();
        (std::mem::replace(&mut s.about, open) != open, s.version())
    };
    if changed {
        tell(app);
    }
    version
}

async fn look(app: &tauri::AppHandle) -> Result<Option<Update>, String> {
    let updater = app.updater_builder().timeout(Duration::from_secs(20)).build().map_err(|e| e.to_string())?;
    let mut found = updater.check().await.map_err(|e| {
        crate::diag_line(&format!("update check failed: {e}"));
        e.to_string()
    })?;
    // The check's short limit would also cut off a slow download.
    if let Some(u) = &mut found {
        u.timeout = Some(Duration::from_secs(15 * 60));
    }
    Ok(found)
}

/// The newer version to offer, if any. Opening the app asks with
/// `manual: false`, which respects the switch and "Later".
#[tauri::command]
pub async fn check_update(manual: bool, window: tauri::WebviewWindow, app: tauri::AppHandle, state: State<'_, Updates>) -> Result<Option<String>, String> {
    let ask = {
        let mut s = state.0.lock().unwrap();
        if !manual && !s.saved.auto {
            return Ok(None);
        }
        let first = !std::mem::replace(&mut s.checked, true);
        manual || first
    };
    if ask {
        let found = look(&app).await?;
        state.0.lock().unwrap().found = found;
        tell(&app);
    }
    let (version, about) = {
        let mut s = state.0.lock().unwrap();
        let version = s.version().filter(|v| s.saved.offers(v, manual));
        if version.is_some() && window.label() == "avatar" {
            s.shown = version.clone();
        }
        (version, s.about)
    };
    // About has the answer, and may be behind other windows.
    if manual && about && version.is_some() && window.label() == "avatar" {
        crate::about::open(&app, false);
    }
    Ok(version)
}

/// Download, verify and install. On Windows setup closes and reopens this app;
/// on a Mac the app is swapped in place and restarts itself. Either way, an
/// answer means it did not install. `version` is the one the user said yes to;
/// if another has taken its place, the answer is that one, to be asked about.
/// Pages from servers older than this don't say which they showed, and ignore
/// the answer: for them About opens with the new one, to be agreed to there.
#[tauri::command]
pub async fn install_update(version: Option<String>, app: tauri::AppHandle, state: State<'_, Updates>) -> Result<Option<String>, String> {
    let _one_at_a_time = state.1.lock().await;
    let known = state.0.lock().unwrap().found.clone();
    let update = match known {
        Some(u) => u,
        None => {
            let u = look(&app).await?.ok_or("There is no newer version.")?;
            state.0.lock().unwrap().found = Some(u.clone());
            tell(&app);
            u
        }
    };
    match version {
        Some(v) if v != update.version => return Ok(Some(update.version)),
        None if state.0.lock().unwrap().shown.as_ref() != Some(&update.version) => {
            crate::about::open(&app, false);
            return Err(format!("{} is the newest version now.", update.version));
        }
        _ => {}
    }
    let fail = |e: tauri_plugin_updater::Error| {
        crate::diag_line(&format!("update to {} failed: {e}", update.version));
        e.to_string()
    };
    let bytes = update.download(|_, _| {}, || {}).await.map_err(fail)?;
    let mark = |v: Option<String>| {
        let mut s = state.0.lock().unwrap();
        s.saved.installing = v;
        save(&app, &s.saved);
    };
    mark(Some(update.version.clone()));
    crate::diag_line(&format!("installing update {}", update.version));
    let result = update.install(bytes).map_err(fail);
    #[cfg(target_os = "macos")]
    if result.is_ok() {
        app.restart(); // the mark stays, for the new version to check
    }
    mark(None);
    result.map(|()| None)
}

#[cfg(test)]
mod tests {
    use super::Saved;

    #[test]
    fn checks_by_default_and_with_an_older_file() {
        assert!(Saved::default().auto);
        let s: Saved = serde_json::from_str(r#"{"skipped":"1.2.3"}"#).unwrap();
        assert!(s.auto && s.skipped.as_deref() == Some("1.2.3"));
    }

    #[test]
    fn later_hides_only_that_version_until_asked() {
        let s = Saved { skipped: Some("1.2.3".into()), ..Default::default() };
        assert!(!s.offers("1.2.3", false));
        assert!(s.offers("1.2.4", false));
        assert!(s.offers("1.2.3", true));
    }

    #[test]
    fn an_install_that_did_not_take_is_reported_once() {
        let mut s = Saved { installing: Some("1.2.4".into()), ..Default::default() };
        assert_eq!(s.take_failed("1.2.3").as_deref(), Some("1.2.4"));
        assert_eq!(s.take_failed("1.2.3"), None);
        let mut ok = Saved { installing: Some("1.2.4".into()), ..Default::default() };
        assert_eq!(ok.take_failed("1.2.4"), None);
    }
}
