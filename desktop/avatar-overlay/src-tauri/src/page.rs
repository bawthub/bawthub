//! TASK-3949: what the window is showing, and so how it should behave. Only
//! the avatar floats bare above everything. Any other page (a sign-in, an
//! error, one that never finishes) gets an ordinary title bar, so it can
//! always be moved and closed. The app's own small cards keep their drawn
//! header instead. Other windows can cover all of these.

use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{Manager, Url};

/// How long the avatar page may show nothing before the window gets a title bar.
const PATIENCE: Duration = Duration::from_secs(12);

pub struct Page {
    /// The app's own first-open page, as the window started on it.
    home: Option<Url>,
    /// The avatar has been drawn on this page.
    avatar: bool,
    /// A server's avatar page is being opened.
    opening: bool,
    /// Another site's page, or a page of the server's that isn't the avatar.
    other: bool,
    own: bool,
    asked: bool,
    /// Signing in on the other site's page was chosen over the browser.
    here: bool,
    since: Instant,
}

pub type Shared = Mutex<Page>;

impl Default for Page {
    fn default() -> Self {
        Page { home: None, avatar: false, opening: false, other: false, own: true, asked: false, here: false, since: Instant::now() }
    }
}

fn is_own(url: &Url) -> bool {
    url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost")
}

fn is_avatar(url: &Url) -> bool {
    url.scheme() == "https" && url.path() == "/avatar"
}

impl Page {
    pub fn set_home(&mut self, url: Option<Url>) {
        self.home = url.filter(is_own);
    }

    pub fn drawn(&mut self, avatar: bool) {
        self.avatar = avatar;
    }

    /// May this navigation go ahead? `server` is the address being used. A
    /// server that sends its visitors to another site to sign in is stopped
    /// there and the app offers the browser instead.
    fn allow(&mut self, url: &Url, server: Option<&str>) -> bool {
        let ours = server == Some(url.origin().ascii_serialization().as_str());
        if ours && is_avatar(url) {
            self.opening = true;
            self.since = Instant::now();
            return true;
        }
        // Once an avatar is shown, other sites are only embedded in its chat.
        let leaving = self.opening || !self.avatar;
        if ours || !leaving || self.here || self.home.is_none() || !matches!(url.scheme(), "https" | "http") || is_own(url) {
            return true;
        }
        self.opening = false;
        false
    }

    pub fn started(&mut self, url: &Url, server: Option<&str>) {
        *self = Page {
            own: is_own(url),
            other: !is_own(url) && !(is_avatar(url) && server == Some(url.origin().ascii_serialization().as_str())),
            avatar: false,
            opening: false,
            asked: false,
            since: Instant::now(),
            home: self.home.take(),
            here: self.here,
        };
    }

    /// Only a drawn avatar stays above other windows. A sign-in card must not
    /// cover the browser it has just opened.
    pub fn floats(&self) -> bool {
        self.avatar
    }

    pub fn wants_frame(&self) -> bool {
        if self.avatar {
            return false;
        }
        self.other || self.asked || ((self.opening || !self.own) && self.since.elapsed() > PATIENCE)
    }
}

/// The page asks for a title bar: it shows something other than the avatar.
#[tauri::command]
pub fn needs_frame(page: tauri::State<'_, Shared>) {
    if let Ok(mut p) = page.lock() {
        p.asked = true;
    }
}

/// Sign in on the server's own sign-in site, in this window.
#[tauri::command]
pub fn sign_in_here(app: tauri::AppHandle, window: tauri::WebviewWindow) -> Result<(), String> {
    if let Ok(mut p) = app.state::<Shared>().lock() {
        p.here = true;
    }
    let origin = crate::current_server(&app).ok_or(crate::BAD_ADDRESS)?;
    crate::open_avatar(&window, &origin)
}

/// Watches where the window goes. A plugin, because the window comes from the
/// config file, which can't name a handler.
pub fn watch<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("page")
        .on_navigation(|webview, url| {
            if webview.label() != "avatar" {
                return true;
            }
            let app = webview.app_handle();
            let server = crate::current_server(app);
            let state = app.state::<Shared>();
            let Ok(mut page) = state.lock() else { return true };
            if page.allow(url, server.as_deref()) {
                return true;
            }
            let Some(mut home) = page.home.clone() else { return true };
            home.set_query(Some("sign-in"));
            crate::diag_line(&format!("sign-in at {} left to the browser", url.host_str().unwrap_or("?")));
            let webview = webview.clone();
            // After this navigation has been refused, not from inside it.
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(50));
                let _ = webview.navigate(home);
            });
            false
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    const HUB: Option<&str> = Some("https://hub.example.com");
    fn url(s: &str) -> Url {
        Url::parse(s).unwrap()
    }
    fn page() -> Page {
        let mut p = Page::default();
        p.set_home(Some(url("tauri://localhost/index.html")));
        p
    }

    #[test]
    fn a_sign_in_site_goes_to_the_browser_unless_chosen_here() {
        let mut p = page();
        assert!(p.allow(&url("https://hub.example.com/avatar?desktop=1"), HUB));
        assert!(!p.allow(&url("https://login.example.org/start"), HUB));
        p.started(&url("tauri://localhost/index.html?sign-in"), HUB);
        assert!(!p.wants_frame());
        assert!(!p.floats());
        p.here = true;
        assert!(p.allow(&url("https://hub.example.com/avatar?desktop=1"), HUB));
        assert!(p.allow(&url("https://login.example.org/start"), HUB));
        p.started(&url("https://login.example.org/start"), HUB);
        assert!(p.wants_frame());
        assert!(!p.floats());
    }

    #[test]
    fn only_a_drawn_avatar_floats() {
        let mut p = page();
        assert!(!p.floats());
        p.started(&url("https://hub.example.com/avatar?desktop=1"), HUB);
        assert!(!p.floats());
        p.drawn(true);
        assert!(p.floats());
        p.started(&url("tauri://localhost/index.html?sign-in"), HUB);
        assert!(!p.floats());
    }

    #[test]
    fn sites_embedded_beside_an_avatar_are_left_alone() {
        let mut p = page();
        p.started(&url("https://hub.example.com/avatar?desktop=1"), HUB);
        p.drawn(true);
        assert!(p.allow(&url("https://video.example.net/embed/1"), HUB));
        assert!(!p.wants_frame());
        // Reopening it when the sign-in has ended is a real move again.
        assert!(p.allow(&url("https://hub.example.com/avatar?desktop=1"), HUB));
        assert!(!p.allow(&url("https://login.example.org/start"), HUB));
    }

    #[test]
    fn the_title_bar_comes_when_asked_or_nothing_is_drawn() {
        let mut p = page();
        p.since = Instant::now() - PATIENCE * 2;
        assert!(!p.wants_frame());
        p.started(&url("https://hub.example.com/avatar?desktop=1"), HUB);
        assert!(!p.wants_frame());
        p.asked = true;
        assert!(p.wants_frame());
        p.drawn(true);
        assert!(!p.wants_frame());
        p.started(&url("https://hub.example.com/avatar?desktop=1"), HUB);
        assert!(!p.wants_frame());
        p.since = Instant::now() - PATIENCE * 2;
        assert!(p.wants_frame());
    }
}
