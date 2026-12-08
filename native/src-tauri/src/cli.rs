//! `notework [path]`: open a file or folder from the command line.
//!
//! Paths arrive as arguments of the first launch, from a second launch that the
//! single-instance plugin hands to the running app, or (macOS) as `open -b` file
//! events. They wait here until a window takes them with `cli_take`; the page then
//! asks whether to add each one to home. Nothing is read before the person answers:
//! `cli_allow` grants only paths that came from the command line, either for good
//! (added to home) or for this session only (edit without adding), and
//! `cli_release` ends a session grant when the person leaves the resource.
use crate::fs::Grants;
use serde::Serialize;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Runtime, State};

#[derive(Clone, Serialize)]
pub struct Opened {
    /// The resolved location, through symbolic links.
    path: String,
    /// The location as typed, made absolute, for matching sources connected by that name.
    alias: String,
    kind: &'static str,
    error: Option<String>,
}

#[derive(Default)]
pub struct Requests {
    queue: Mutex<Vec<Opened>>,
    /// Every path the command line asked for in this run: the only ones `cli_allow` grants.
    offered: Mutex<Vec<PathBuf>>,
    /// Set once setup has opened the first window. macOS hands over files that start
    /// the app before that; they wait for the first window's page.
    ready: AtomicBool,
}

/// `path` made absolute against `cwd`, with `.` and `..` removed without touching the disk.
fn absolute(cwd: &Path, path: &str) -> PathBuf {
    let mut result = PathBuf::new();
    for part in cwd.join(path).components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => { result.pop(); }
            other => result.push(other),
        }
    }
    result
}

fn resolve(path: PathBuf) -> Opened {
    let alias = path.to_string_lossy().into_owned();
    match std::fs::canonicalize(&path).and_then(|real| Ok((std::fs::metadata(&real)?.is_dir(), real))) {
        Ok((directory, real)) => Opened {
            path: real.to_string_lossy().into_owned(),
            alias,
            kind: if directory { "directory" } else { "file" },
            error: None,
        },
        Err(_) => Opened { path: alias.clone(), alias, kind: "file", error: Some(format!("“{}” was not found.", path.display())) },
    }
}

impl Requests {
    pub fn mark_ready(&self) {
        self.ready.store(true, Ordering::Release);
    }

    fn push<R: Runtime>(&self, app: &AppHandle<R>, paths: Vec<PathBuf>) {
        if paths.is_empty() {
            return;
        }
        let opened: Vec<Opened> = paths.into_iter().map(resolve).collect();
        if let Ok(mut offered) = self.offered.lock() {
            offered.extend(opened.iter().filter(|item| item.error.is_none()).map(|item| PathBuf::from(&item.path)));
        }
        if let Ok(mut queue) = self.queue.lock() {
            queue.extend(opened);
        }
        if self.ready.load(Ordering::Acquire) {
            notify(app);
        }
    }
}

/// Paths from command line arguments: everything after the program name except flags
/// (macOS adds `-psn_…` when the Finder starts an app).
pub fn accept_args<R: Runtime>(app: &AppHandle<R>, args: &[String], cwd: &Path) {
    let paths = args.iter().skip(1).filter(|arg| !arg.starts_with('-') && !arg.is_empty()).map(|arg| absolute(cwd, arg)).collect();
    app.state::<Requests>().push(app, paths);
}

/// Files the system asks the app to open (macOS `open -b`, or the Finder's Open With).
#[cfg(any(target_os = "macos", target_os = "ios"))]
pub fn accept_urls<R: Runtime>(app: &AppHandle<R>, urls: &[tauri::Url]) {
    let paths = urls.iter().filter_map(|url| url.to_file_path().ok()).collect();
    app.state::<Requests>().push(app, paths);
}

/// Bring a window forward and tell its page that paths are waiting. A page still
/// loading takes them once it is ready.
fn notify<R: Runtime>(app: &AppHandle<R>) {
    let windows = app.webview_windows();
    let window = windows.values().find(|window| window.is_focused().unwrap_or(false))
        .or_else(|| windows.get("main"))
        .or_else(|| windows.values().next());
    let Some(window) = window else {
        let _ = crate::open_and_focus(app);
        return;
    };
    #[cfg(desktop)]
    {
        let _ = window.unminimize();
        let _ = window.show();
    }
    let _ = window.set_focus();
    let _ = window.eval("document.dispatchEvent(new CustomEvent('notework-native-open'));");
}

#[tauri::command]
pub fn cli_take(requests: State<Requests>) -> Vec<Opened> {
    requests.queue.lock().map(|mut queue| std::mem::take(&mut *queue)).unwrap_or_default()
}

/// Allow a command-line path: `keep` saves the grant, otherwise it lasts until
/// `cli_release` or the app quits.
#[tauri::command]
pub fn cli_allow(requests: State<Requests>, grants: State<Grants>, path: String, keep: bool) -> Result<(), String> {
    let path = PathBuf::from(path);
    let offered = requests.offered.lock().map(|offered| offered.contains(&path)).unwrap_or(false);
    if !offered {
        return Err("NotAllowedError: open this path with the notework command again.".into());
    }
    if keep { grants.add(path) } else { grants.allow_session(path) }
}

#[tauri::command]
pub fn cli_release(grants: State<Grants>, path: String) {
    grants.release_session(Path::new(&path));
}

#[cfg(test)]
mod tests {
    use super::absolute;
    use std::path::{Path, PathBuf};

    #[test]
    fn relative_paths_resolve_against_the_working_folder() {
        let cwd = Path::new("/home/person/notes");
        assert_eq!(absolute(cwd, "a.md"), PathBuf::from("/home/person/notes/a.md"));
        assert_eq!(absolute(cwd, "./b/../c.md"), PathBuf::from("/home/person/notes/c.md"));
        assert_eq!(absolute(cwd, "/tmp/x.md"), PathBuf::from("/tmp/x.md"));
        assert_eq!(absolute(cwd, ".."), PathBuf::from("/home/person"));
    }
}
