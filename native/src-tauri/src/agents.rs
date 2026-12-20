//! Agent gateway: a local MCP server (Streamable HTTP, JSON responses) for agents
//! such as Claude Code to use Notework's resources.
//!
//! The server listens only on 127.0.0.1 and is off until the person turns it on in
//! app settings → agents. Every request needs a profile's bearer token; only SHA-256
//! hashes of the tokens reach this side. This module is only the transport: each tool
//! call is handed to a Notework window, whose page runs it through the same workspace
//! code as the app and checks the profile's actions and resource access there, so
//! removed root items, hidden `.git` metadata and non-text files stay out of reach.
//! It never exposes the host filesystem: resources are only those the page resolves
//! from its own graph, below folders the person chose.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};
use std::io::Read;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{Runtime, State, WebviewWindow};

/// Largest request body accepted: a 25 MB media file, base64 encoded, fits within this.
const MAX_BODY: u64 = 40 * 1024 * 1024;
/// How long a tool call may take, including waiting for the person to approve it.
const CALL_TIMEOUT: Duration = Duration::from_secs(180);
/// How long the handshake waits for the page's instructions before using the fixed ones.
const INSTRUCTIONS_TIMEOUT: Duration = Duration::from_secs(5);
/// Tool calls allowed per profile per minute.
const CALLS_PER_MINUTE: usize = 240;
const PROTOCOL_VERSIONS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileKey {
    id: String,
    token_hash: String,
    paused: bool,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    enabled: bool,
    port: u16,
    profiles: Vec<ProfileKey>,
    /// Tools an added extension (the diary) contributes; the page runs them like the others.
    #[serde(default)]
    extra_tools: Vec<Value>,
}

#[derive(Clone, Default, Serialize)]
pub struct Status {
    running: bool,
    port: u16,
    error: Option<String>,
}

/// Runs a script in the window with the given label; false when it is gone.
type Dispatch = Box<dyn Fn(&str, &str) -> bool + Send + Sync>;

#[derive(Default)]
struct Inner {
    config: Mutex<Option<Config>>,
    server: Mutex<Option<(u16, Arc<tiny_http::Server>)>>,
    status: Mutex<Status>,
    pending: Mutex<HashMap<u64, mpsc::Sender<Value>>>,
    next: AtomicU64,
    /// Windows whose page handles agent requests, oldest first.
    windows: Mutex<Vec<String>>,
    calls: Mutex<HashMap<String, VecDeque<Instant>>>,
    dispatch: Mutex<Option<Dispatch>>,
}

#[derive(Default)]
pub struct Gateway(Arc<Inner>);

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn sha256_hex(text: &str) -> String {
    Sha256::digest(text.as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect()
}

impl Gateway {
    pub fn set_dispatch(&self, dispatch: impl Fn(&str, &str) -> bool + Send + Sync + 'static) {
        *lock(&self.0.dispatch) = Some(Box::new(dispatch));
    }

    pub fn forget_window(&self, label: &str) {
        lock(&self.0.windows).retain(|window| window != label);
    }

    fn configure(&self, config: Config) -> Status {
        let enabled = config.enabled;
        let port = config.port;
        *lock(&self.0.config) = Some(config);
        let mut server = lock(&self.0.server);
        let current = server.as_ref().map(|(port, _)| *port);
        if !enabled || current.is_some_and(|current| current != port) {
            if let Some((_, old)) = server.take() {
                old.unblock();
            }
        }
        let mut status = Status { running: false, port, error: None };
        if enabled {
            if server.is_none() {
                match tiny_http::Server::http(("127.0.0.1", port)) {
                    Ok(started) => {
                        let started = Arc::new(started);
                        *server = Some((port, started.clone()));
                        let inner = self.0.clone();
                        std::thread::spawn(move || {
                            for request in started.incoming_requests() {
                                let inner = inner.clone();
                                std::thread::spawn(move || handle(&inner, request, port));
                            }
                        });
                    }
                    Err(error) => status.error = Some(format!("port {port} could not be opened: {error}")),
                }
            }
            status.running = server.is_some();
        }
        *lock(&self.0.status) = status.clone();
        status
    }

    fn reply(&self, id: u64, response: Value) {
        if let Some(sender) = lock(&self.0.pending).remove(&id) {
            let _ = sender.send(response);
        }
    }
}

impl Inner {
    /// The built-in tools, then any an added extension contributes under a new name.
    fn tools(&self) -> Value {
        let mut list = tools();
        let extra = lock(&self.config).as_ref().map(|config| config.extra_tools.clone()).unwrap_or_default();
        if let Some(items) = list.as_array_mut() {
            for tool in extra {
                let Some(name) = tool.get("name").and_then(Value::as_str) else { continue };
                if tool.get("inputSchema").is_some_and(Value::is_object) && !items.iter().any(|item| item["name"] == name) {
                    items.push(tool);
                }
            }
        }
        list
    }

    /// The profile a bearer token belongs to, if the gateway is on.
    fn profile(&self, authorization: Option<&str>) -> Result<String, (u16, &'static str)> {
        let token = authorization
            .and_then(|value| value.strip_prefix("Bearer ").or_else(|| value.strip_prefix("bearer ")))
            .map(str::trim)
            .filter(|token| !token.is_empty())
            .ok_or((401, "missing bearer token. copy the connection command from Notework's agent settings."))?;
        let hash = sha256_hex(token);
        let config = lock(&self.config);
        let config = config.as_ref().filter(|config| config.enabled).ok_or((503, "the Notework agent gateway is off."))?;
        let profile = config
            .profiles
            .iter()
            .find(|profile| profile.token_hash.len() == hash.len() && profile.token_hash.eq_ignore_ascii_case(&hash))
            .ok_or((401, "unknown token. regenerate it in Notework's agent settings."))?;
        if profile.paused {
            return Err((403, "this agent profile is paused in Notework."));
        }
        Ok(profile.id.clone())
    }

    fn within_rate(&self, profile: &str) -> bool {
        let mut calls = lock(&self.calls);
        let recent = calls.entry(profile.to_string()).or_default();
        let now = Instant::now();
        while recent.front().is_some_and(|at| now.duration_since(*at) > Duration::from_secs(60)) {
            recent.pop_front();
        }
        if recent.len() >= CALLS_PER_MINUTE {
            return false;
        }
        recent.push_back(now);
        true
    }

    /// Hand a tool call to a Notework window and wait for its answer.
    fn call_page(&self, profile: &str, tool: &str, arguments: Value, timeout: Duration) -> Result<Value, String> {
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let (sender, receiver) = mpsc::channel();
        lock(&self.pending).insert(id, sender);
        let detail = json!({ "id": id, "profile": profile, "tool": tool, "arguments": arguments });
        let script = format!("document.dispatchEvent(new CustomEvent('notework-agent-request', {{ detail: {detail} }}));");
        let windows = lock(&self.windows).clone();
        let sent = {
            let dispatch = lock(&self.dispatch);
            dispatch.as_ref().is_some_and(|dispatch| windows.iter().any(|label| dispatch(label, &script)))
        };
        if !sent {
            lock(&self.pending).remove(&id);
            return Err("Notework has no open window to answer. open Notework and try again.".into());
        }
        receiver.recv_timeout(timeout).map_err(|_| {
            lock(&self.pending).remove(&id);
            "Notework did not answer in time.".to_string()
        })
    }

    /// What the agent is told at the handshake: built by the page from the profile's settings, the
    /// editor's directives and the person's instructions document, or the fixed text when no page answers.
    fn instructions(&self, profile: &str) -> String {
        self.call_page(profile, "instructions", json!({}), INSTRUCTIONS_TIMEOUT)
            .ok()
            .filter(|answer| answer.get("isError").and_then(Value::as_bool) != Some(true))
            .and_then(|answer| answer.get("text").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_else(|| INSTRUCTIONS.to_string())
    }
}

fn header(request: &tiny_http::Request, name: &str) -> Option<String> {
    request.headers().iter().find(|header| header.field.as_str().as_str().eq_ignore_ascii_case(name)).map(|header| header.value.as_str().to_string())
}

fn respond(request: tiny_http::Request, status: u16, body: Option<Value>, extra: &[(&str, &str)]) {
    let text = body.map(|body| body.to_string()).unwrap_or_default();
    let mut response = tiny_http::Response::from_string(text).with_status_code(status);
    let mut headers = vec![("Content-Type", "application/json"), ("Cache-Control", "no-store")];
    headers.extend_from_slice(extra);
    for (name, value) in headers {
        if let Ok(header) = tiny_http::Header::from_bytes(name.as_bytes(), value.as_bytes()) {
            response.add_header(header);
        }
    }
    let _ = request.respond(response);
}

/// Loopback hosts only, so a web page cannot reach the gateway through DNS rebinding.
fn local_host(host: &str) -> bool {
    let name = host.rsplit_once(':').map_or(host, |(name, port)| if port.chars().all(|c| c.is_ascii_digit()) { name } else { host });
    matches!(name, "127.0.0.1" | "localhost" | "[::1]")
}

fn handle(inner: &Inner, mut request: tiny_http::Request, port: u16) {
    let fail = |request, status, message: &str| respond(request, status, Some(json!({ "error": message })), &[]);
    if !header(&request, "Host").is_some_and(|host| local_host(&host)) {
        return fail(request, 403, "the agent gateway only answers on 127.0.0.1.");
    }
    // Browsers send Origin; only pages served from this computer may call.
    if let Some(origin) = header(&request, "Origin") {
        let host = origin.strip_prefix("http://").or_else(|| origin.strip_prefix("https://")).unwrap_or("");
        if !local_host(host) {
            return fail(request, 403, "requests from web pages are not allowed.");
        }
    }
    if request.url().split('?').next() != Some("/mcp") {
        return fail(request, 404, &format!("the MCP endpoint is http://127.0.0.1:{port}/mcp"));
    }
    if *request.method() != tiny_http::Method::Post {
        return respond(request, 405, Some(json!({ "error": "use POST." })), &[("Allow", "POST")]);
    }
    let profile = match inner.profile(header(&request, "Authorization").as_deref()) {
        Ok(profile) => profile,
        Err((status, message)) => {
            return respond(request, status, Some(json!({ "error": message })), &[("WWW-Authenticate", "Bearer")]);
        }
    };
    let mut body = Vec::new();
    if request.as_reader().take(MAX_BODY + 1).read_to_end(&mut body).is_err() {
        return fail(request, 400, "the request body could not be read.");
    }
    if body.len() as u64 > MAX_BODY {
        return fail(request, 413, "the request is too large.");
    }
    let message: Value = match serde_json::from_slice(&body) {
        Ok(message) => message,
        Err(_) => {
            return respond(request, 400, Some(json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "parse error" } })), &[]);
        }
    };
    if message.is_array() {
        return respond(request, 400, Some(json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32600, "message": "batches are not supported" } })), &[]);
    }
    let Some(id) = message.get("id").filter(|id| !id.is_null()).cloned() else {
        // Notifications and responses need no answer.
        return respond(request, 202, None, &[]);
    };
    let method = message.get("method").and_then(Value::as_str).unwrap_or_default();
    let params = message.get("params").cloned().unwrap_or(Value::Null);
    let outcome = match method {
        "initialize" => {
            let requested = params.get("protocolVersion").and_then(Value::as_str).unwrap_or_default();
            let version = PROTOCOL_VERSIONS.iter().find(|known| **known == requested).unwrap_or(&PROTOCOL_VERSIONS[1]);
            Ok(json!({
                "protocolVersion": version,
                "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": { "name": "notework", "title": "Notework", "version": env!("CARGO_PKG_VERSION") },
                "instructions": inner.instructions(&profile),
            }))
        }
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": inner.tools() })),
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or_default();
            let arguments = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            if !inner.tools().as_array().is_some_and(|tools| tools.iter().any(|tool| tool["name"] == name)) {
                Err((-32602, format!("unknown tool: {name}")))
            } else if !inner.within_rate(&profile) {
                Ok(tool_result("too many calls. wait a minute, then try again.", true))
            } else {
                Ok(match inner.call_page(&profile, name, arguments, CALL_TIMEOUT) {
                    Ok(answer) => {
                        let mut result = tool_result(
                            answer.get("text").and_then(Value::as_str).unwrap_or_default(),
                            answer.get("isError").and_then(Value::as_bool).unwrap_or(false),
                        );
                        // Images the page returns as MCP image blocks, after the text.
                        if let (Some(blocks), Some(content)) = (answer.get("content").and_then(Value::as_array), result["content"].as_array_mut()) {
                            content.extend(blocks.iter().filter(|block| block["type"] == "image").cloned());
                        }
                        result
                    }
                    Err(message) => tool_result(&message, true),
                })
            }
        }
        _ => Err((-32601, format!("method not found: {method}"))),
    };
    let body = match outcome {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err((code, message)) => json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }),
    };
    respond(request, 200, Some(body), &[]);
}

fn tool_result(text: &str, is_error: bool) -> Value {
    json!({ "content": [{ "type": "text", "text": text }], "isError": is_error })
}

const INSTRUCTIONS: &str = "Notework is a network of text documents and folders. Resources are named by URI, as `list`, `search`, and `retrieve` return them; `home` is the virtual root. Start with `list` (no uri) to see what this profile may use. Use `retrieve` for compact ranked knowledge and `metadata` to change tags, aliases, summaries, or retrieval inclusion without editing syntax. Only resources the person allowed are visible; some actions may wait for the person to approve them in Notework, or be refused.";

fn tools() -> Value {
    let uri = json!({ "type": "string", "description": "a resource URI from list or search" });
    let place = json!({ "type": "string", "description": "a folder URI from list or search; omit for home" });
    json!([
        {
            "name": "list",
            "title": "list resources",
            "description": "List a folder's children and directed links, or the items at home when uri is omitted. Shows only resources this profile may read.",
            "inputSchema": { "type": "object", "properties": { "uri": place }, "additionalProperties": false },
            "annotations": { "readOnlyHint": true }
        },
        {
            "name": "read",
            "title": "read file",
            "description": "Read a file. Text is returned in parts: pass offset (in characters) to continue. Images (PNG, JPEG, GIF, WebP) are returned as images; other media (video, audio, PDF, other images) return their details, and their bytes as base64 when include_base64 is true. With include_links, a text file's [[links]], \\page embeds and image pages are returned resolved to resources.",
            "inputSchema": { "type": "object", "properties": {
                "uri": uri,
                "offset": { "type": "integer", "minimum": 0 },
                "limit": { "type": "integer", "minimum": 1, "maximum": 200000 },
                "include_base64": { "type": "boolean", "default": false },
                "include_links": { "type": "boolean", "default": false }
            }, "required": ["uri"], "additionalProperties": false },
            "annotations": { "readOnlyHint": true }
        },
        {
            "name": "export_svelte",
            "title": "export as Svelte",
            "description": "Export a .ntw file or a page folder as a folder of Svelte 5 components built from Keyflow (LineText, Indent, Heading, Image, Link): a main component, one component per embedded page, and every image in assets/. Returns each file's path with its text or base64 bytes, ready to write into a Svelte project that uses @legitminh/keyflow.",
            "inputSchema": { "type": "object", "properties": { "uri": uri }, "required": ["uri"], "additionalProperties": false },
            "annotations": { "readOnlyHint": true }
        },
        {
            "name": "search",
            "title": "search",
            "description": "Search file names (in: names) or text contents (in: contents) below a folder, or everywhere this profile may read.",
            "inputSchema": { "type": "object", "properties": {
                "query": { "type": "string", "minLength": 1 },
                "in": { "type": "string", "enum": ["names", "contents"], "default": "names" },
                "uri": place,
                "limit": { "type": "integer", "minimum": 1, "maximum": 200 }
            }, "required": ["query"], "additionalProperties": false },
            "annotations": { "readOnlyHint": true }
        },
        {
            "name": "retrieve",
            "title": "retrieve knowledge",
            "description": "Return compact ranked passages from readable text. Filters by visible document metadata and leaves files with \\index[exclude] out.",
            "inputSchema": { "type": "object", "properties": {
                "query": { "type": "string" },
                "tags": { "type": "array", "items": { "type": "string" } },
                "exclude_tags": { "type": "array", "items": { "type": "string" } },
                "uri": place,
                "limit": { "type": "integer", "minimum": 1, "maximum": 50 }
            }, "additionalProperties": false },
            "annotations": { "readOnlyHint": true }
        },
        {
            "name": "metadata",
            "title": "update document metadata",
            "description": "Add or remove visible tags and aliases, set or clear a summary, and include or exclude a document from retrieval. Accepts a file or a .main/.visual document folder and writes canonical syntax itself.",
            "inputSchema": { "type": "object", "properties": {
                "uri": uri,
                "add_tags": { "type": "array", "items": { "type": "string" } },
                "remove_tags": { "type": "array", "items": { "type": "string" } },
                "add_aliases": { "type": "array", "items": { "type": "string" } },
                "remove_aliases": { "type": "array", "items": { "type": "string" } },
                "summary": { "type": ["string", "null"] },
                "index": { "type": ["string", "null"], "enum": ["include", "exclude", null] }
            }, "required": ["uri"], "additionalProperties": false }
        },
        {
            "name": "create",
            "title": "create file or folder",
            "description": "Create a file or a folder inside a folder, or at home when parent is omitted. Give text as content, or a media file's bytes (image, video, audio, PDF; up to 25 MB) as content_base64.",
            "inputSchema": { "type": "object", "properties": {
                "parent": place,
                "name": { "type": "string", "minLength": 1 },
                "kind": { "type": "string", "enum": ["file", "folder"], "default": "file" },
                "content": { "type": "string" },
                "content_base64": { "type": "string" }
            }, "required": ["name"], "additionalProperties": false }
        },
        {
            "name": "write",
            "title": "replace file contents",
            "description": "Replace a file's whole contents: text as content, or a media file's bytes as content_base64.",
            "inputSchema": { "type": "object", "properties": {
                "uri": uri, "content": { "type": "string" }, "content_base64": { "type": "string" }
            }, "required": ["uri"], "additionalProperties": false },
            "annotations": { "destructiveHint": true }
        },
        {
            "name": "edit",
            "title": "edit file",
            "description": "Replace old_text with new_text in a text file. old_text must occur exactly once unless replace_all is true.",
            "inputSchema": { "type": "object", "properties": {
                "uri": uri,
                "old_text": { "type": "string", "minLength": 1 },
                "new_text": { "type": "string" },
                "replace_all": { "type": "boolean", "default": false }
            }, "required": ["uri", "old_text", "new_text"], "additionalProperties": false }
        },
        {
            "name": "rename",
            "title": "rename",
            "description": "Rename a file or folder. Links to it follow the new name.",
            "inputSchema": { "type": "object", "properties": {
                "uri": uri, "name": { "type": "string", "minLength": 1 }
            }, "required": ["uri", "name"], "additionalProperties": false }
        },
        {
            "name": "move",
            "title": "move",
            "description": "Move a file or folder into another folder, or home when destination is omitted. Links to it follow it.",
            "inputSchema": { "type": "object", "properties": {
                "uri": uri, "destination": place
            }, "required": ["uri"], "additionalProperties": false },
            "annotations": { "destructiveHint": true }
        },
        {
            "name": "link",
            "title": "link",
            "description": "Add a directed link from a folder (or home when from is omitted) to another resource.",
            "inputSchema": { "type": "object", "properties": {
                "from": place, "to": uri
            }, "required": ["to"], "additionalProperties": false }
        },
        {
            "name": "unlink",
            "title": "unlink",
            "description": "Remove a directed link from a folder to a resource. The resource itself is kept.",
            "inputSchema": { "type": "object", "properties": {
                "from": { "type": "string", "description": "the folder URI the link starts from" }, "to": uri
            }, "required": ["from", "to"], "additionalProperties": false }
        },
        {
            "name": "delete",
            "title": "delete",
            "description": "Permanently delete a file or folder and everything inside it.",
            "inputSchema": { "type": "object", "properties": { "uri": uri }, "required": ["uri"], "additionalProperties": false },
            "annotations": { "destructiveHint": true }
        }
    ])
}

#[tauri::command]
pub fn agent_gateway_configure(gateway: State<'_, Gateway>, config: Config) -> Status {
    gateway.configure(config)
}

#[tauri::command]
pub fn agent_gateway_status(gateway: State<'_, Gateway>) -> Status {
    lock(&gateway.0.status).clone()
}

/// A window's page is ready to answer agent requests.
#[tauri::command]
pub fn agent_gateway_ready<R: Runtime>(gateway: State<'_, Gateway>, window: WebviewWindow<R>) {
    let mut windows = lock(&gateway.0.windows);
    if !windows.iter().any(|label| label == window.label()) {
        windows.push(window.label().to_string());
    }
}

#[tauri::command]
pub fn agent_gateway_reply(gateway: State<'_, Gateway>, id: u64, response: Value) {
    gateway.reply(id, response);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_loopback_hosts_are_local() {
        assert!(local_host("127.0.0.1:47821"));
        assert!(local_host("localhost:47821"));
        assert!(local_host("localhost"));
        assert!(!local_host("evil.example:47821"));
        assert!(!local_host("127.0.0.1.evil.example"));
    }

    #[test]
    fn tokens_match_by_hash_and_paused_profiles_are_refused() {
        let inner = Inner::default();
        *lock(&inner.config) = Some(Config {
            enabled: true,
            port: 1,
            profiles: vec![
                ProfileKey { id: "a".into(), token_hash: sha256_hex("secret-a"), paused: false },
                ProfileKey { id: "b".into(), token_hash: sha256_hex("secret-b"), paused: true },
            ],
            extra_tools: vec![],
        });
        assert_eq!(inner.profile(Some("Bearer secret-a")).ok().as_deref(), Some("a"));
        assert_eq!(inner.profile(Some("Bearer secret-b")).err().map(|(status, _)| status), Some(403));
        assert_eq!(inner.profile(Some("Bearer nope")).err().map(|(status, _)| status), Some(401));
        assert_eq!(inner.profile(None).err().map(|(status, _)| status), Some(401));
    }

    /// The MCP handshake, tool list and a tool call over real HTTP, with a stand-in page.
    #[test]
    fn serves_mcp_over_http_and_forwards_tool_calls_to_the_page() {
        let gateway = Gateway::default();
        let inner = gateway.0.clone();
        gateway.set_dispatch(move |label, script| {
            assert_eq!(label, "main");
            let start = script.find("detail: ").unwrap() + "detail: ".len();
            let end = script.rfind(" }));").unwrap();
            let detail: Value = serde_json::from_str(&script[start..end]).unwrap();
            assert_eq!(detail["profile"], "a");
            let id = detail["id"].as_u64().unwrap();
            let text = format!("{} {}", detail["tool"].as_str().unwrap(), detail["arguments"]["uri"].as_str().unwrap_or("home"));
            let inner = inner.clone();
            std::thread::spawn(move || {
                if let Some(sender) = lock(&inner.pending).remove(&id) {
                    // Reads hand back an image block, as the page does for images.
                    let image = json!([{ "type": "image", "data": "AA==", "mimeType": "image/png" }, { "type": "audio", "data": "x" }]);
                    let _ = sender.send(json!({ "text": text, "isError": false, "content": if text.starts_with("read") { image } else { json!(null) } }));
                }
            });
            true
        });
        lock(&gateway.0.windows).push("main".into());
        let port = 47_999;
        let status = gateway.configure(Config {
            enabled: true,
            port,
            profiles: vec![ProfileKey { id: "a".into(), token_hash: sha256_hex("secret"), paused: false }],
            extra_tools: vec![
                json!({ "name": "diary_log", "inputSchema": { "type": "object" } }),
                json!({ "name": "list", "inputSchema": { "type": "object" } }),
            ],
        });
        assert!(status.running, "{:?}", status.error);
        let url = format!("http://127.0.0.1:{port}/mcp");
        let post = |body: Value, token: &str| {
            match ureq::post(&url).set("Authorization", &format!("Bearer {token}")).send_json(body) {
                Ok(response) => (response.status(), response.into_string().unwrap()),
                Err(ureq::Error::Status(code, response)) => (code, response.into_string().unwrap()),
                Err(error) => panic!("{error}"),
            }
        };
        let (code, body) = post(json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "test", "version": "1" } } }), "secret");
        assert_eq!(code, 200);
        let body: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(body["result"]["protocolVersion"], "2025-06-18");
        assert_eq!(body["result"]["serverInfo"]["name"], "notework");
        assert_eq!(body["result"]["instructions"], "instructions home");
        assert_eq!(post(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }), "secret").0, 202);
        let (_, body) = post(json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }), "secret");
        let names: Vec<String> = serde_json::from_str::<Value>(&body).unwrap()["result"]["tools"]
            .as_array().unwrap().iter().map(|tool| tool["name"].as_str().unwrap().to_string()).collect();
        // An extension's tool is added after the built-in ones; it cannot replace one.
        assert_eq!(names, ["list", "read", "export_svelte", "search", "retrieve", "metadata", "create", "write", "edit", "rename", "move", "link", "unlink", "delete", "diary_log"]);
        let (_, body) = post(json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "read", "arguments": { "uri": "native://x" } } }), "secret");
        let body: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(body["result"], json!({ "content": [{ "type": "text", "text": "read native://x" }, { "type": "image", "data": "AA==", "mimeType": "image/png" }], "isError": false }));
        let (_, body) = post(json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": { "name": "format_disk" } }), "secret");
        assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["error"]["code"], -32602);
        assert_eq!(post(json!({ "jsonrpc": "2.0", "id": 5, "method": "ping" }), "wrong").0, 401);
        // Turning the gateway off closes the port.
        assert!(!gateway.configure(Config { enabled: false, port, profiles: vec![], extra_tools: vec![] }).running);
        std::thread::sleep(Duration::from_millis(200));
        assert!(ureq::post(&url).send_json(json!({})).is_err_and(|error| matches!(error, ureq::Error::Transport(_))));
    }
}
