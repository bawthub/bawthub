//! TASK-3949: sign the window in through the default browser. Google refuses
//! to sign in inside an app's window and macOS offers no passkeys there, so
//! the person signs in in their browser and the server gives this app a
//! session of its own (frontend/server/routes/shellHandoff.ts, RFC 8252):
//! the browser brings a one-time code to a port only this computer can reach,
//! and the app trades it, with a secret it never sent, for the session.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use sha2::{Digest, Sha256};
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tauri::webview::Cookie;

const WAIT: Duration = Duration::from_secs(5 * 60);
const FAILED: &str = "Couldn't sign in through your browser. Try again.";

/// The latest try; an earlier one still waiting gives up.
static TRY: AtomicU64 = AtomicU64::new(0);

/// Drop a sign-in still waiting: the window moved to another server.
pub fn cancel() {
    TRY.fetch_add(1, Ordering::SeqCst);
}

fn is_current(this_try: u64) -> bool {
    TRY.load(Ordering::SeqCst) == this_try
}

/// The code out of a request line like `GET /?code=abc HTTP/1.1`.
fn code_in(line: &str) -> Option<&str> {
    let code = line.strip_prefix("GET /?code=")?.split([' ', '&']).next()?;
    let ok = code.len() == 43 && code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    ok.then_some(code)
}

/// Wait for the browser to bring the code. None once a newer try took over.
fn wait_for_code(listener: TcpListener, this_try: u64) -> Result<Option<String>, String> {
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let until = Instant::now() + WAIT;
    while Instant::now() < until {
        if !is_current(this_try) {
            return Ok(None);
        }
        let Ok((mut stream, _)) = listener.accept() else {
            std::thread::sleep(Duration::from_millis(100));
            continue;
        };
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
        let mut line = String::new();
        let _ = BufReader::new(std::io::Read::take(&stream, 2048)).read_line(&mut line);
        let code = code_in(&line).map(str::to_string);
        let (status, text) = match code {
            Some(_) => ("200 OK", "You can close this tab and go back to the avatar."),
            None => ("404 Not Found", "Nothing here."),
        };
        let page = format!(
            "<!doctype html><meta charset=utf-8><title>BawtHub Avatar</title><body style=\"font:16px/1.5 system-ui;background:#0b1020;color:#eee;padding:2rem;text-align:center\"><h2>{}</h2><p>{text}</p>",
            if code.is_some() { "Almost done" } else { "BawtHub Avatar" }
        );
        let _ = write!(
            stream,
            "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{page}",
            page.len()
        );
        if code.is_some() {
            return Ok(code);
        }
    }
    Err("Nobody signed in for a while, so this stopped waiting. Try again.".into())
}

/// For asking the server something outside the web view. It follows no
/// redirect, so cookies sent along stay with that server.
pub fn client(timeout: Duration) -> reqwest::Result<reqwest::Client> {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).timeout(timeout).build()
}

/// Trade the code for the app's session cookies.
async fn claim(origin: &str, code: &str, verifier: &str) -> Result<Vec<Cookie<'static>>, String> {
    let reply = client(Duration::from_secs(20))
        .map_err(|e| e.to_string())?
        .post(format!("{origin}/api/shell/handoff/claim"))
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(format!("code={code}&verifier={verifier}"))
        .send()
        .await
        .map_err(|e| {
            crate::diag_line(&format!("sign-in claim failed: {e}"));
            FAILED.to_string()
        })?;
    if !reply.status().is_success() {
        crate::diag_line(&format!("sign-in claim refused: {}", reply.status()));
        return Err(FAILED.into());
    }
    let host = tauri::Url::parse(origin).ok().and_then(|u| u.host_str().map(str::to_string)).ok_or(FAILED)?;
    let cookies: Vec<_> = reply
        .headers()
        .get_all("set-cookie")
        .iter()
        .filter_map(|v| Cookie::parse(v.to_str().ok()?.to_string()).ok())
        .map(|mut c| {
            c.set_domain(host.clone());
            c
        })
        .collect();
    if cookies.is_empty() { Err(FAILED.into()) } else { Ok(cookies) }
}

/// The page asks before offering it; apps without it reject the command.
#[tauri::command]
pub fn can_browser_sign_in() -> bool {
    true
}

/// Keep the session and show the avatar, unless this try was dropped. Runs on
/// the main thread. Setting a cookie on a Mac lets other events in while it
/// waits, so the try is checked again right before the window moves.
fn finish(window: &tauri::WebviewWindow, origin: &str, cookies: Vec<Cookie<'static>>, this_try: u64) -> Result<(), String> {
    for cookie in cookies {
        if !is_current(this_try) {
            return Ok(());
        }
        window.set_cookie(cookie).map_err(|e| e.to_string())?;
    }
    if !is_current(this_try) {
        return Ok(());
    }
    crate::diag_line("signed in through the browser");
    crate::open_avatar(window, origin)?;
    let _ = window.set_focus();
    Ok(())
}

/// Sign in to the window's server through the default browser, then show the
/// avatar. Returns early, without an error, when a newer try or a switch to
/// another server replaced this one.
#[tauri::command]
pub async fn browser_sign_in(app: tauri::AppHandle, window: tauri::WebviewWindow) -> Result<(), String> {
    // Before reading the server, so a switch from here on drops this try.
    let this_try = TRY.fetch_add(1, Ordering::SeqCst) + 1;
    let origin = crate::current_server(&app).ok_or(crate::BAD_ADDRESS)?;
    let mut secret = [0u8; 32];
    getrandom::fill(&mut secret).map_err(|e| e.to_string())?;
    let verifier = URL_SAFE_NO_PAD.encode(secret);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    crate::open_in_browser(&format!("{origin}/api/shell/handoff/desktop?app={challenge}.{port}"))?;
    let code = tauri::async_runtime::spawn_blocking(move || wait_for_code(listener, this_try)).await.map_err(|e| e.to_string())??;
    let Some(code) = code else { return Ok(()) };
    let cookies = match claim(&origin, &code, &verifier).await {
        Ok(cookies) => cookies,
        Err(_) if !is_current(this_try) => return Ok(()),
        Err(e) => return Err(e),
    };
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(finish(&window, &origin, cookies, this_try));
    })
    .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || rx.recv()).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_only_a_well_formed_code() {
        let code = "a".repeat(43);
        assert_eq!(code_in(&format!("GET /?code={code} HTTP/1.1")), Some(code.as_str()));
        assert_eq!(code_in(&format!("GET /?code={code}&x=1 HTTP/1.1")), Some(code.as_str()));
        for bad in ["GET / HTTP/1.1", "GET /favicon.ico HTTP/1.1", "GET /?code=short HTTP/1.1", "POST /?code=a HTTP/1.1", ""] {
            assert_eq!(code_in(bad), None, "{bad}");
        }
        assert_eq!(code_in(&format!("GET /?code={}% HTTP/1.1", "a".repeat(42))), None);
    }

    #[test]
    fn waits_past_other_requests_and_gives_way_to_a_newer_try_or_server() {
        let ask = |port: u16, path: String| {
            let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
            write!(s, "GET {path} HTTP/1.1\r\nHost: x\r\n\r\n").unwrap();
            let mut line = String::new();
            BufReader::new(s).read_line(&mut line).unwrap();
            line
        };
        let start = || {
            let this_try = TRY.fetch_add(1, Ordering::SeqCst) + 1;
            let l = TcpListener::bind(("127.0.0.1", 0)).unwrap();
            let port = l.local_addr().unwrap().port();
            (port, std::thread::spawn(move || wait_for_code(l, this_try)))
        };
        let (port, waiting) = start();
        assert!(ask(port, "/favicon.ico".into()).contains("404"));
        let code = "b".repeat(43);
        assert!(ask(port, format!("/?code={code}")).contains("200"));
        assert_eq!(waiting.join().unwrap(), Ok(Some(code)));
        let (_, old) = start();
        let (_, newer) = start();
        assert_eq!(old.join().unwrap(), Ok(None));
        cancel();
        assert_eq!(newer.join().unwrap(), Ok(None));
    }
}
