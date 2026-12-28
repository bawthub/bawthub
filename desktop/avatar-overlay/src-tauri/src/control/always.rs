//! TASK-4490: "always" outlives the app. The server it was chosen for is kept
//! in control.json beside servers.json, and choosing it also has the app open
//! when the user signs in to the computer.

use crate::autostart;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

const SAVED: &str = "control.json";
/// Turned off while SAVED couldn't be erased: that no longer counts.
const OFF: &str = "control-off";
/// Stop can come from any thread.
static ONE: Mutex<()> = Mutex::new(());

#[derive(Debug, PartialEq, serde::Serialize, serde::Deserialize)]
struct Saved {
    always: String,
    /// "Always" had the app open at sign-in, rather than the user: that ends
    /// with it.
    #[serde(default)]
    autostart: bool,
}

fn dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_config_dir().map_err(|e| e.to_string())
}

fn read(dir: &Path) -> Option<Saved> {
    serde_json::from_str(&fs::read_to_string(dir.join(SAVED)).ok()?).ok()
}

fn write(dir: &Path, saved: &Saved) -> Result<(), String> {
    let text = serde_json::to_string(saved).map_err(|e| e.to_string())?;
    fs::create_dir_all(dir).and_then(|_| fs::write(dir.join(SAVED), text)).map_err(|e| format!("Couldn't save this: {e}"))
}

fn remove(file: &Path) -> std::io::Result<()> {
    match fs::remove_file(file) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// Another program can hold the file for a moment, so there are three ways.
fn erase(dir: &Path) -> std::io::Result<()> {
    let file = dir.join(SAVED);
    remove(&file).or_else(|_| fs::write(&file, "")).or_else(|_| fs::write(dir.join(OFF), ""))
}

/// What is saved, unless it was turned off or Stop couldn't erase it again.
fn valid(dir: &Path) -> Option<Saved> {
    if !matches!(dir.join(OFF).try_exists(), Ok(false)) {
        return None;
    }
    fs::OpenOptions::new().write(true).open(dir.join(SAVED)).ok()?;
    read(dir)
}

/// Remember "always" for `origin`. On an error, `forget` it again.
pub fn keep(app: &AppHandle, origin: &str) -> Result<(), String> {
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let dir = dir(app)?;
    write(&dir, &Saved { always: origin.into(), autostart: !autostart::is_on(app) })?;
    remove(&dir.join(OFF)).map_err(|e| format!("Couldn't save this: {e}"))?;
    autostart::set(app, true).map_err(|e| format!("Couldn't set the avatar to open when you sign in to this computer: {e}"))
}

/// What an earlier run remembered.
pub fn kept(app: &AppHandle) -> Option<String> {
    valid(&dir(app).ok()?).map(|s| s.always)
}

/// Err when it is still saved, and would be back after a restart.
pub fn forget(app: &AppHandle) -> Result<(), String> {
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let dir = dir(app)?;
    let ours = read(&dir).is_some_and(|s| s.autostart);
    erase(&dir).map_err(|e| e.to_string())?;
    if ours {
        if let Err(e) = autostart::set(app, false) {
            crate::diag_line(&format!("control: couldn't stop opening at sign-in: {e}"));
        }
    }
    Ok(())
}

/// The user has set opening at sign-in themselves: their choice stays.
pub fn autostart_chosen(app: &AppHandle) {
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let Ok(dir) = dir(app) else { return };
    if let Some(saved) = read(&dir).filter(|s| s.autostart) {
        let _ = write(&dir, &Saved { autostart: false, ..saved });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("avatar-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn it_is_remembered_until_forgotten() {
        let dir = scratch("always");
        let saved = Saved { always: "https://bawthub.example.com".into(), autostart: true };
        assert_eq!(read(&dir), None);
        write(&dir, &saved).unwrap();
        assert_eq!(read(&dir), Some(saved));
        erase(&dir).unwrap();
        erase(&dir).unwrap();
        assert_eq!(read(&dir), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn one_that_stop_could_not_erase_is_off() {
        let dir = scratch("stuck");
        write(&dir, &Saved { always: "https://bawthub.example.com".into(), autostart: false }).unwrap();
        assert!(valid(&dir).is_some());
        let file = dir.join(SAVED);
        let free = fs::metadata(&file).unwrap().permissions();
        let mut stuck = free.clone();
        stuck.set_readonly(true);
        fs::set_permissions(&file, stuck).unwrap();
        assert_eq!(valid(&dir), None);
        fs::set_permissions(&file, free).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn turning_it_off_counts_while_the_file_cannot_be_touched() {
        let dir = scratch("held");
        // A folder in its place can be neither removed as a file nor written.
        fs::create_dir_all(dir.join(SAVED)).unwrap();
        erase(&dir).unwrap();
        fs::remove_dir(dir.join(SAVED)).unwrap();
        // Let go again, with the old choice still in it.
        write(&dir, &Saved { always: "https://bawthub.example.com".into(), autostart: false }).unwrap();
        assert_eq!(valid(&dir), None);
        remove(&dir.join(OFF)).unwrap();
        assert!(valid(&dir).is_some());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_damaged_file_is_off() {
        let dir = scratch("damaged");
        fs::create_dir_all(&dir).unwrap();
        for text in ["", "{}", "{\"always\":true}"] {
            fs::write(dir.join(SAVED), text).unwrap();
            assert_eq!(read(&dir), None);
        }
        let _ = fs::remove_dir_all(&dir);
    }
}
