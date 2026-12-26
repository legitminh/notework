//! Tauri shell for the Notework web build (macOS, Windows, Linux, iOS).
//!
//! The window loads the same static build the PWA ships, from Tauri's own app
//! origin. Besides the GitHub login requests in `github`, the commands are the machine folder ones in `fs`: the page lists
//! names to choose folders in Notework's own folder browser, and reads and writes
//! contents only below folders the person chose and in native storage, the app's
//! own documents folder. Files dropped onto the window from the system file manager
//! are reported to the page, which copies them into the folder they were dropped on.
//! On macOS, `updater` keeps the app on the latest build of `main`. `agents` is the
//! local MCP gateway agents use, off until the person turns it on in app settings.
//! `cli` opens paths given as `notework [path]`.
mod agents;
mod assistant;
mod cli;
mod extensions;
mod fonts;
mod fs;
mod github;
mod updater;

use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicU32, Ordering},
    Arc, Mutex,
};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, Runtime, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[derive(Default)]
struct VimMode {
    active: bool,
    entry: u8,
    revision: u32,
}

/// Vim state per window label: each window runs its own page and editor.
#[derive(Clone, Default)]
struct VimAtextual(Arc<Mutex<HashMap<String, VimMode>>>);

#[tauri::command]
fn vim_atextual<R: Runtime>(
    window: WebviewWindow<R>,
    active: bool,
    entry: u8,
    revision: u32,
    state: State<'_, VimAtextual>,
) {
    let mut modes = state.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mode = modes.entry(window.label().to_string()).or_default();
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

const NEW_WINDOW: &str = "new-window";
const NEW_TAB: &str = "new-tab";

/// Opens another Notework window on the same app origin, so it shares saved roots,
/// handles and documents with the others. `query` (already encoded) tells the page
/// what to show first; without it the window starts at home.
fn open_window<R: Runtime>(app: &AppHandle<R>, query: Option<&str>) -> tauri::Result<WebviewWindow<R>> {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    let label = match NEXT.fetch_add(1, Ordering::Relaxed) {
        0 => "main".to_string(),
        n => format!("window-{n}"),
    };
    // Linux starts blank so the storage features are on before the app's first load.
    #[cfg(target_os = "linux")]
    let start = WebviewUrl::External("about:blank".parse().expect("valid url"));
    #[cfg(not(target_os = "linux"))]
    let start = query.map_or_else(WebviewUrl::default, |query| WebviewUrl::App(format!("?{query}").into()));
    let window = WebviewWindowBuilder::new(app, label, start)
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
    #[cfg(target_os = "linux")]
    {
        let base = if cfg!(debug_assertions) { "http://localhost:5173/" } else { "tauri://localhost/" };
        let uri = query.map_or_else(|| base.to_string(), |query| format!("{base}?{query}"));
        window.with_webview(move |webview| {
            use webkit2gtk::WebViewExt;
            let webview = webview.inner();
            webkitgtk::enable_storage(&webview);
            webview.load_uri(&uri);
        })?;
    }
    Ok(window)
}

/// Cmd/Ctrl+Shift+T. macOS routes it through the Window menu; Windows and Linux have
/// no menu, so the page sends it here. Async because building a window inside a
/// synchronous command deadlocks on Windows.
#[tauri::command]
async fn new_window<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    open_and_focus(&app)
}

pub(crate) fn open_and_focus<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    open_window(app, None).map(|window| { let _ = window.set_focus(); }).map_err(|error| error.to_string())
}

/// Cmd/Ctrl+T: a copy of the calling window, showing `open` (a resource id) and its
/// editor when `edit` is set. macOS adds it as a tab of that window; Windows and Linux
/// have no window tabs, so it opens as another window.
#[tauri::command]
async fn new_tab<R: Runtime>(app: AppHandle<R>, window: WebviewWindow<R>, open: String, edit: bool) -> Result<(), String> {
    use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
    let mut query = format!("open={}", utf8_percent_encode(&open, NON_ALPHANUMERIC));
    if edit {
        query.push_str("&edit=1");
    }
    let tab = open_window(&app, Some(&query)).map_err(|error| error.to_string())?;
    #[cfg(target_os = "macos")]
    {
        let (Ok(parent), Ok(child)) = (window.ns_window(), tab.ns_window()) else { return Ok(()) };
        let (parent, child) = (parent as usize, child as usize);
        app.run_on_main_thread(move || {
            use objc2_app_kit::{NSWindow, NSWindowOrderingMode};
            let (Some(parent), Some(child)) = (unsafe { (parent as *const NSWindow).as_ref() }, unsafe { (child as *const NSWindow).as_ref() }) else { return };
            parent.addTabbedWindow_ordered(child, NSWindowOrderingMode::Above);
            child.makeKeyAndOrderFront(None);
        }).map_err(|error| error.to_string())?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        let _ = tab.set_focus();
    }
    Ok(())
}

/// The system clipboard for Vim's yank and put. WebKit's own clipboard read asks
/// with a paste button each time, so the desktop app reads it here instead.
#[cfg(desktop)]
#[tauri::command]
fn clipboard_read() -> Result<String, String> {
    arboard::Clipboard::new().and_then(|mut clipboard| clipboard.get_text()).map_err(|error| error.to_string())
}

#[cfg(desktop)]
#[tauri::command]
fn clipboard_write(text: String) -> Result<(), String> {
    arboard::Clipboard::new().and_then(|mut clipboard| clipboard.set_text(text)).map_err(|error| error.to_string())
}

#[cfg(mobile)]
#[tauri::command]
fn clipboard_read() -> Result<String, String> { Err("NotSupportedError: no native clipboard".into()) }

#[cfg(mobile)]
#[tauri::command]
fn clipboard_write(_text: String) -> Result<(), String> { Err("NotSupportedError: no native clipboard".into()) }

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
            &tauri::menu::MenuItem::with_id(app, NEW_TAB, "new tab", true, Some("CmdOrCtrl+T"))?,
            &tauri::menu::MenuItem::with_id(app, NEW_WINDOW, "new window", true, Some("CmdOrCtrl+Shift+T"))?,
            &Item::separator(app)?,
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
fn keep_macos_editor_keys<R: Runtime>(app: AppHandle<R>, vim_atextual: Arc<Mutex<HashMap<String, VimMode>>>) {
    use block2::RcBlock;
    use objc2_app_kit::{NSEvent, NSEventMask, NSEventModifierFlags, NSWindow, NSWindowStyleMask};
    use std::{ptr, ptr::NonNull};

    let handler = RcBlock::new(move |event: NonNull<NSEvent>| {
        let event = unsafe { event.as_ref() };
        // Keys go to the Notework window the event belongs to.
        let number = event.windowNumber();
        let Some(webview) = app.webview_windows().into_values().find(|webview| {
            webview.ns_window().ok().and_then(|window| unsafe { window.cast::<NSWindow>().as_ref() })
                .is_some_and(|window| window.windowNumber() == number)
        }) else {
            return event as *const NSEvent as *mut NSEvent;
        };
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
            let mut modes = vim_atextual.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            let mode = modes.entry(webview.label().to_string()).or_default();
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

    // The monitor intentionally lives for the process lifetime; it is installed once
    // during setup and serves every Notework window.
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
    // Must be the first plugin: a second launch hands its arguments over and exits.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        cli::accept_args(app, &args, std::path::Path::new(&cwd));
        if args.len() <= 1 {
            let _ = open_and_focus(app);
        }
    }));
    #[cfg(target_os = "macos")]
    let builder = builder.menu(menu);
    builder
        .manage(VimAtextual::default())
        .manage(updater::Updates::default())
        .manage(fs::Dropped::default())
        .manage(agents::Gateway::default())
        .manage(cli::Requests::default())
        .invoke_handler(tauri::generate_handler![
            vim_atextual,
            new_window,
            new_tab,
            clipboard_read,
            clipboard_write,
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
            agents::agent_gateway_configure,
            agents::agent_gateway_status,
            agents::agent_gateway_ready,
            agents::agent_gateway_reply,
            assistant::assistant_credential_set,
            assistant::assistant_credential_exists,
            assistant::assistant_credential_delete,
            assistant::assistant_chat,
            cli::cli_take,
            cli::cli_allow,
            cli::cli_release,
            extensions::extension_install,
            extensions::extension_link,
            extensions::extension_list,
            extensions::extension_read,
            extensions::extension_remove,
            extensions::extension_reveal,
        ])
        .on_menu_event(|app, event| {
            if event.id() == NEW_WINDOW {
                let _ = open_and_focus(app);
            } else if event.id() == NEW_TAB {
                // Only the page knows what it shows; it answers with `new_tab`.
                if let Some(window) = app.webview_windows().into_values().find(|window| window.is_focused().unwrap_or(false)) {
                    let _ = window.eval("document.dispatchEvent(new CustomEvent('notework-new-tab'));");
                }
            }
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                let state = window.state::<VimAtextual>();
                state.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(window.label());
                window.state::<agents::Gateway>().forget_window(window.label());
            }
        })
        .setup(|app| {
            app.manage(fs::Grants::load(app.handle()));
            let handle = app.handle().clone();
            app.state::<agents::Gateway>().set_dispatch(move |label, script| {
                handle.get_webview_window(label).is_some_and(|window| window.eval(script).is_ok())
            });
            updater::start(app.handle());
            #[cfg(target_os = "macos")]
            keep_macos_editor_keys(app.handle().clone(), app.state::<VimAtextual>().0.clone());
            open_window(app.handle(), None)?;
            app.state::<cli::Requests>().mark_ready();
            #[cfg(desktop)]
            if let Ok(cwd) = std::env::current_dir() {
                cli::accept_args(app.handle(), &std::env::args().collect::<Vec<_>>(), &cwd);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Notework")
        .run(|_app, _event| {
            #[cfg(any(target_os = "macos", target_os = "ios"))]
            if let tauri::RunEvent::Opened { urls } = &_event {
                cli::accept_urls(_app, urls);
            }
        });
}
