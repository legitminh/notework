//! Keeps the macOS app on the latest build of `main`.
//!
//! CI publishes every push to `main` as the `main-build` prerelease: a universal
//! `Notework.app` zip and a `latest.json` manifest with its commit, commit time and
//! SHA-256. Release builds check the manifest shortly after launch and then hourly. When
//! the published commit is newer than the one the running app was built from, the zip is
//! downloaded, checked against the manifest, unpacked with `ditto`, and swapped in place
//! of the running bundle. The open window keeps running the old build until the person
//! restarts from the notice the page shows, or quits and opens Notework again.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager, Runtime, State};

const RELEASE: &str = "https://github.com/legitminh/notework/releases/download/main-build/";
const MANIFEST: &str = "latest.json";
const BUNDLE_ID: &str = "io.github.legitminh.notework";
const MAX_DOWNLOAD: u64 = 512 * 1024 * 1024;
const FIRST_CHECK: Duration = Duration::from_secs(15);
const CHECK_EVERY: Duration = Duration::from_secs(60 * 60);

/// The commit this binary was built from (set by `build.rs`).
pub const COMMIT: &str = env!("NOTEWORK_COMMIT");

fn commit_time() -> i64 {
    env!("NOTEWORK_COMMIT_TIME").parse().unwrap_or(0)
}

#[derive(Deserialize)]
struct Manifest {
    commit: String,
    commit_time: i64,
    file: String,
    sha256: String,
}

#[derive(Clone, Default, Serialize)]
pub struct Status {
    /// Commit of the build installed on disk, when it is newer than the running one.
    installed: Option<String>,
}

#[derive(Clone, Default)]
pub struct Updates(Arc<Mutex<Status>>);

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(20))
        .timeout_read(Duration::from_secs(60))
        .user_agent("notework-updater")
        .build()
}

/// Only plain names are accepted, so the manifest cannot point outside the release.
fn release_file(name: &str) -> Option<String> {
    let plain = !name.is_empty()
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        && !name.starts_with('.');
    plain.then(|| format!("{RELEASE}{name}"))
}

fn newer(manifest: &Manifest, current_commit: &str, current_time: i64) -> bool {
    manifest.commit != current_commit && manifest.commit_time > current_time
}

/// `…/Notework.app` when running from an app bundle.
fn running_bundle() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?.canonicalize().ok()?;
    let bundle = exe.parent()?.parent()?.parent()?.to_path_buf();
    let is_bundle = bundle.extension().is_some_and(|ext| ext == "app")
        && exe.parent()?.file_name()? == "MacOS"
        && exe.parent()?.parent()?.file_name()? == "Contents";
    is_bundle.then_some(bundle)
}

fn run(program: &str, args: &[&std::ffi::OsStr]) -> Result<String, String> {
    let output = Command::new(program).args(args).output().map_err(|e| format!("{program}: {e}"))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    } else {
        Err(format!("{program}: {}", String::from_utf8_lossy(&output.stderr).trim()))
    }
}

fn download(agent: &ureq::Agent, url: &str, to: &Path) -> Result<String, String> {
    let response = agent.get(url).call().map_err(|e| e.to_string())?;
    let mut reader = response.into_reader().take(MAX_DOWNLOAD);
    let mut file = std::fs::File::create(to).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0; 1 << 16];
    loop {
        let read = reader.read(&mut buffer).map_err(|e| e.to_string())?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
        std::io::Write::write_all(&mut file, &buffer[..read]).map_err(|e| e.to_string())?;
    }
    Ok(hasher.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// Downloads, verifies and swaps in the published build.
fn install<R: Runtime>(app: &AppHandle<R>, agent: &ureq::Agent, manifest: &Manifest, bundle: &Path) -> Result<(), String> {
    let url = release_file(&manifest.file).ok_or("unexpected file name in manifest")?;
    let work = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("update");
    let _ = std::fs::remove_dir_all(&work);
    std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;

    let zip = work.join("Notework.app.zip");
    let sha = download(agent, &url, &zip)?;
    if !sha.eq_ignore_ascii_case(manifest.sha256.trim()) {
        return Err("download does not match its checksum".into());
    }
    let unpacked = work.join("unpacked");
    run("/usr/bin/ditto", &["-x".as_ref(), "-k".as_ref(), zip.as_os_str(), unpacked.as_os_str()])?;
    let new_app = unpacked.join("Notework.app");
    let plist = new_app.join("Contents/Info.plist");
    let id = run("/usr/bin/plutil", &["-extract".as_ref(), "CFBundleIdentifier".as_ref(), "raw".as_ref(), "-o".as_ref(), "-".as_ref(), plist.as_os_str()])?;
    if id != BUNDLE_ID {
        return Err(format!("unexpected bundle identifier {id}"));
    }
    run("/usr/bin/codesign", &["--verify".as_ref(), "--deep".as_ref(), "--strict".as_ref(), new_app.as_os_str()])?;

    // Copy next to the installed app first so the swap is two renames on one volume.
    let parent = bundle.parent().ok_or("app has no parent folder")?;
    let name = bundle.file_name().ok_or("app has no name")?.to_string_lossy().to_string();
    let staged = parent.join(format!(".{name}.update"));
    let previous = parent.join(format!(".{name}.previous"));
    let _ = std::fs::remove_dir_all(&staged);
    let _ = std::fs::remove_dir_all(&previous);
    run("/usr/bin/ditto", &[new_app.as_os_str(), staged.as_os_str()])?;
    if let Err(error) = std::fs::rename(bundle, &previous) {
        let _ = std::fs::remove_dir_all(&staged);
        return Err(format!("cannot replace {}: {error}", bundle.display()));
    }
    if let Err(error) = std::fs::rename(&staged, bundle) {
        let _ = std::fs::rename(&previous, bundle);
        let _ = std::fs::remove_dir_all(&staged);
        return Err(format!("cannot move the new build into place: {error}"));
    }
    let _ = std::fs::remove_dir_all(&previous);
    let _ = std::fs::remove_dir_all(&work);
    Ok(())
}

fn notify<R: Runtime>(app: &AppHandle<R>) {
    // Every open Notework window shows the restart prompt.
    for window in app.webview_windows().into_values() {
        let _ = window.eval("document.dispatchEvent(new CustomEvent('notework-native-update'));");
    }
}

/// Starts the background check. Debug builds and copies outside an app bundle never update.
pub fn start<R: Runtime>(app: &AppHandle<R>) {
    if cfg!(debug_assertions) || !cfg!(target_os = "macos") || std::env::var_os("NOTEWORK_NO_UPDATE").is_some() {
        return;
    }
    let Some(bundle) = running_bundle() else { return };
    let app = app.clone();
    std::thread::spawn(move || {
        let agent = agent();
        let mut current = (COMMIT.to_string(), commit_time());
        std::thread::sleep(FIRST_CHECK);
        loop {
            let manifest = agent
                .get(&format!("{RELEASE}{MANIFEST}"))
                .call()
                .map_err(|e| e.to_string())
                .and_then(|response| response.into_json::<Manifest>().map_err(|e| e.to_string()));
            match manifest {
                Ok(manifest) if newer(&manifest, &current.0, current.1) => {
                    match install(&app, &agent, &manifest, &bundle) {
                        Ok(()) => {
                            eprintln!("notework: installed build {}", manifest.commit);
                            current = (manifest.commit.clone(), manifest.commit_time);
                            app.state::<Updates>().0.lock().unwrap_or_else(|p| p.into_inner()).installed = Some(manifest.commit);
                            notify(&app);
                        }
                        Err(error) => eprintln!("notework: update failed: {error}"),
                    }
                }
                Ok(_) => {}
                Err(error) => eprintln!("notework: update check failed: {error}"),
            }
            std::thread::sleep(CHECK_EVERY);
        }
    });
}

#[tauri::command]
pub fn update_status(state: State<'_, Updates>) -> Status {
    state.0.lock().unwrap_or_else(|p| p.into_inner()).clone()
}

/// Relaunches into the build installed on disk.
#[tauri::command]
pub fn update_restart<R: Runtime>(app: AppHandle<R>, state: State<'_, Updates>) {
    if state.0.lock().unwrap_or_else(|p| p.into_inner()).installed.is_some() {
        app.restart();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest(commit: &str, commit_time: i64) -> Manifest {
        Manifest { commit: commit.into(), commit_time, file: String::new(), sha256: String::new() }
    }

    #[test]
    fn updates_only_to_newer_commits() {
        assert!(newer(&manifest("b", 20), "a", 10));
        assert!(!newer(&manifest("a", 20), "a", 10));
        assert!(!newer(&manifest("b", 10), "a", 10));
        assert!(!newer(&manifest("b", 5), "a", 10));
    }

    #[test]
    fn manifest_files_stay_in_the_release() {
        assert_eq!(
            release_file("notework-main-abc1234-macos-universal.app.zip").as_deref(),
            Some("https://github.com/legitminh/notework/releases/download/main-build/notework-main-abc1234-macos-universal.app.zip")
        );
        for name in ["", "../x", "a/b", ".hidden", "https://evil.example/x", "a?b"] {
            assert!(release_file(name).is_none(), "{name}");
        }
    }
}
