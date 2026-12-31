//! TASK-4490: the icon by the clock (in the menu bar on a Mac), and hiding the
//! avatar while the app goes on. The hidden page keeps running: it passes on
//! what bots ask of this computer, and calls and voice go through it.

use crate::{autostart, control, page};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{include_image, AppHandle, Manager};

const MAC: bool = cfg!(target_os = "macos");
#[cfg(target_os = "macos")]
const ICONS: (Image, Image) = (include_image!("icons/tray-mac.png"), include_image!("icons/tray-mac-on.png"));
#[cfg(not(target_os = "macos"))]
const ICONS: (Image, Image) = (include_image!("icons/tray.png"), include_image!("icons/tray-on.png"));

const LET_BOTS: &str = "Let bots use this computer…";

/// What the icon and its menu show.
#[derive(Clone, Debug, PartialEq)]
struct Look {
    hidden: bool,
    server: bool,
    autostart: bool,
    bots: control::Glance,
}

impl Look {
    fn tooltip(&self) -> String {
        match &self.bots {
            control::Glance { bot: Some(bot), waiting: false, .. } => format!("BawtHub Avatar: {bot} is using this computer"),
            control::Glance { bot: Some(bot), .. } => format!("BawtHub Avatar: {bot} is waiting for you to finish"),
            control::Glance { on: true, minutes_left: Some(m), .. } => format!("BawtHub Avatar: bots can use this computer, {m} min left"),
            control::Glance { on: true, .. } => "BawtHub Avatar: bots can use this computer".into(),
            _ => "BawtHub Avatar".into(),
        }
    }
}

struct Tray {
    icon: TrayIcon,
    avatar: MenuItem<tauri::Wry>,
    open: MenuItem<tauri::Wry>,
    bots: CheckMenuItem<tauri::Wry>,
    stop: MenuItem<tauri::Wry>,
    autostart: CheckMenuItem<tauri::Wry>,
    shown: Mutex<Option<Look>>,
}

#[derive(Default)]
pub struct Hidden(AtomicBool);

pub fn is_hidden(app: &AppHandle) -> bool {
    app.state::<Hidden>().0.load(Ordering::SeqCst)
}

fn saved(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("tray.json"))
}

#[derive(serde::Serialize, serde::Deserialize)]
struct Saved {
    hidden: bool,
}

/// Windows can refuse the icon while a slow computer is still signing in.
const TRIES: u32 = 12;
const RETRY: Duration = Duration::from_secs(5);

/// The app opens: put up the icon, and the avatar unless it was left hidden.
pub fn start(app: &AppHandle) {
    let hidden = saved(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<Saved>(&s).ok())
        .is_some_and(|s| s.hidden);
    if !hidden {
        turn(app, false, false);
    }
    put_up(app, hidden, TRIES);
}

fn put_up(app: &AppHandle, hidden: bool, tries: u32) {
    let up = build(app);
    if let Err(e) = &up {
        crate::diag_line(&format!("no tray icon: {e}"));
        if tries > 1 {
            let app = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(RETRY);
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || put_up(&handle, hidden, tries - 1));
            });
            return;
        }
    }
    if hidden {
        // Without the icon there would be no way back.
        turn(app, up.is_ok(), false);
    } else {
        update(app);
    }
}

fn build(app: &AppHandle) -> tauri::Result<()> {
    let item = |id: &str, text: &str| MenuItem::with_id(app, id, text, true, None::<&str>);
    let tick = |id: &str, text: &str| CheckMenuItem::with_id(app, id, text, true, false, None::<&str>);
    let avatar = item("avatar", "Hide avatar")?;
    let open = item("open", "Open BawtHub")?;
    let bots = tick("bots", LET_BOTS)?;
    let stop = item("stop", "Stop bots now")?;
    let autostart = tick("autostart", if MAC { "Open at login" } else { "Start with Windows" })?;
    let about = item("about", "About BawtHub Avatar")?;
    let check = item("check", "Check for updates")?;
    let quit = item("quit", "Quit BawtHub Avatar")?;
    let line = || PredefinedMenuItem::separator(app);
    let menu = Menu::with_items(app, &[&avatar, &open, &line()?, &bots, &stop, &line()?, &autostart, &line()?, &about, &check, &line()?, &quit])?;
    let icon = TrayIconBuilder::with_id("tray")
        .icon_templated(ICONS.0)
        .tooltip("BawtHub Avatar")
        .menu(&menu)
        // On Windows a click shows or hides the avatar; on a Mac it opens the
        // menu, as for the other icons there.
        .show_menu_on_left_click(MAC)
        .on_menu_event(|app, event| chosen(app, event.id().as_ref()))
        .on_tray_icon_event(|icon, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                if !MAC {
                    toggle(icon.app_handle());
                }
            }
        })
        .build(app)?;
    app.manage(Tray { icon, avatar, open, bots, stop, autostart, shown: Mutex::new(None) });
    Ok(())
}

fn chosen(app: &AppHandle, id: &str) {
    match id {
        "avatar" => toggle(app),
        "open" => {
            if let Some(server) = crate::current_server(app) {
                let _ = crate::open_in_browser(&server);
            }
        }
        "bots" => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move { control::control_open(app).await });
        }
        "stop" => control::stop(app),
        "autostart" => {
            control::autostart_chosen(app);
            if let Err(e) = autostart::set(app, !autostart::is_on(app)) {
                crate::diag_line(&format!("autostart: {e}"));
            }
        }
        "about" => crate::about::open(app, false),
        "check" => crate::about::open(app, true),
        "quit" => app.exit(0),
        _ => return,
    }
    // Choosing a ticked item flips its tick, whatever came of it.
    if let Some(tray) = app.try_state::<Tray>() {
        *tray.shown.lock().unwrap() = None;
    }
    update(app);
}

/// Bring the icon and its menu in line. Never waits for the main thread.
pub fn update(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let app = &handle;
        let Some(tray) = app.try_state::<Tray>() else { return };
        let look = Look {
            hidden: is_hidden(app),
            server: crate::current_server(app).is_some(),
            autostart: autostart::is_on(app),
            bots: control::glance(app),
        };
        let mut shown = tray.shown.lock().unwrap();
        if shown.as_ref() == Some(&look) {
            return;
        }
        let on = look.bots.on;
        if shown.as_ref().map(|s| s.bots.on) != Some(on) {
            let _ = tray.icon.set_icon_templated(Some(if on { ICONS.1 } else { ICONS.0 }));
        }
        let _ = tray.icon.set_tooltip(Some(look.tooltip()));
        let _ = tray.avatar.set_text(if look.hidden { "Show avatar" } else { "Hide avatar" });
        let _ = tray.open.set_enabled(look.server);
        let _ = tray.bots.set_checked(look.bots.chosen);
        let _ = tray.bots.set_text(match look.bots.minutes_left {
            Some(m) if on => format!("Let bots use this computer: {m} min left"),
            _ => LET_BOTS.into(),
        });
        let _ = tray.stop.set_enabled(look.bots.chosen);
        let _ = tray.autostart.set_checked(look.autostart);
        *shown = Some(look);
    });
}

fn toggle(app: &AppHandle) {
    let minimized = app.get_webview_window("avatar").is_some_and(|w| w.is_minimized().unwrap_or(false));
    turn(app, !is_hidden(app) && !minimized, true);
}

/// The user wants to see it.
pub fn show(app: &AppHandle) {
    turn(app, false, true);
}

/// It needs the user: seen now, and hidden again the next time it opens.
pub fn show_once(app: &AppHandle) {
    turn(app, false, false);
}

/// Every way of closing the avatar hides it, unless nothing would be left
/// running: before it knows a BawtHub, or without the icon to bring it back.
pub fn close(app: &AppHandle) {
    if crate::current_server(app).is_none() || app.try_state::<Tray>().is_none() {
        app.exit(0);
    } else {
        turn(app, true, true);
    }
}

fn turn(app: &AppHandle, hidden: bool, save: bool) {
    let handle = app.clone();
    // On one thread, so two quick changes can't cross.
    let _ = app.run_on_main_thread(move || {
        let app = &handle;
        let Some(win) = app.get_webview_window("avatar") else { return };
        app.state::<Hidden>().0.store(hidden, Ordering::SeqCst);
        if let (true, Some(file)) = (save, saved(app)) {
            let _ = file.parent().map(std::fs::create_dir_all);
            let _ = std::fs::write(file, serde_json::to_string(&Saved { hidden }).unwrap_or_default());
        }
        #[cfg(target_os = "macos")]
        crate::mac::run_hidden(app, hidden);
        let done = if hidden {
            win.hide()
        } else {
            if let Ok(mut p) = app.state::<page::Shared>().lock() {
                p.shown();
            }
            let _ = win.unminimize();
            win.show().and_then(|_| win.set_focus())
        };
        let _ = win.eval(format!("window.__setHidden && window.__setHidden({hidden})"));
        crate::diag_line(&format!("hidden={hidden} -> {done:?}"));
        update(app);
    });
}

/// The avatar page's ✕, and the app's own page's.
#[tauri::command]
pub fn hide_avatar(app: AppHandle) {
    close(&app);
}

/// The page stops drawing while nobody can see it. Older apps don't know this
/// command, which tells the page they can't hide.
#[tauri::command]
pub fn avatar_hidden(app: AppHandle) -> bool {
    if let Ok(mut p) = app.state::<page::Shared>().lock() {
        p.runs();
    }
    is_hidden(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tooltip_says_who_and_what() {
        let look = |on, bot: Option<&str>, waiting, minutes_left| {
            Look { hidden: false, server: true, autostart: false, bots: control::Glance { on, chosen: on, bot: bot.map(str::to_string), waiting, minutes_left } }.tooltip()
        };
        assert_eq!(look(false, None, false, None), "BawtHub Avatar");
        assert_eq!(look(true, None, false, None), "BawtHub Avatar: bots can use this computer");
        assert_eq!(look(true, None, false, Some(12)), "BawtHub Avatar: bots can use this computer, 12 min left");
        assert_eq!(look(true, Some("example"), false, None), "BawtHub Avatar: example is using this computer");
        assert_eq!(look(true, Some("example"), true, None), "BawtHub Avatar: example is waiting for you to finish");
    }
}
