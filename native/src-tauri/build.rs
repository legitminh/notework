use std::path::Path;
use std::process::Command;

/// Records the commit the app is built from, so the macOS updater can tell whether the
/// published main build is newer than the running one.
fn commit_info() {
    let git = |args: &[&str]| {
        Command::new("git")
            .args(args)
            .output()
            .ok()
            .filter(|output| output.status.success())
            .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
            .unwrap_or_default()
    };
    let commit = git(&["rev-parse", "HEAD"]);
    let time = git(&["log", "-1", "--format=%ct"]);
    println!("cargo:rustc-env=NOTEWORK_COMMIT={commit}");
    println!("cargo:rustc-env=NOTEWORK_COMMIT_TIME={}", if time.is_empty() { "0" } else { &time });

    // Rebuild the info when HEAD moves.
    let dir = git(&["rev-parse", "--absolute-git-dir"]);
    if dir.is_empty() {
        return;
    }
    let dir = Path::new(&dir);
    println!("cargo:rerun-if-changed={}", dir.join("HEAD").display());
    println!("cargo:rerun-if-changed={}", dir.join("packed-refs").display());
    if let Ok(head) = std::fs::read_to_string(dir.join("HEAD")) {
        if let Some(reference) = head.trim().strip_prefix("ref: ") {
            println!("cargo:rerun-if-changed={}", dir.join(reference).display());
        }
    }
}

fn main() {
    commit_info();
    tauri_build::build()
}
