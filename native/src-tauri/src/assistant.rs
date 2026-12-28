//! Outbound model requests and OS credential storage. This module never reads files;
//! the page sends only the messages and retrieved excerpts the person chose to use.
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::Read;
use std::time::Duration;
use tauri::Url;

const SERVICE: &str = "com.notework.assistant";
const MAX_RESPONSE: u64 = 16 * 1024 * 1024;

#[derive(Deserialize)]
pub struct Message {
    role: String,
    content: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRequest {
    provider: String,
    endpoint: String,
    model: String,
    credential: Option<String>,
    messages: Vec<Message>,
}

// keyring has no default store on iOS, so iOS uses the keychain's protected data store.
#[cfg(not(target_os = "ios"))]
type Entry = keyring::Entry;
#[cfg(target_os = "ios")]
type Entry = keyring_core::Entry;

fn entry(id: &str) -> Result<Entry, String> {
    let id = id.trim();
    if id.is_empty() || id.len() > 200 || id.chars().any(char::is_control) {
        return Err("credential reference is invalid.".into());
    }
    #[cfg(target_os = "ios")]
    {
        static STORE: std::sync::OnceLock<Result<(), String>> = std::sync::OnceLock::new();
        STORE.get_or_init(|| {
            apple_native_keyring_store::protected::Store::new()
                .map(|store| keyring_core::set_default_store(store))
                .map_err(|error| error.to_string())
        }).clone().map_err(|error| format!("credential store is unavailable: {error}"))?;
    }
    Entry::new(SERVICE, id)
        .map_err(|error| format!("credential store is unavailable: {error}"))
}

#[tauri::command]
pub fn assistant_credential_set(id: String, secret: String) -> Result<(), String> {
    if secret.is_empty() {
        return Err("credential must not be empty.".into());
    }
    entry(&id)?
        .set_password(&secret)
        .map_err(|error| format!("credential could not be saved: {error}"))
}

#[tauri::command]
pub fn assistant_credential_exists(id: String) -> Result<bool, String> {
    match entry(&id)?.get_password() {
        Ok(_) => Ok(true),
        Err(keyring::Error::NoEntry) => Ok(false),
        Err(error) => Err(format!("credential could not be checked: {error}")),
    }
}

#[tauri::command]
pub fn assistant_credential_delete(id: String) -> Result<(), String> {
    match entry(&id)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(format!("credential could not be deleted: {error}")),
    }
}

fn endpoint(base: &str, route: &str) -> Result<String, String> {
    let parsed =
        Url::parse(base.trim()).map_err(|_| "model endpoint is not a valid URL.".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err("model endpoint must use http or https.".into());
    }
    if parsed.scheme() == "http"
        && !matches!(parsed.host_str(), Some("127.0.0.1" | "localhost" | "::1"))
    {
        return Err("unencrypted model endpoints are allowed only on this computer.".into());
    }
    Ok(format!("{}{}", base.trim().trim_end_matches('/'), route))
}

fn request_chat(request: ChatRequest) -> Result<String, String> {
    if request.model.trim().is_empty() {
        return Err("model name is required.".into());
    }
    if request.messages.is_empty()
        || request
            .messages
            .iter()
            .any(|message| !matches!(message.role.as_str(), "system" | "user" | "assistant"))
    {
        return Err("chat messages are invalid.".into());
    }
    let (url, body) = match request.provider.as_str() {
        "ollama" => (
            endpoint(&request.endpoint, "/api/chat")?,
            json!({
                "model": request.model, "messages": request.messages.iter().map(|message| json!({ "role": message.role, "content": message.content })).collect::<Vec<_>>(), "stream": false
            }),
        ),
        "openai-compatible" => (
            endpoint(&request.endpoint, "/chat/completions")?,
            json!({
                "model": request.model, "messages": request.messages.iter().map(|message| json!({ "role": message.role, "content": message.content })).collect::<Vec<_>>(), "stream": false
            }),
        ),
        "anthropic" => (
            endpoint(&request.endpoint, "/messages")?,
            json!({
                "model": request.model,
                "system": request.messages.iter().filter(|message| message.role == "system").map(|message| message.content.as_str()).collect::<Vec<_>>().join("\n\n"),
                "messages": request.messages.iter().filter(|message| message.role != "system").map(|message| json!({ "role": message.role, "content": message.content })).collect::<Vec<_>>(),
                "max_tokens": 4096, "stream": false
            }),
        ),
        _ => return Err("model provider is not supported.".into()),
    };
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(180))
        .redirects(0)
        .build();
    let mut call = agent.post(&url).set("Content-Type", "application/json");
    if let Some(reference) = request.credential.filter(|value| !value.is_empty()) {
        let secret = entry(&reference)?
            .get_password()
            .map_err(|error| match error {
                keyring::Error::NoEntry => {
                    "this connection's credential is missing. add it in model connections."
                        .to_string()
                }
                other => format!("credential could not be read: {other}"),
            })?;
        if request.provider == "anthropic" {
            call = call
                .set("x-api-key", &secret)
                .set("anthropic-version", "2023-06-01");
        } else {
            call = call.set("Authorization", &format!("Bearer {secret}"));
        }
    }
    let response = match call.send_json(body) {
        Ok(response) => response,
        Err(ureq::Error::Status(code, response)) => {
            let detail = response.into_string().unwrap_or_default();
            return Err(format!(
                "model endpoint returned HTTP {code}: {}",
                detail.chars().take(500).collect::<String>()
            ));
        }
        Err(error) => return Err(format!("model endpoint could not be reached: {error}")),
    };
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(MAX_RESPONSE + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("model response could not be read: {error}"))?;
    if bytes.len() as u64 > MAX_RESPONSE {
        return Err("model response is too large.".into());
    }
    let value: Value = serde_json::from_slice(&bytes)
        .map_err(|_| "model endpoint returned invalid JSON.".to_string())?;
    let content = if request.provider == "ollama" {
        value.pointer("/message/content").and_then(Value::as_str)
    } else if request.provider == "anthropic" {
        value
            .get("content")
            .and_then(Value::as_array)
            .and_then(|blocks| blocks.iter().find(|block| block["type"] == "text"))
            .and_then(|block| block.get("text"))
            .and_then(Value::as_str)
    } else {
        value
            .pointer("/choices/0/message/content")
            .and_then(Value::as_str)
    };
    content
        .map(str::to_string)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "model endpoint returned no assistant message.".into())
}

#[tauri::command]
pub async fn assistant_chat(request: ChatRequest) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || request_chat(request))
        .await
        .map_err(|error| format!("model request stopped: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleartext_endpoints_stay_on_this_computer() {
        assert_eq!(
            endpoint("http://127.0.0.1:11434", "/api/chat").unwrap(),
            "http://127.0.0.1:11434/api/chat"
        );
        assert!(endpoint("http://example.com/v1", "/chat/completions").is_err());
        assert!(endpoint("file:///tmp/model", "/chat").is_err());
        assert_eq!(
            endpoint("https://example.com/v1/", "/chat/completions").unwrap(),
            "https://example.com/v1/chat/completions"
        );
    }
}
