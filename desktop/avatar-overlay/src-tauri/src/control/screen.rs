//! Screenshots of the main display, small enough for a model to read, and the
//! way back from a point in one to a point on the screen.

use std::io::Cursor;
use xcap::image::{codecs::jpeg::JpegEncoder, imageops, DynamicImage, RgbaImage};

const LONGEST: u32 = 1440;
const QUALITY: u8 = 75;
/// Cells of the coarse copy two screens are compared by.
const GRID: (u32, u32) = (96, 54);
const CELL_CHANGED: u8 = 10;

/// Where a screenshot's pixels lie on the screen, in input coordinates.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Map {
    pub left: i32,
    pub top: i32,
    pub screen: (u32, u32),
    pub shot: (u32, u32),
}

impl Map {
    pub fn point(&self, x: u32, y: u32) -> Option<(i32, i32)> {
        if x >= self.shot.0 || y >= self.shot.1 {
            return None;
        }
        let at = |v: u32, shot: u32, screen: u32| ((v as f64 + 0.5) * screen as f64 / shot as f64) as i32;
        Some((self.left + at(x, self.shot.0, self.screen.0), self.top + at(y, self.shot.1, self.screen.1)))
    }
}

pub struct Frame {
    image: RgbaImage,
    grid: Vec<u8>,
    left: i32,
    top: i32,
    screen: (u32, u32),
}

fn fit(w: u32, h: u32) -> (u32, u32) {
    let longest = w.max(h);
    if longest <= LONGEST {
        return (w, h);
    }
    let scale = |v: u32| ((v as u64 * LONGEST as u64 / longest as u64) as u32).max(1);
    (scale(w), scale(h))
}

pub fn grab() -> Result<Frame, String> {
    let no = |e: xcap::XCapError| format!("Couldn't see the screen: {e}");
    let all = xcap::Monitor::all().map_err(no)?;
    let main = all.into_iter().find(|m| m.is_primary().unwrap_or(false)).ok_or("No main display found.")?;
    let image = main.capture_image().map_err(|e| format!("{}. It may be locked or asleep.", no(e)))?;
    if image.width() == 0 || image.height() == 0 {
        return Err("Couldn't see the screen. It may be locked or asleep.".into());
    }
    let grid = DynamicImage::ImageRgba8(imageops::thumbnail(&image, GRID.0, GRID.1)).into_luma8().into_raw();
    Ok(Frame {
        grid,
        left: main.x().map_err(no)?,
        top: main.y().map_err(no)?,
        screen: (main.width().map_err(no)?, main.height().map_err(no)?),
        image,
    })
}

/// A window's left, top, right and bottom, in input coordinates.
pub type Area = (f64, f64, f64, f64);

/// Whether anything changed outside `ours`: the avatar moves all the time, and
/// that says nothing about what the bot did.
fn differs(a: &[u8], b: &[u8], ours: impl Fn(usize) -> bool) -> bool {
    a.len() != b.len() || a.iter().zip(b).enumerate().any(|(i, (a, b))| a.abs_diff(*b) > CELL_CHANGED && !ours(i))
}

impl Frame {
    pub fn differs(&self, other: &Frame, ours: &[Area]) -> bool {
        let (w, h) = (self.screen.0 as f64 / GRID.0 as f64, self.screen.1 as f64 / GRID.1 as f64);
        differs(&self.grid, &other.grid, |i| {
            let left = self.left as f64 + (i as u32 % GRID.0) as f64 * w;
            let top = self.top as f64 + (i as u32 / GRID.0) as f64 * h;
            ours.iter().any(|o| left < o.2 && left + w > o.0 && top < o.3 && top + h > o.1)
        })
    }

    pub fn jpeg(&self) -> Result<(Vec<u8>, Map), String> {
        let shot = fit(self.image.width(), self.image.height());
        let small = imageops::resize(&self.image, shot.0, shot.1, imageops::FilterType::Triangle);
        let mut out = Cursor::new(Vec::new());
        DynamicImage::ImageRgba8(small)
            .into_rgb8()
            .write_with_encoder(JpegEncoder::new_with_quality(&mut out, QUALITY))
            .map_err(|e| e.to_string())?;
        Ok((out.into_inner(), Map { left: self.left, top: self.top, screen: self.screen, shot }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_point_in_the_picture_lands_on_the_same_spot_of_the_screen() {
        let m = Map { left: 0, top: 0, screen: (3840, 2160), shot: (1440, 810) };
        assert_eq!(m.point(720, 405), Some((1921, 1081)));
        assert_eq!(m.point(1439, 809), Some((3838, 2158)));
        assert_eq!(m.point(1440, 0), None);
    }

    #[test]
    fn a_retina_picture_maps_to_points() {
        // 2880x1800 pixels captured, 1440x900 points on the screen.
        assert_eq!(fit(2880, 1800), (1440, 900));
        let m = Map { left: 0, top: 0, screen: (1440, 900), shot: (1440, 900) };
        assert_eq!(m.point(10, 20), Some((10, 20)));
    }

    #[test]
    fn small_screens_are_not_enlarged() {
        assert_eq!(fit(1280, 720), (1280, 720));
    }

    #[test]
    fn noise_is_not_a_change() {
        assert!(!differs(&[100, 100], &[105, 95], |_| false));
        assert!(differs(&[100, 100], &[100, 160], |_| false));
    }

    #[test]
    fn the_avatar_moving_is_not_a_change() {
        let frame = |lit: Option<usize>| {
            let mut grid = vec![0; (GRID.0 * GRID.1) as usize];
            if let Some(i) = lit {
                grid[i] = 200;
            }
            Frame { image: RgbaImage::new(1, 1), grid, left: 0, top: 0, screen: (1920, 1080) }
        };
        // Cells are 20 points wide and high; the window covers columns 5 to 25.
        let avatar = [(110.0, 70.0, 510.0, 700.0)];
        let row = |r: usize, column: usize| Some(r * GRID.0 as usize + column);
        assert!(!frame(None).differs(&frame(row(10, 5)), &avatar));
        assert!(!frame(None).differs(&frame(row(10, 25)), &avatar));
        assert!(frame(None).differs(&frame(row(10, 26)), &avatar));
        assert!(frame(None).differs(&frame(row(40, 10)), &avatar));
        assert!(frame(None).differs(&frame(row(10, 5)), &[]));
    }
}
