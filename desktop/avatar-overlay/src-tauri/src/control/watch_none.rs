//! Bot control isn't built for this system.

use super::Seen;

pub struct Watch;

impl Watch {
    pub fn start(_seen: Seen) -> Result<Watch, String> {
        Err("Bots can only use Windows and Mac computers for now.".into())
    }
}
