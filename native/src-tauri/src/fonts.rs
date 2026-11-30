//! Installed font families, for Notework's font settings. WebKit has no browser API
//! that lists the computer's fonts, so the app asks the operating system.

/// Sorted, de-duplicated family names of the fonts installed on this computer.
#[tauri::command]
pub async fn system_fonts<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<Vec<String>, String> {
    let mut families = installed(&app)?;
    families.retain(|name| !name.trim().is_empty() && !name.starts_with('.'));
    families.sort_by_key(|name| name.to_lowercase());
    families.dedup();
    Ok(families)
}

/// AppKit's font manager lives on the main thread.
#[cfg(target_os = "macos")]
fn installed<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<Vec<String>, String> {
    let (send, receive) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        use objc2::MainThreadMarker;
        use objc2_app_kit::NSFontManager;
        let families = MainThreadMarker::new()
            .map(|mtm| NSFontManager::sharedFontManager(mtm).availableFontFamilies().iter().map(|name| name.to_string()).collect())
            .unwrap_or_default();
        let _ = send.send(families);
    }).map_err(|error| error.to_string())?;
    receive.recv().map_err(|error| error.to_string())
}

/// Fontconfig lists families on Linux; elsewhere the list is empty.
#[cfg(not(target_os = "macos"))]
fn installed<R: tauri::Runtime>(_app: &tauri::AppHandle<R>) -> Result<Vec<String>, String> {
    let Ok(output) = std::process::Command::new("fc-list").args([":", "family"]).output() else { return Ok(Vec::new()) };
    Ok(String::from_utf8_lossy(&output.stdout).lines()
        // A family with localized names is listed as `Name,Localized`.
        .filter_map(|line| line.split(',').next().map(|name| name.trim().to_string()))
        .collect())
}
