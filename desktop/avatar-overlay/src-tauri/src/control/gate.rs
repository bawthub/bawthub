//! Who may act and when: the switch, its expiry, Stop, and the user taking
//! over. Pure state with the clock passed in, so every rule is tested here.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

/// A bot is "working" this long after its last action. The user's own input
/// in that time takes the computer back.
const WORKING: Duration = Duration::from_secs(30);
/// Mouse travel that counts as the user's: a nudged desk doesn't.
const NUDGE: f64 = 12.0;
/// Far more than can be asked before the server stops offering a request.
const REMEMBERED: usize = 1000;
const DOUBLE_ESC: Duration = Duration::from_secs(1);

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum UserInput {
    Esc,
    /// Any other key, button or scroll.
    Press,
    /// Pointer position after a move.
    Move(f64, f64),
    /// Where the bot's own click or scroll put the pointer: the user's travel
    /// is measured from there.
    BotMoved(f64, f64),
}

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Ended {
    Stopped,
    TookOver,
    Expired,
    /// Input can no longer be watched, so Stop could be missed.
    WatchLost,
    /// The avatar it was allowed for is no longer shown.
    PageLeft,
}

impl Ended {
    pub fn why(self) -> &'static str {
        match self {
            Ended::Stopped => "The user stopped bot control. Don't try again unless they ask.",
            Ended::TookOver => "The user took over the mouse or keyboard, which turned bot control off.",
            Ended::Expired => "The time the user allowed is up, so bot control is off.",
            Ended::WatchLost => "Bot control turned itself off: the app could no longer watch for the user's Stop.",
            Ended::PageLeft => "Bot control is off: the companion moved to another page.",
        }
    }
}

struct Session {
    origin: String,
    until: Instant,
    bot: Option<String>,
    worked: Option<Instant>,
    /// Where the pointer was last seen, also between actions.
    pointer: Option<(f64, f64)>,
    moved_from: Option<(f64, f64)>,
}

impl Session {
    fn working(&self, now: Instant) -> bool {
        self.worked.is_some_and(|t| now.duration_since(t) <= WORKING)
    }
}

#[derive(Default)]
pub struct Gate {
    on: Option<Session>,
    esc: Option<Instant>,
    pub ended: Option<Ended>,
    /// Goes up at every start and end, so an action begun under one session
    /// can't carry on in the next.
    epoch: u64,
    /// Goes up at every page change and every end, also while off, so a yes
    /// can't take effect after something that would have ended it.
    changes: u64,
    /// Requests already run, newest last; kept across sessions.
    done: VecDeque<String>,
}

impl Gate {
    /// Take a request to run it. False when it was taken before, so nothing
    /// the page repeats can click or type twice.
    pub fn take(&mut self, request: &str) -> bool {
        if request.len() != 32 || self.done.iter().any(|d| d == request) {
            return false;
        }
        if self.done.len() == REMEMBERED {
            self.done.pop_front();
        }
        self.done.push_back(request.to_string());
        true
    }

    pub fn changes(&self) -> u64 {
        self.changes
    }

    /// Switch on, unless something changed since `changes` was read. Returns
    /// the session's ticket, as `begin` does.
    pub fn start(&mut self, changes: u64, origin: String, lasts: Duration, now: Instant) -> Option<u64> {
        if self.changes != changes {
            return None;
        }
        self.on = Some(Session { origin, until: now + lasts, bot: None, worked: None, pointer: None, moved_from: None });
        self.ended = None;
        self.esc = None;
        self.epoch += 1;
        Some(self.epoch)
    }

    /// The window is loading or has loaded a page: the avatar of the server at
    /// `avatar`, or None for any other page, also one of the same server's.
    pub fn page(&mut self, avatar: Option<&str>, now: Instant) {
        self.changes += 1;
        if self.origin(now).is_some_and(|on| Some(on) != avatar) {
            self.end(Ended::PageLeft);
        }
    }

    /// Its time is up by the wall clock; `Instant` can stand still in sleep.
    pub fn expire(&mut self, ticket: u64) {
        if self.epoch == ticket {
            self.end(Ended::Expired);
        }
    }

    pub fn is_on(&self, ticket: u64) -> bool {
        self.on.is_some() && self.epoch == ticket
    }

    pub fn end(&mut self, why: Ended) {
        self.changes += 1;
        if self.on.take().is_some() {
            self.ended = Some(why);
            self.epoch += 1;
        }
    }

    /// The origin it is on for, ending it first when its time is up.
    pub fn origin(&mut self, now: Instant) -> Option<&str> {
        if self.on.as_ref().is_some_and(|s| now >= s.until) {
            self.end(Ended::Expired);
        }
        self.on.as_ref().map(|s| s.origin.as_str())
    }

    pub fn left(&self, now: Instant) -> Option<Duration> {
        self.on.as_ref().map(|s| s.until.saturating_duration_since(now))
    }

    /// The bot at work: named for as long as the user's own input would take over.
    pub fn bot(&self, now: Instant) -> Option<&str> {
        self.on.as_ref().filter(|s| s.working(now)).and_then(|s| s.bot.as_deref())
    }

    /// Let `bot` act for the page at `origin`; the ticket to check while acting.
    pub fn begin(&mut self, origin: &str, bot: &str, now: Instant) -> Result<u64, &'static str> {
        match self.origin(now) {
            Some(on) if on == origin => {}
            Some(_) => return Err("Bot control is on for another BawtHub server."),
            None => return Err(self.ended.map_or("Bot control is off.", Ended::why)),
        }
        let s = self.on.as_mut().expect("checked above");
        s.bot = Some(bot.to_string());
        s.worked = Some(now);
        s.moved_from = s.pointer;
        Ok(self.epoch)
    }

    /// Still allowed? Also keeps the bot "working" through a long action.
    pub fn check(&mut self, ticket: u64, now: Instant) -> Result<(), &'static str> {
        if self.origin(now).is_none() || self.epoch != ticket {
            return Err(self.ended.map_or("Bot control is off.", Ended::why));
        }
        if let Some(s) = self.on.as_mut() {
            s.worked = Some(now);
        }
        Ok(())
    }

    /// The user's own input. True when it ended the session.
    pub fn user_input(&mut self, input: UserInput, now: Instant) -> bool {
        let Some(s) = self.on.as_mut() else { return false };
        if let UserInput::Move(x, y) | UserInput::BotMoved(x, y) = input {
            s.pointer = Some((x, y));
        }
        if let UserInput::BotMoved(x, y) = input {
            s.moved_from = Some((x, y));
            return false;
        }
        if input == UserInput::Esc {
            if self.esc.replace(now).is_some_and(|t| now.duration_since(t) <= DOUBLE_ESC) {
                self.end(Ended::Stopped);
                return true;
            }
        } else if !matches!(input, UserInput::Move(..)) {
            self.esc = None;
        }
        if !s.working(now) {
            return false;
        }
        if let UserInput::Move(x, y) = input {
            let (fx, fy) = *s.moved_from.get_or_insert((x, y));
            if (x - fx).hypot(y - fy) < NUDGE {
                return false;
            }
        }
        // The first Esc of two already takes over, so Stop never waits.
        self.end(if input == UserInput::Esc { Ended::Stopped } else { Ended::TookOver });
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const HOME: &str = "https://bawthub.example.com";
    const S: fn(u64) -> Duration = Duration::from_secs;

    fn on() -> (Gate, Instant) {
        let (mut g, t) = (Gate::default(), Instant::now());
        g.start(g.changes(), HOME.into(), S(600), t).unwrap();
        (g, t)
    }

    #[test]
    fn off_until_switched_on_and_only_for_that_server() {
        let mut g = Gate::default();
        assert!(g.begin(HOME, "a", Instant::now()).is_err());
        let (mut g, t) = on();
        assert!(g.begin("https://other.example.com", "a", t).is_err());
        assert!(g.begin(HOME, "a", t).is_ok());
        assert_eq!(g.bot(t), Some("a"));
    }

    #[test]
    fn a_yes_is_void_once_the_page_changed_or_it_was_stopped() {
        let (mut g, t) = (Gate::default(), Instant::now());
        let yes = g.changes();
        g.page(Some("https://other.example.com"), t);
        g.page(Some(HOME), t);
        assert!(g.start(yes, HOME.into(), S(600), t).is_none());
        for why in [Ended::Stopped, Ended::WatchLost] {
            let yes = g.changes();
            g.end(why);
            assert!(g.start(yes, HOME.into(), S(600), t).is_none());
        }
        assert!(g.origin(t).is_none());
    }

    #[test]
    fn leaving_the_avatar_ends_it_and_coming_back_does_not_restore_it() {
        for away in [None, Some("https://other.example.com")] {
            let (mut g, t) = on();
            let ticket = g.begin(HOME, "a", t).unwrap();
            g.page(Some(HOME), t);
            assert!(g.check(ticket, t).is_ok());
            g.page(away, t);
            assert_eq!(g.ended, Some(Ended::PageLeft));
            g.page(Some(HOME), t);
            assert!(g.check(ticket, t).is_err());
            assert!(g.begin(HOME, "a", t).is_err());
        }
    }

    #[test]
    fn expires_even_in_the_middle_of_an_action() {
        let (mut g, t) = on();
        let ticket = g.begin(HOME, "a", t + S(599)).unwrap();
        assert!(g.check(ticket, t + S(600)).is_err());
        assert_eq!(g.ended, Some(Ended::Expired));
    }

    #[test]
    fn a_stopped_action_stays_stopped_after_switching_on_again() {
        let (mut g, t) = on();
        let ticket = g.begin(HOME, "a", t).unwrap();
        g.end(Ended::Stopped);
        g.start(g.changes(), HOME.into(), S(600), t).unwrap();
        assert!(g.check(ticket, t).is_err());
    }

    #[test]
    fn the_users_own_input_takes_over_only_while_a_bot_works() {
        let (mut g, t) = on();
        assert!(!g.user_input(UserInput::Press, t));
        g.begin(HOME, "a", t).unwrap();
        assert!(!g.user_input(UserInput::Press, t + S(31)));
        g.begin(HOME, "a", t + S(40)).unwrap();
        assert!(g.user_input(UserInput::Press, t + S(41)));
        assert_eq!(g.ended, Some(Ended::TookOver));
    }

    #[test]
    fn a_bot_is_named_exactly_while_the_user_can_take_over() {
        let (mut g, t) = on();
        g.begin(HOME, "a", t).unwrap();
        assert_eq!(g.bot(t + S(30)), Some("a"));
        assert_eq!(g.bot(t + S(31)), None);
        assert!(!g.user_input(UserInput::Press, t + S(31)));
        g.begin(HOME, "a", t + S(40)).unwrap();
        assert_eq!(g.bot(t + S(40)), Some("a"));
    }

    #[test]
    fn a_nudge_is_not_a_takeover_but_a_move_is() {
        let (mut g, t) = on();
        g.begin(HOME, "a", t).unwrap();
        assert!(!g.user_input(UserInput::Move(100.0, 100.0), t));
        assert!(!g.user_input(UserInput::Move(105.0, 100.0), t));
        assert!(g.user_input(UserInput::Move(115.0, 100.0), t));
    }

    #[test]
    fn the_bots_own_move_is_not_the_users() {
        let (mut g, t) = on();
        g.begin(HOME, "a", t).unwrap();
        assert!(!g.user_input(UserInput::Move(100.0, 100.0), t));
        assert!(!g.user_input(UserInput::BotMoved(900.0, 500.0), t));
        // Windows repeats the position when a window changes under the pointer.
        assert!(!g.user_input(UserInput::Move(900.0, 500.0), t));
        assert!(g.user_input(UserInput::Move(930.0, 500.0), t));
    }

    #[test]
    fn one_big_move_after_a_new_action_is_a_takeover() {
        let (mut g, t) = on();
        g.begin(HOME, "a", t).unwrap();
        g.user_input(UserInput::BotMoved(100.0, 100.0), t);
        // A key press moves nothing: the pointer is still where the click left it.
        g.begin(HOME, "a", t).unwrap();
        assert!(g.user_input(UserInput::Move(160.0, 160.0), t));
    }

    #[test]
    fn moves_while_no_bot_works_do_not_count_later() {
        let (mut g, t) = on();
        g.begin(HOME, "a", t).unwrap();
        g.user_input(UserInput::BotMoved(100.0, 100.0), t);
        assert!(!g.user_input(UserInput::Move(500.0, 500.0), t + S(31)));
        g.begin(HOME, "a", t + S(40)).unwrap();
        assert!(!g.user_input(UserInput::Move(505.0, 500.0), t + S(41)));
    }

    #[test]
    fn the_wall_clock_ends_only_its_own_session() {
        let (mut g, t) = on();
        let old = g.begin(HOME, "a", t).unwrap();
        g.end(Ended::Stopped);
        let new = g.start(g.changes(), HOME.into(), WORKING, t).unwrap();
        g.expire(old);
        assert!(g.is_on(new));
        g.expire(new);
        assert_eq!(g.ended, Some(Ended::Expired));
    }

    #[test]
    fn a_request_runs_once_even_after_switching_on_again() {
        let (mut g, t) = on();
        let id = "a".repeat(32);
        assert!(g.take(&id));
        assert!(!g.take(&id));
        g.end(Ended::Stopped);
        g.start(g.changes(), HOME.into(), WORKING, t).unwrap();
        assert!(!g.take(&id));
        assert!(g.take(&"b".repeat(32)));
        assert!(!g.take(""));
    }

    #[test]
    fn esc_twice_stops_even_when_no_bot_is_working() {
        let (mut g, t) = on();
        assert!(!g.user_input(UserInput::Esc, t));
        assert!(!g.user_input(UserInput::Esc, t + S(3)));
        assert!(g.user_input(UserInput::Esc, t + S(4)));
        assert_eq!(g.ended, Some(Ended::Stopped));
    }

    #[test]
    fn another_key_between_two_escs_is_not_a_stop() {
        let (mut g, t) = on();
        g.user_input(UserInput::Esc, t);
        g.user_input(UserInput::Press, t);
        assert!(!g.user_input(UserInput::Esc, t));
    }
}
