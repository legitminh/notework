//! Google Drive and OneDrive login for the native app. The consent page opens in the
//! system browser, which returns to a one-time loopback address that only this command
//! listens on (RFC 8252). The page then exchanges the code with `cloud_token`: Google's
//! through the login relay, which holds the Desktop client's secret, and Microsoft's
//! directly, since a native Microsoft login is a public client. Only these endpoints
//! can be reached, and replies go back to the page unchanged (src/lib/cloud/auth.ts).
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::time::{Duration, Instant};

const RELAY: &str = "https://notework-github-login.totallylegitperson-example.workers.dev";
const MICROSOFT_TOKEN: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/token";

fn authorize_url(provider: &str) -> Result<(&'static str, &'static str), String> {
    // Google registers loopback by IP; Microsoft matches http://localhost on any port.
    match provider {
        "google" => Ok(("https://accounts.google.com/o/oauth2/v2/auth", "127.0.0.1")),
        "microsoft" => Ok(("https://login.microsoftonline.com/common/oauth2/v2.0/authorize", "localhost")),
        _ => Err("TypeError: unknown cloud drive.".into()),
    }
}

const PAGE: &str = "<!doctype html><meta charset=utf-8><title>Notework</title>\
<body style=\"font:16px system-ui;margin:3em\"><p>you can close this tab and return to Notework.</p>";

/// Wait for the provider to send the browser back with `?code=` (or `?error=`).
fn receive(listener: TcpListener, redirect: String) -> Result<String, String> {
    listener.set_nonblocking(true).map_err(|_| "UnknownError: could not wait for the login.".to_string())?;
    let deadline = Instant::now() + Duration::from_secs(300);
    loop {
        if Instant::now() > deadline {
            return Err("TimeoutError: the login took too long. start it again.".into());
        }
        let (mut stream, _) = match listener.accept() {
            Ok(connection) => connection,
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(150));
                continue;
            }
            Err(_) => return Err("UnknownError: could not receive the login.".into()),
        };
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let mut buffer = [0u8; 8192];
        let mut request = Vec::new();
        while !request.windows(4).any(|window| window == b"\r\n\r\n") && request.len() < buffer.len() {
            match stream.read(&mut buffer) {
                Ok(0) | Err(_) => break,
                Ok(read) => request.extend_from_slice(&buffer[..read]),
            }
        }
        let line = String::from_utf8_lossy(&request).lines().next().unwrap_or_default().to_string();
        let target = line.split(' ').nth(1).unwrap_or_default();
        let reply = tauri::Url::parse(&format!("http://loopback{target}")).ok().and_then(|url| {
            let query: HashMap<String, String> = url.query_pairs().into_owned().collect();
            (url.path() == "/" && (query.contains_key("code") || query.contains_key("error"))).then_some(query)
        });
        let Some(query) = reply else {
            // Browsers also ask for /favicon.ico and the like. Keep waiting for the real return.
            let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            continue;
        };
        let _ = stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{PAGE}", PAGE.len()).as_bytes());
        let mut reply = serde_json::Map::new();
        for key in ["code", "state", "error"] {
            if let Some(value) = query.get(key) {
                reply.insert(key.into(), value.clone().into());
            }
        }
        reply.insert("redirect_uri".into(), redirect.into());
        return Ok(serde_json::Value::Object(reply).to_string());
    }
}

#[tauri::command]
pub async fn cloud_login(provider: String, params: HashMap<String, String>) -> Result<String, String> {
    let (authorize, host) = authorize_url(&provider)?;
    const ALLOWED: [&str; 9] = ["client_id", "response_type", "scope", "state", "code_challenge", "code_challenge_method",
        "access_type", "prompt", "include_granted_scopes"];
    if params.keys().any(|key| !ALLOWED.contains(&key.as_str())) {
        return Err("TypeError: unexpected cloud login field.".into());
    }
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|_| "UnknownError: could not start the login.".to_string())?;
    let port = listener.local_addr().map_err(|_| "UnknownError: could not start the login.".to_string())?.port();
    let redirect = format!("http://{host}:{port}");
    let mut query: Vec<(String, String)> = params.into_iter().collect();
    query.push(("redirect_uri".into(), redirect.clone()));
    let url = tauri::Url::parse_with_params(authorize, &query).map_err(|_| "TypeError: invalid cloud login.".to_string())?;
    tauri_plugin_opener::open_url(url.as_str(), None::<&str>).map_err(|_| "UnknownError: could not open the browser.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || receive(listener, redirect))
        .await
        .map_err(|_| "UnknownError: the login stopped.".to_string())?
}

#[tauri::command]
pub async fn cloud_token(provider: String, params: HashMap<String, String>) -> Result<String, String> {
    let url = match provider.as_str() {
        "google" => format!("{RELAY}/google/token"),
        "microsoft" => MICROSOFT_TOKEN.to_string(),
        _ => return Err("TypeError: unknown cloud drive.".into()),
    };
    const ALLOWED: [&str; 6] = ["client_id", "grant_type", "code", "code_verifier", "redirect_uri", "refresh_token"];
    if params.keys().any(|key| !ALLOWED.contains(&key.as_str())) {
        return Err("TypeError: unexpected cloud login field.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let form: Vec<(&str, &str)> = params.iter().map(|(key, value)| (key.as_str(), value.as_str())).collect();
        let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(15)).redirects(0).build();
        match agent.post(&url).set("Accept", "application/json").set("User-Agent", "Notework").send_form(&form) {
            Ok(response) => response.into_string().map_err(|_| "NetworkError: the login sent an unreadable reply.".to_string()),
            // Refused codes and refresh tokens come back as JSON with HTTP 400; the page reads the error.
            Err(ureq::Error::Status(400 | 401, response)) => response.into_string().map_err(|_| "NetworkError: the login sent an unreadable reply.".to_string()),
            Err(ureq::Error::Status(code, _)) => Err(format!("NetworkError: the login failed (HTTP {code}). try again.")),
            Err(_) => Err("NetworkError: could not reach the login service. check your connection and try again.".into()),
        }
    })
    .await
    .map_err(|_| "UnknownError: the login request stopped.".to_string())?
}
