//! TASK-3949: the window opens at the size and place it was left. Kept in
//! window.json beside servers.json, so an update leaves it alone, and written
//! as soon as the window has settled, so a crash or a forced restart does too.

use std::time::{Duration, Instant};
use tauri::{LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

/// How often the window is looked at; it is saved after two equal looks.
const LOOK: Duration = Duration::from_millis(300);
/// Less of the window than this on any screen counts as lost.
const ENOUGH_ON_SCREEN: f64 = 1.0 / 3.0;

/// A window or a screen's usable area. In points on a Mac, where screens of
/// different sharpness share one grid only in points; in pixels elsewhere.
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
struct Rect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Rect {
    fn new(pos: PhysicalPosition<i32>, size: PhysicalSize<u32>, scale: f64) -> Rect {
        let unit = if cfg!(target_os = "macos") { scale } else { 1.0 };
        Rect {
            x: f64::from(pos.x) / unit,
            y: f64::from(pos.y) / unit,
            width: f64::from(size.width) / unit,
            height: f64::from(size.height) / unit,
        }
    }

    fn usable(&self) -> bool {
        [self.x, self.y, self.width, self.height].iter().all(|v| v.is_finite()) && self.width >= 1.0 && self.height >= 1.0
    }

    fn overlap(&self, other: &Rect) -> f64 {
        let w = (self.x + self.width).min(other.x + other.width) - self.x.max(other.x);
        let h = (self.y + self.height).min(other.y + other.height) - self.y.max(other.y);
        w.max(0.0) * h.max(0.0)
    }

    /// The same place, give or take the rounding between points and pixels.
    fn near(&self, other: &Rect) -> bool {
        [(self.x, other.x), (self.y, other.y), (self.width, other.width), (self.height, other.height)]
            .iter()
            .all(|(a, b)| (a - b).abs() <= 1.5)
    }

    /// Where to open: exactly here while enough of it shows on `screens`,
    /// else moved (and shrunk if it must be) onto `main`.
    fn fit(self, screens: &[Rect], main: Option<Rect>) -> Rect {
        let shown: f64 = screens.iter().map(|s| self.overlap(s)).sum();
        let Some(main) = main.filter(|_| shown < self.width * self.height * ENOUGH_ON_SCREEN) else {
            return self;
        };
        let (width, height) = (self.width.min(main.width), self.height.min(main.height));
        Rect {
            x: self.x.clamp(main.x, main.x + main.width - width),
            y: self.y.clamp(main.y, main.y + main.height - height),
            width,
            height,
        }
    }
}

fn path(win: &WebviewWindow) -> Option<std::path::PathBuf> {
    win.app_handle().path().app_config_dir().ok().map(|d| d.join("window.json"))
}

fn save(win: &WebviewWindow, at: &Rect) {
    let Some(p) = path(win) else { return };
    if let Some(dir) = p.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let r = std::fs::write(p, serde_json::to_string(at).unwrap_or_default());
    crate::diag_line(&format!("place saved {at:?} -> {r:?}"));
}

/// Where the window is now; None while that isn't a place to come back to.
fn current(win: &WebviewWindow) -> Option<Rect> {
    if win.is_minimized().ok()? || win.is_maximized().ok()? || win.is_fullscreen().ok()? {
        return None;
    }
    Some(Rect::new(win.outer_position().ok()?, win.inner_size().ok()?, win.scale_factor().ok()?))
}

fn put(win: &WebviewWindow, at: &Rect) -> tauri::Result<()> {
    let (pos, size): (tauri::Position, tauri::Size) = if cfg!(target_os = "macos") {
        (LogicalPosition::new(at.x, at.y).into(), LogicalSize::new(at.width, at.height).into())
    } else {
        (
            PhysicalPosition::new(at.x.round() as i32, at.y.round() as i32).into(),
            PhysicalSize::new(at.width.round() as u32, at.height.round() as u32).into(),
        )
    };
    // Moving to a screen with another scale can resize the window, and
    // resizing can shift its top edge: move, size, then settle the corner.
    win.set_position(pos)?;
    win.set_size(size)?;
    win.set_position(pos)
}

/// Remembers the window's place; `look` is called from the cursor poller.
pub struct Keeper {
    /// What the file holds, or where a lost window was brought back to. That
    /// spot isn't saved until the user moves it, so the old one still counts
    /// when its screen returns.
    kept: Option<Rect>,
    seen: Option<Rect>,
    next: Instant,
}

impl Keeper {
    /// Put the window back where it was left.
    pub fn restore(win: &WebviewWindow) -> Keeper {
        let saved: Option<Rect> = path(win)
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|s| serde_json::from_str(&s).ok())
            .filter(Rect::usable);
        let kept = saved.map(|saved| {
            let area = |m: &tauri::Monitor| Rect::new(m.work_area().position, m.work_area().size, m.scale_factor());
            let screens: Vec<Rect> = win.available_monitors().unwrap_or_default().iter().map(area).collect();
            let main = win.primary_monitor().ok().flatten().as_ref().map(area).or(screens.first().copied());
            let at = saved.fit(&screens, main);
            let r = put(win, &at);
            crate::diag_line(&format!("place saved={saved:?} opened={at:?} -> {r:?}"));
            at
        });
        Keeper { kept, seen: None, next: Instant::now() + LOOK }
    }

    /// `framed`: a title bar is showing (signing in), which isn't the
    /// avatar's own size.
    pub fn look(&mut self, win: &WebviewWindow, framed: bool) {
        if Instant::now() < self.next {
            return;
        }
        self.next = Instant::now() + LOOK;
        let now = if framed { None } else { current(win) };
        if let Some(at) = self.settled(now) {
            save(win, &at);
        }
    }

    /// The place to save, once it is new and has held still for two looks.
    fn settled(&mut self, now: Option<Rect>) -> Option<Rect> {
        let before = std::mem::replace(&mut self.seen, now);
        let at = now.filter(|_| before == now)?;
        if self.kept.is_some_and(|k| k.near(&at)) {
            return None;
        }
        self.kept = Some(at);
        Some(at)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: f64, y: f64, width: f64, height: f64) -> Rect {
        Rect { x, y, width, height }
    }

    const MAIN: Rect = Rect { x: 0.0, y: 25.0, width: 1440.0, height: 875.0 };
    const LEFT: Rect = Rect { x: -1920.0, y: 0.0, width: 1920.0, height: 1080.0 };

    #[test]
    fn opens_exactly_where_it_was_left() {
        for at in [
            rect(900.0, 200.0, 500.0, 640.0),
            rect(-1500.0, 100.0, 420.0, 640.0),  // another screen
            rect(-200.0, 100.0, 420.0, 640.0),   // across two screens
            rect(1200.0, 500.0, 420.0, 640.0),   // partly off the edge on purpose
        ] {
            assert_eq!(at.fit(&[MAIN, LEFT], Some(MAIN)), at);
        }
    }

    #[test]
    fn comes_back_when_its_screen_is_gone() {
        let at = rect(-1500.0, 100.0, 420.0, 640.0);
        assert_eq!(at.fit(&[MAIN], Some(MAIN)), rect(0.0, 100.0, 420.0, 640.0));
        let huge = rect(5000.0, 5000.0, 2000.0, 1500.0);
        assert_eq!(huge.fit(&[MAIN], Some(MAIN)), MAIN);
    }

    #[test]
    fn stays_put_when_no_screen_is_known() {
        let at = rect(10.0, 10.0, 420.0, 640.0);
        assert_eq!(at.fit(&[], None), at);
    }

    #[test]
    fn a_damaged_file_is_ignored() {
        assert!(!rect(0.0, 0.0, 0.0, 640.0).usable());
        assert!(!rect(f64::NAN, 0.0, 420.0, 640.0).usable());
        assert!(rect(-1500.0, 0.0, 420.0, 640.0).usable());
    }

    #[test]
    fn saves_once_the_window_holds_still() {
        let (a, b) = (rect(0.0, 0.0, 420.0, 640.0), rect(50.0, 0.0, 420.0, 640.0));
        let mut k = Keeper { kept: Some(a), seen: None, next: Instant::now() };
        assert_eq!(k.settled(Some(a)), None);
        assert_eq!(k.settled(Some(a)), None); // where it opened
        assert_eq!(k.settled(Some(b)), None); // still moving
        assert_eq!(k.settled(None), None); // framed or minimised
        assert_eq!(k.settled(None), None);
        assert_eq!(k.settled(Some(b)), None);
        assert_eq!(k.settled(Some(b)), Some(b));
        assert_eq!(k.settled(Some(b)), None); // saved already
    }
}
