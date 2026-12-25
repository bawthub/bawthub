//! "ctrl+shift+t" as keys to press, and the few chords no bot may press.

use enigo::Key;

fn named(name: &str) -> Option<Key> {
    Some(match name {
        "ctrl" | "control" => Key::Control,
        "alt" | "option" => Key::Alt,
        "shift" => Key::Shift,
        "cmd" | "command" | "win" | "super" | "meta" => Key::Meta,
        "enter" | "return" => Key::Return,
        "esc" | "escape" => Key::Escape,
        "tab" => Key::Tab,
        "space" => Key::Space,
        "backspace" => Key::Backspace,
        "delete" | "del" => Key::Delete,
        "up" => Key::UpArrow,
        "down" => Key::DownArrow,
        "left" => Key::LeftArrow,
        "right" => Key::RightArrow,
        "home" => Key::Home,
        "end" => Key::End,
        "pageup" => Key::PageUp,
        "pagedown" => Key::PageDown,
        "f1" => Key::F1,
        "f2" => Key::F2,
        "f3" => Key::F3,
        "f4" => Key::F4,
        "f5" => Key::F5,
        "f6" => Key::F6,
        "f7" => Key::F7,
        "f8" => Key::F8,
        "f9" => Key::F9,
        "f10" => Key::F10,
        "f11" => Key::F11,
        "f12" => Key::F12,
        "plus" => Key::Unicode('+'),
        _ => {
            let mut chars = name.chars();
            let one = chars.next()?;
            if chars.next().is_some() {
                return None;
            }
            Key::Unicode(one)
        }
    })
}

fn is_modifier(key: Key) -> bool {
    matches!(key, Key::Control | Key::Alt | Key::Shift | Key::Meta)
}

/// Locking, logging out and force-quitting are the user's.
fn refused(held: &[Key], last: Key) -> bool {
    let has = |k| held.contains(&k);
    if cfg!(target_os = "macos") {
        (last == Key::Unicode('q') && has(Key::Meta) && (has(Key::Control) || has(Key::Shift)))
            || (last == Key::Escape && has(Key::Meta) && has(Key::Alt))
    } else {
        (last == Key::Unicode('l') && has(Key::Meta))
            || (last == Key::Delete && has(Key::Control) && has(Key::Alt))
    }
}

/// The modifiers to hold, then the key to press.
pub fn parse(chord: &str) -> Result<(Vec<Key>, Key), String> {
    let mut keys = Vec::new();
    for part in chord.split('+') {
        let part = part.trim().to_lowercase();
        keys.push(named(&part).ok_or_else(|| format!("Unknown key in \"{chord}\". Use names like ctrl+s, enter or pagedown."))?);
    }
    let last = keys.pop().ok_or("No key given.")?;
    if keys.iter().any(|k| !is_modifier(*k)) {
        return Err(format!("\"{chord}\" has more than one key that isn't ctrl, alt, shift or cmd."));
    }
    if refused(&keys, last) {
        return Err("Locking, logging out and force-quitting are left to the user.".into());
    }
    Ok((keys, last))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_chords_and_single_keys() {
        assert_eq!(parse("Ctrl+Shift+T").unwrap(), (vec![Key::Control, Key::Shift], Key::Unicode('t')));
        assert_eq!(parse("enter").unwrap(), (vec![], Key::Return));
        assert_eq!(parse("cmd").unwrap(), (vec![], Key::Meta));
    }

    #[test]
    fn refuses_unknown_and_double_keys() {
        assert!(parse("ctrl+banana").is_err());
        assert!(parse("a+b").is_err());
        assert!(parse("").is_err());
    }

    #[test]
    fn leaves_locking_to_the_user() {
        let lock = if cfg!(target_os = "macos") { "ctrl+cmd+q" } else { "win+l" };
        assert!(parse(lock).is_err());
        assert!(parse("ctrl+q").is_ok());
    }
}
