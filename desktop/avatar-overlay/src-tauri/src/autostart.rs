//! TASK-4490: the app opens when the user signs in to the computer. The
//! system's own entry is the only record of it, so removing that elsewhere
//! turns the tick off here too.

use tauri::AppHandle;

pub use os::{is_on, set};

/// The app may have moved since the entry was made.
pub fn start(app: &AppHandle) {
    if is_on(app) {
        if let Err(e) = set(app, true) {
            crate::diag_line(&format!("autostart: couldn't renew it: {e}"));
        }
    }
}

#[cfg(windows)]
mod os {
    use tauri::AppHandle;
    use windows_sys::core::{w, PCWSTR};
    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
    use windows_sys::Win32::System::Registry::{
        RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_BINARY, RRF_RT_REG_SZ,
    };

    const RUN: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
    /// Where Task Manager notes the entries switched off there: an odd first byte.
    const SWITCHED_OFF: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run");

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }

    /// The uninstaller removes the value of this name.
    fn name(app: &AppHandle) -> Vec<u16> {
        wide(&app.package_info().name)
    }

    fn done(code: u32) -> Result<(), String> {
        match code {
            ERROR_SUCCESS => Ok(()),
            code => Err(std::io::Error::from_raw_os_error(code as i32).to_string()),
        }
    }

    fn remove(key: PCWSTR, name: &[u16]) -> Result<(), String> {
        match unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, key, name.as_ptr()) } {
            ERROR_FILE_NOT_FOUND => Ok(()),
            code => done(code),
        }
    }

    pub fn is_on(app: &AppHandle) -> bool {
        let name = name(app);
        let none: *mut u32 = std::ptr::null_mut();
        let found = unsafe { RegGetValueW(HKEY_CURRENT_USER, RUN, name.as_ptr(), RRF_RT_REG_SZ, none, none.cast(), std::ptr::null_mut()) };
        let mut state = [0u8; 12];
        let mut size = state.len() as u32;
        let noted = unsafe {
            RegGetValueW(HKEY_CURRENT_USER, SWITCHED_OFF, name.as_ptr(), RRF_RT_REG_BINARY, none, state.as_mut_ptr().cast(), &mut size)
        };
        found == ERROR_SUCCESS && !(noted == ERROR_SUCCESS && state[0] & 1 == 1)
    }

    pub fn set(app: &AppHandle, on: bool) -> Result<(), String> {
        let name = name(app);
        remove(SWITCHED_OFF, &name)?;
        if !on {
            return remove(RUN, &name);
        }
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let run = wide(&format!("\"{}\"", exe.display()));
        done(unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, RUN, name.as_ptr(), REG_SZ, run.as_ptr().cast(), (run.len() * 2) as u32) })
    }
}

#[cfg(target_os = "macos")]
mod os {
    use std::path::PathBuf;
    use tauri::{AppHandle, Manager};

    fn entry(app: &AppHandle) -> Result<PathBuf, String> {
        let home = app.path().home_dir().map_err(|e| e.to_string())?;
        Ok(home.join("Library/LaunchAgents").join(format!("{}.plist", app.config().identifier)))
    }

    pub fn is_on(app: &AppHandle) -> bool {
        entry(app).is_ok_and(|f| f.exists())
    }

    /// Opened as the Finder would, so macOS sees the app and its permissions.
    /// With the app gone, `open` finds nothing and does nothing.
    pub fn set(app: &AppHandle, on: bool) -> Result<(), String> {
        let file = entry(app)?;
        if !on {
            return match std::fs::remove_file(&file) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
                _ => Ok(()),
            };
        }
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let bundle = exe.ancestors().find(|p| p.extension().is_some_and(|e| e == "app")).ok_or("the app isn't installed")?;
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        std::fs::write(&file, super::plist(&app.config().identifier, &bundle.to_string_lossy())).map_err(|e| e.to_string())
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod os {
    pub fn is_on(_app: &tauri::AppHandle) -> bool {
        false
    }
    pub fn set(_app: &tauri::AppHandle, _on: bool) -> Result<(), String> {
        Err("not on this system".into())
    }
}

#[cfg(any(target_os = "macos", test))]
fn plist(id: &str, bundle: &str) -> String {
    let text = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    let (id, bundle) = (text(id), text(bundle));
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>{id}</string>
  <key>AssociatedBundleIdentifiers</key><string>{id}</string>
  <key>ProgramArguments</key><array><string>/usr/bin/open</string><string>{bundle}</string></array>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
"#
    )
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_path_cannot_break_the_entry() {
        assert!(super::plist("com.example.app", "/Apps/R&D <1>.app").contains("<string>/Apps/R&amp;D &lt;1&gt;.app</string>"));
    }
}
