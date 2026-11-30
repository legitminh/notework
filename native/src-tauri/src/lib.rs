//! Tauri shell for the Notework web build (macOS, Windows, Linux, iOS).
//!
//! The window loads the same static build the PWA ships, from Tauri's own app
//! origin. Besides the GitHub login requests in `github`, the commands are the machine folder ones in `fs`: the page lists
//! names to choose folders in Notework's own folder browser, and reads and writes
//! contents only below folders the person chose and in native storage, the app's
//! own documents folder. Files dropped onto the window from the system file manager
//! are reported to the page, which copies them into the folder they were dropped on.
//! On macOS, `updater` keeps the app on the latest build of `main`.
mod fonts;
mod fs;
mod github;
mod updater;

use std::sync::{
    Arc, Mutex,
};
use tauri::webview::NewWindowResponse;
use tauri::{Manager, State, Url, WebviewUrl, WebviewWindowBuilder};

#[derive(Default)]
struct VimMode {
    active: bool,
    entry: u8,
    revision: u32,
}

#[derive(Clone, Default)]
struct VimAtextual(Arc<Mutex<VimMode>>);

#[tauri::command]
fn vim_atextual(active: bool, entry: u8, revision: u32, state: State<'_, VimAtextual>) {
    let mut mode = state.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if revision <= mode.revision {
        return;
    }
    mode.active = active;
    mode.entry = if active { entry.min(2) } else { 0 };
    mode.revision = revision;
}

/// Pages served by the app itself: the bundled build, or the Vite dev server in debug builds.
fn is_app(url: &Url) -> bool {
    match url.scheme() {
        "tauri" | "asset" => true,
        "http" | "https" => {
            let host = url.host_str().unwrap_or_default();
            host == "tauri.localhost"
                || (cfg!(debug_assertions) && matches!(host, "localhost" | "127.0.0.1"))
        }
        _ => false,
    }
}

/// Links to other sites (such as GitHub token pages) open in the system browser.
fn open_external(url: &Url) {
    if matches!(url.scheme(), "http" | "https" | "mailto") {
        let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
    }
}

/// macOS needs an Edit menu for Cmd+C/V/X/A. Undo and redo are left to the editor so
/// its own history handles them. Windows and Linux get no menu, so every Ctrl shortcut
/// (Vim's Ctrl+R and Ctrl+W included) reaches Notework untouched.
#[cfg(target_os = "macos")]
fn menu<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{Menu, PredefinedMenuItem as Item, Submenu};
    Menu::with_items(app, &[
        &Submenu::with_items(app, "Notework", true, &[
            &Item::about(app, None, None)?,
            &Item::separator(app)?,
            &Item::hide(app, None)?,
            &Item::hide_others(app, None)?,
            &Item::show_all(app, None)?,
            &Item::separator(app)?,
            &Item::quit(app, None)?,
        ])?,
        &Submenu::with_items(app, "Edit", true, &[
            &Item::cut(app, None)?,
            &Item::copy(app, None)?,
            &Item::paste(app, None)?,
            &Item::select_all(app, None)?,
        ])?,
        &Submenu::with_items(app, "View", true, &[&Item::fullscreen(app, None)?])?,
        &Submenu::with_items(app, "Window", true, &[
            &Item::minimize(app, None)?,
            &Item::maximize(app, None)?,
            &Item::separator(app)?,
            &Item::close_window(app, None)?,
        ])?,
    ])
}

/// Mac virtual key codes whose physical positions can be routed directly to Vim.
#[cfg(target_os = "macos")]
fn macos_vim_key(key: u16) -> bool {
    matches!(key,
        0..=9 | 11..=51 | 53 | 115 | 116 | 117 | 119 | 121 | 123..=126)
}

/// Commands that immediately leave a plain Normal/Visual state for text entry.
/// Release native interception before WebKit processes the synthetic command so
/// the first rapidly typed IME key cannot race the asynchronous state update.
#[cfg(target_os = "macos")]
fn macos_vim_enters_text(key: u16, upper: bool, entry: u8) -> bool {
    match entry {
        // Normal: a/A, s/S, o/O, i/I, C, and R.
        1 => matches!(key, 0 | 1 | 31 | 34) || (upper && matches!(key, 8 | 15)),
        // Visual: A, I, c/C, s/S, and R replace or extend the selection with text.
        2 => matches!(key, 1 | 8) || (upper && matches!(key, 0 | 15 | 34)),
        _ => false,
    }
}

#[cfg(all(test, target_os = "macos"))]
mod macos_vim_key_tests {
    use super::macos_vim_enters_text;

    #[test]
    fn immediate_insert_commands_release_ime_input_before_dispatch() {
        for key in [0, 1, 31, 34] {
            assert!(macos_vim_enters_text(key, false, 1));
            assert!(macos_vim_enters_text(key, true, 1));
        }
        assert!(macos_vim_enters_text(8, true, 1));
        assert!(macos_vim_enters_text(15, true, 1));
        assert!(!macos_vim_enters_text(8, false, 1));
        assert!(!macos_vim_enters_text(2, false, 1));
        assert!(!macos_vim_enters_text(38, false, 1));

        for key in [1, 8] {
            assert!(macos_vim_enters_text(key, false, 2));
            assert!(macos_vim_enters_text(key, true, 2));
        }
        for key in [0, 15, 34] {
            assert!(!macos_vim_enters_text(key, false, 2));
            assert!(macos_vim_enters_text(key, true, 2));
        }
        assert!(!macos_vim_enters_text(31, false, 2));
        assert!(!macos_vim_enters_text(31, true, 2));
        assert!(!macos_vim_enters_text(34, false, 0));
    }
}

/// Capture physical Vim commands before the active input method can turn them into
/// composed text. Escape is also kept away from AppKit's fullscreen cancellation.
#[cfg(target_os = "macos")]
fn keep_macos_editor_keys(webview: tauri::WebviewWindow, vim_atextual: Arc<Mutex<VimMode>>) {
    use block2::RcBlock;
    use objc2_app_kit::{NSEvent, NSEventMask, NSEventModifierFlags, NSWindow, NSWindowStyleMask};
    use std::{ptr, ptr::NonNull};

    let handler = RcBlock::new(move |event: NonNull<NSEvent>| {
        let event = unsafe { event.as_ref() };
        if event.keyCode() == 53 {
            let fullscreen = webview.ns_window().ok().and_then(|window| unsafe {
                window.cast::<NSWindow>().as_ref()
            }).is_some_and(|window| window.styleMask().contains(NSWindowStyleMask::FullScreen));
            if fullscreen {
                let _ = webview.eval("(document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true, composed: true }));");
                return ptr::null_mut();
            }
        }
        let flags = event.modifierFlags();
        let intercepted = {
            let mut mode = vim_atextual.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            if mode.active
                && macos_vim_key(event.keyCode())
                && !flags.contains(NSEventModifierFlags::Command)
            {
                let entry = mode.entry;
                // Every physical command consumes the browser-confirmed state. The
                // browser publishes the resulting Vim state after handling it.
                mode.entry = 0;
                let upper = flags.contains(NSEventModifierFlags::Shift)
                    != flags.contains(NSEventModifierFlags::CapsLock);
                let modified = flags.intersects(
                    NSEventModifierFlags::Control | NSEventModifierFlags::Option,
                );
                if !modified && macos_vim_enters_text(event.keyCode(), upper, entry) {
                    mode.active = false;
                }
                true
            } else {
                false
            }
        };
        if intercepted {
            let script = format!(
                "document.dispatchEvent(new CustomEvent('notework-native-keydown', {{ detail: {{ keyCode: {}, shiftKey: {}, ctrlKey: {}, altKey: {}, metaKey: {}, capsLock: {}, repeat: {} }} }}));",
                event.keyCode(),
                flags.contains(NSEventModifierFlags::Shift),
                flags.contains(NSEventModifierFlags::Control),
                flags.contains(NSEventModifierFlags::Option),
                flags.contains(NSEventModifierFlags::Command),
                flags.contains(NSEventModifierFlags::CapsLock),
                event.isARepeat()
            );
            let _ = webview.eval(&script);
            return ptr::null_mut();
        }
        event as *const NSEvent as *mut NSEvent
    });

    // The monitor intentionally lives for the process lifetime; Notework creates one
    // main window and installs this once during setup.
    let monitor = unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::KeyDown, &handler)
    };
    std::mem::forget(monitor);
}

/// Report drags of files from the system file manager to the page, in CSS pixels.
/// The page chooses the folder under the pointer and copies the dropped items there
/// with `fs::drop_list` and `fs::drop_read`, which read only what was dropped.
#[cfg(desktop)]
fn report_drop<R: tauri::Runtime>(webview: &tauri::WebviewWindow<R>, event: &tauri::DragDropEvent) {
    use tauri::DragDropEvent;
    let scale = webview.scale_factor().unwrap_or(1.0);
    let point = |position: &tauri::PhysicalPosition<f64>| position.to_logical::<f64>(scale);
    let detail = match event {
        DragDropEvent::Enter { position, .. } | DragDropEvent::Over { position } => {
            let at = point(position);
            serde_json::json!({ "type": "over", "x": at.x, "y": at.y })
        }
        DragDropEvent::Drop { paths, position } => {
            let at = point(position);
            let items = webview.state::<fs::Dropped>().replace(paths);
            serde_json::json!({ "type": "drop", "x": at.x, "y": at.y, "items": items })
        }
        DragDropEvent::Leave => serde_json::json!({ "type": "leave" }),
        #[allow(unreachable_patterns)]
        _ => return,
    };
    let _ = webview.eval(format!(
        "document.dispatchEvent(new CustomEvent('notework-native-drop', {{ detail: {detail} }}));"
    ));
}

/// WebKitGTK ships the Storage API and the origin private file system (OPFS) turned off.
/// Notework keeps browser documents in OPFS, so the Linux app turns them on, then loads
/// the app. The bindings are declared here because the webkit2gtk crate predates them.
#[cfg(target_os = "linux")]
mod webkitgtk {
    use std::ffi::{c_char, c_int, c_void, CStr};
    use webkit2gtk::glib::object::ObjectType;
    use webkit2gtk::WebViewExt;

    extern "C" {
        fn webkit_settings_get_all_features() -> *mut c_void;
        fn webkit_feature_list_get_length(list: *mut c_void) -> usize;
        fn webkit_feature_list_get(list: *mut c_void, index: usize) -> *mut c_void;
        fn webkit_feature_list_unref(list: *mut c_void);
        fn webkit_feature_get_identifier(feature: *mut c_void) -> *const c_char;
        fn webkit_settings_set_feature_enabled(settings: *mut c_void, feature: *mut c_void, enabled: c_int);
    }

    const FEATURES: [&str; 5] = [
        "StorageAPI",
        "StorageAPIEstimate",
        "FileSystem",
        "FileSystemWritableStream",
        // Also gates FileSystemFileHandle.createWritable().
        "AccessHandle",
    ];

    pub fn enable_storage(webview: &webkit2gtk::WebView) {
        let Some(settings) = webview.settings() else { return };
        unsafe {
            let list = webkit_settings_get_all_features();
            if list.is_null() {
                return;
            }
            for index in 0..webkit_feature_list_get_length(list) {
                let feature = webkit_feature_list_get(list, index);
                let name = CStr::from_ptr(webkit_feature_get_identifier(feature));
                if FEATURES.iter().any(|wanted| name.to_bytes() == wanted.as_bytes()) {
                    webkit_settings_set_feature_enabled(settings.as_ptr() as *mut c_void, feature, 1);
                }
            }
            webkit_feature_list_unref(list);
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(menu);
    builder
        .manage(VimAtextual::default())
        .manage(updater::Updates::default())
        .manage(fs::Dropped::default())
        .invoke_handler(tauri::generate_handler![
            vim_atextual,
            fs::fs_places,
            fs::fs_documents,
            fs::fs_browse,
            fs::fs_parent,
            fs::fs_search,
            fs::fs_grant,
            fs::fs_granted,
            fs::fs_list,
            fs::fs_stat,
            fs::fs_read,
            fs::fs_write,
            fs::fs_mkdir,
            fs::fs_create,
            fs::fs_remove,
            fs::drop_list,
            fs::drop_read,
            github::github_login,
            github::github_open,
            github::app_focus,
            fonts::system_fonts,
            updater::update_status,
            updater::update_restart,
        ])
        .setup(|app| {
            app.manage(fs::Grants::load(app.handle()));
            updater::start(app.handle());
            // Linux starts blank so the storage features are on before the app's first load.
            #[cfg(target_os = "linux")]
            let start = WebviewUrl::External("about:blank".parse().expect("valid url"));
            #[cfg(not(target_os = "linux"))]
            let start = WebviewUrl::default();
            let window = WebviewWindowBuilder::new(app, "main", start)
                // Windows serves the app from https://tauri.localhost, a secure context for OPFS.
                .use_https_scheme(true)
                .on_navigation(|url| {
                    if is_app(url) || url.as_str() == "about:blank" {
                        return true;
                    }
                    open_external(url);
                    false
                })
                .on_new_window(|url, _features| {
                    open_external(&url);
                    NewWindowResponse::Deny
                });
            #[cfg(desktop)]
            let window = window
                .title("Notework")
                .inner_size(1280.0, 860.0)
                .min_inner_size(480.0, 360.0);
            let window = window.build()?;
            #[cfg(desktop)]
            {
                let webview = window.clone();
                window.on_window_event(move |event| {
                    if let tauri::WindowEvent::DragDrop(drop) = event {
                        report_drop(&webview, drop);
                    }
                });
            }
            #[cfg(target_os = "macos")]
            keep_macos_editor_keys(window.clone(), app.state::<VimAtextual>().0.clone());
            #[cfg(target_os = "linux")]
            window.with_webview(|webview| {
                use webkit2gtk::WebViewExt;
                let webview = webview.inner();
                webkitgtk::enable_storage(&webview);
                webview.load_uri(if cfg!(debug_assertions) { "http://localhost:5173/" } else { "tauri://localhost/" });
            })?;
            #[cfg(not(target_os = "linux"))]
            let _ = window;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Notework");
}
