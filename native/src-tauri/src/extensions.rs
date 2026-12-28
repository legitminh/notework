//! Verified local extensions. Packages are inert ZIP archives until their Ed25519
//! signature and every manifest hash match. Native installs live in the app data
//! extensions folder; development packages may be connected through a symlink.
use base64::Engine;
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Runtime};
use tauri::ipc::{InvokeBody, Request, Response};
use zip::ZipArchive;

const SUFFIX: &str = ".notework-extension";
const PUBLIC_KEY_SPKI: &str = "MCowBQYDK2VwAyEAWr6SbxMPVZ+nmfvPnMDDRcO38ZcZgMqGCOJBOliKExs=";

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    schema: u8,
    id: String,
    name: String,
    version: String,
    description: String,
    file_extensions: Vec<String>,
    entry: String,
    capabilities: Vec<String>,
    #[serde(default)] render_modes: Vec<String>,
    #[serde(default)] engines: Vec<String>,
    #[serde(default)] fonts: Vec<String>,
    files: std::collections::BTreeMap<String, String>,
}

#[derive(Serialize)]
pub struct Installed { manifest: Manifest, source: &'static str, path: String }

fn folder<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let path = app.path().app_data_dir().map_err(|error| error.to_string())?.join("extensions");
    fs::create_dir_all(&path).map_err(|error| error.to_string())?;
    Ok(path)
}

fn verify(data: &[u8]) -> Result<Manifest, String> {
    let mut archive = ZipArchive::new(Cursor::new(data)).map_err(|_| "the extension package is not readable.".to_string())?;
    let mut manifest_bytes = Vec::new();
    archive.by_name("extension.json").map_err(|_| "the extension is missing its signed manifest.".to_string())?
        .read_to_end(&mut manifest_bytes).map_err(|error| error.to_string())?;
    let mut signature_text = String::new();
    archive.by_name("signature.ed25519").map_err(|_| "the extension is missing its signature.".to_string())?
        .read_to_string(&mut signature_text).map_err(|error| error.to_string())?;
    let spki = base64::engine::general_purpose::STANDARD.decode(PUBLIC_KEY_SPKI).map_err(|error| error.to_string())?;
    let raw: [u8; 32] = spki.get(spki.len().saturating_sub(32)..).ok_or("the extension public key is invalid.")?
        .try_into().map_err(|_| "the extension public key is invalid.")?;
    let key = VerifyingKey::from_bytes(&raw).map_err(|_| "the extension public key is invalid.".to_string())?;
    let signature = Signature::from_slice(&base64::engine::general_purpose::STANDARD.decode(signature_text.trim()).map_err(|_| "the extension signature is invalid.".to_string())?)
        .map_err(|_| "the extension signature is invalid.".to_string())?;
    key.verify(&manifest_bytes, &signature).map_err(|_| "the extension signature is not verified.".to_string())?;
    let manifest: Manifest = serde_json::from_slice(&manifest_bytes).map_err(|_| "the extension manifest is not supported.".to_string())?;
    if manifest.schema != 1 || manifest.id.is_empty() || !manifest.id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') {
        return Err("the extension manifest is not supported.".into());
    }
    for (name, expected) in &manifest.files {
        let mut contents = Vec::new();
        archive.by_name(name).map_err(|_| format!("the verified extension file “{name}” is missing."))?
            .read_to_end(&mut contents).map_err(|error| error.to_string())?;
        if format!("{:x}", Sha256::digest(&contents)) != *expected { return Err(format!("the verified extension file “{name}” was changed.")); }
    }
    Ok(manifest)
}

fn read_verified(path: &Path) -> Result<(Vec<u8>, Manifest), String> {
    let data = fs::read(path).map_err(|error| error.to_string())?;
    let manifest = verify(&data)?;
    Ok((data, manifest))
}

#[tauri::command]
pub fn extension_install<R: Runtime>(app: AppHandle<R>, request: Request<'_>) -> Result<Manifest, String> {
    let InvokeBody::Raw(data) = request.body() else { return Err("the extension package is missing.".into()) };
    let manifest = verify(data)?;
    fs::write(folder(&app)?.join(format!("{}{}", manifest.id, SUFFIX)), data).map_err(|error| error.to_string())?;
    Ok(manifest)
}

#[tauri::command]
pub fn extension_link<R: Runtime>(app: AppHandle<R>, path: String) -> Result<Manifest, String> {
    let source = fs::canonicalize(&path).map_err(|error| error.to_string())?;
    let (_, manifest) = read_verified(&source)?;
    let target = folder(&app)?.join(format!("{}{}", manifest.id, SUFFIX));
    if target.exists() || target.symlink_metadata().is_ok() { fs::remove_file(&target).map_err(|error| error.to_string())?; }
    #[cfg(unix)] std::os::unix::fs::symlink(source, target).map_err(|error| error.to_string())?;
    #[cfg(windows)] std::os::windows::fs::symlink_file(source, target).map_err(|error| error.to_string())?;
    Ok(manifest)
}

#[tauri::command]
pub fn extension_list<R: Runtime>(app: AppHandle<R>) -> Result<Vec<Installed>, String> {
    let mut result = Vec::new();
    for entry in fs::read_dir(folder(&app)?).map_err(|error| error.to_string())?.flatten() {
        let path = entry.path();
        if path.extension().is_none_or(|extension| extension != "notework-extension") { continue; }
        if let Ok((_, manifest)) = read_verified(&path) {
            result.push(Installed { manifest, source: if entry.file_type().map(|kind| kind.is_symlink()).unwrap_or(false) { "symlink" } else { "managed" }, path: path.to_string_lossy().into_owned() });
        }
    }
    result.sort_by(|a, b| a.manifest.name.cmp(&b.manifest.name));
    Ok(result)
}

#[tauri::command]
pub fn extension_read<R: Runtime>(app: AppHandle<R>, id: String) -> Result<Response, String> {
    if !id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') { return Err("invalid extension id.".into()); }
    let (data, manifest) = read_verified(&folder(&app)?.join(format!("{id}{SUFFIX}")))?;
    if manifest.id != id { return Err("the extension identity does not match its filename.".into()); }
    Ok(Response::new(data))
}

#[tauri::command]
pub fn extension_remove<R: Runtime>(app: AppHandle<R>, id: String) -> Result<(), String> {
    if !id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') { return Err("invalid extension id.".into()); }
    fs::remove_file(folder(&app)?.join(format!("{id}{SUFFIX}"))).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn extension_reveal<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let path = folder(&app)?;
    #[cfg(target_os = "macos")] let status = std::process::Command::new("open").arg(path).status();
    #[cfg(target_os = "windows")] let status = std::process::Command::new("explorer").arg(path).status();
    #[cfg(target_os = "linux")] let status = std::process::Command::new("xdg-open").arg(path).status();
    #[cfg(mobile)] { let _ = path; return Err("the extensions folder can be shown only in the desktop app.".into()); }
    #[cfg(desktop)] status.map_err(|error| error.to_string()).and_then(|status| if status.success() { Ok(()) } else { Err("the extensions folder could not be shown.".into()) })
}
