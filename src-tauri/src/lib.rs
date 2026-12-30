use std::path::PathBuf;
use std::process::Command;
use tauri::menu::{MenuBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::Emitter;
use tauri::Manager;
use tauri_plugin_updater::UpdaterExt;

mod eventkit;
#[cfg(target_os = "macos")]
mod dockmenu;

fn set_app_icon(window: &tauri::WebviewWindow, theme: tauri::Theme) {
    let icon_bytes: &[u8] = match theme {
        tauri::Theme::Light => include_bytes!("../icons/icon-light.png"),
        _ => include_bytes!("../icons/icon-dark.png"),
    };
    if let Ok(img) = image::load_from_memory(icon_bytes) {
        let (w, h) = (img.width(), img.height());
        let rgba = img.into_rgba8().into_raw();
        let icon = tauri::image::Image::new_owned(rgba, w, h);
        let _ = window.set_icon(icon);
    }
}

/// Get the piper models directory
fn piper_dir(app: &tauri::AppHandle) -> PathBuf {
    app.path().app_data_dir().unwrap().join("piper")
}

/// List available voice models
#[tauri::command]
async fn piper_list_voices(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let dir = piper_dir(&app).join("models");
    if !dir.exists() {
        return Ok(vec![]);
    }
    let mut voices = vec![];
    for entry in std::fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().to_string();
        if name.ends_with(".onnx") {
            voices.push(name.trim_end_matches(".onnx").to_string());
        }
    }
    Ok(voices)
}

/// Synthesize speech from text using piper CLI
#[tauri::command]
async fn piper_speak(
    app: tauri::AppHandle,
    text: String,
    voice: String,
    speed: Option<f32>,
) -> Result<String, String> {
    let piper_path = piper_dir(&app);
    let bin = if cfg!(target_os = "windows") {
        piper_path.join("piper.exe")
    } else {
        piper_path.join("piper")
    };

    if !bin.exists() {
        return Err("Piper not installed. Download it from Settings > TTS.".to_string());
    }

    let model_path = piper_path.join("models").join(format!("{}.onnx", voice));
    if !model_path.exists() {
        return Err(format!("Voice model '{}' not found", voice));
    }

    // Output to a temp WAV file
    let output_path = piper_path.join("output.wav");

    let mut cmd = Command::new(&bin);
    cmd.arg("--model")
        .arg(&model_path)
        .arg("--output_file")
        .arg(&output_path);

    if let Some(spd) = speed {
        cmd.arg("--length_scale")
            .arg(format!("{:.2}", 1.0 / spd));
    }

    // Pipe text via stdin
    cmd.stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start piper: {}", e))?;

    if let Some(mut stdin) = child.stdin.take() {
        use std::io::Write;
        stdin.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    }

    let output = child.wait_with_output().map_err(|e| e.to_string())?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Piper failed: {}", stderr));
    }

    Ok(output_path.to_string_lossy().to_string())
}

/// Create a child webview at the given logical coordinates inside the main window.
/// Requires the "unstable" Tauri feature.
#[tauri::command]
async fn create_inline_webview(
    app: tauri::AppHandle,
    label: String,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let window = app
        .get_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    let parsed_url = tauri::Url::parse(&url).map_err(|e| e.to_string())?;
    window
        .add_child(
            tauri::WebviewBuilder::new(&label, tauri::WebviewUrl::External(parsed_url)),
            tauri::LogicalPosition::new(x, y),
            tauri::LogicalSize::new(width, height),
        )
        .map_err(|e: tauri::Error| e.to_string())?;
    Ok(())
}

/// Reposition / resize an inline child webview
#[tauri::command]
async fn reposition_inline_webview(
    app: tauri::AppHandle,
    label: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    if let Some(webview) = app.get_webview(&label) {
        webview
            .set_position(tauri::LogicalPosition::new(x, y))
            .map_err(|e| e.to_string())?;
        webview
            .set_size(tauri::LogicalSize::new(width, height))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Close an inline child webview
#[tauri::command]
async fn close_inline_webview(app: tauri::AppHandle, label: String) -> Result<(), String> {
    if let Some(webview) = app.get_webview(&label) {
        webview.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Fetch og:image (or twitter:image) from a page's HTML head.
/// Streams only until </head> or 64 KB so it is fast.
#[tauri::command]
async fn fetch_og_image(url: String) -> Result<Option<String>, String> {
    let client = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36")
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .get(&url)
        .header("Accept", "text/html,application/xhtml+xml")
        .send()
        .await
        .map_err(|e| e.to_string())?;

    // Stream only until </head> or 64 KB
    use futures_util::StreamExt;
    let mut stream = resp.bytes_stream();
    let mut buf: Vec<u8> = Vec::with_capacity(65536);
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| e.to_string())?;
        buf.extend_from_slice(&chunk);
        if buf.len() >= 65536 { break; }
        if let Ok(s) = std::str::from_utf8(&buf) {
            if s.to_ascii_lowercase().contains("</head>") { break; }
        }
    }

    let html = String::from_utf8_lossy(&buf);
    for prop in &["og:image", "twitter:image"] {
        if let Some(img_url) = extract_meta_content(&html, prop) {
            return Ok(Some(resolve_url(&url, &img_url)));
        }
    }
    Ok(None)
}

fn extract_meta_content(html: &str, property: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let prop_lower = property.to_ascii_lowercase();
    let mut pos = 0;
    while let Some(meta_off) = lower[pos..].find("<meta") {
        let meta_pos = pos + meta_off;
        let tag_end = lower[meta_pos..].find('>').map(|p| meta_pos + p + 1).unwrap_or(html.len());
        let tag = &html[meta_pos..tag_end];
        let tag_lower = &lower[meta_pos..tag_end];
        let has_prop = tag_lower.contains(&format!("property=\"{}\"", prop_lower))
            || tag_lower.contains(&format!("property='{}'",  prop_lower))
            || tag_lower.contains(&format!("name=\"{}\"",    prop_lower))
            || tag_lower.contains(&format!("name='{}'",      prop_lower));
        if has_prop {
            if let Some(content) = extract_attr_value(tag, "content") {
                return Some(content);
            }
        }
        pos = tag_end;
    }
    None
}

fn extract_attr_value(tag: &str, attr: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    // Try attr="..."
    let dq = format!("{}=\"", attr.to_ascii_lowercase());
    if let Some(p) = lower.find(&dq) {
        let start = p + dq.len();
        let end = tag[start..].find('"')? + start;
        return Some(tag[start..end].trim().to_string());
    }
    // Try attr='...'
    let sq = format!("{}='", attr.to_ascii_lowercase());
    if let Some(p) = lower.find(&sq) {
        let start = p + sq.len();
        let end = tag[start..].find('\'')? + start;
        return Some(tag[start..end].trim().to_string());
    }
    None
}

fn resolve_url(base: &str, img_url: &str) -> String {
    if img_url.starts_with("https://") || img_url.starts_with("http://") {
        return img_url.to_string();
    }
    if img_url.starts_with("//") {
        let proto = if base.starts_with("https") { "https:" } else { "http:" };
        return format!("{}{}", proto, img_url);
    }
    if img_url.starts_with('/') {
        let proto = if base.starts_with("https") { "https" } else { "http" };
        let after = base.strip_prefix("https://").or_else(|| base.strip_prefix("http://")).unwrap_or(base);
        let host = after.split('/').next().unwrap_or("");
        return format!("{}://{}{}", proto, host, img_url);
    }
    img_url.to_string()
}

// ── Updater ───────────────────────────────────────────────────────────────────

#[derive(serde::Serialize)]
struct UpdateInfo {
    version: String,
    current_version: String,
    body: Option<String>,
}

#[tauri::command]
async fn check_for_updates(app: tauri::AppHandle) -> Result<Option<UpdateInfo>, String> {
    let updater = app.updater().map_err(|e| e.to_string())?;
    match updater.check().await.map_err(|e| e.to_string())? {
        Some(update) => Ok(Some(UpdateInfo {
            version: update.version.clone(),
            current_version: update.current_version.clone(),
            body: update.body.clone(),
        })),
        None => Ok(None),
    }
}

#[tauri::command]
async fn download_and_install_update(app: tauri::AppHandle) -> Result<(), String> {
    let updater = app.updater().map_err(|e| e.to_string())?;
    if let Some(update) = updater.check().await.map_err(|e| e.to_string())? {
        let handle = app.clone();
        update
            .download_and_install(
                move |chunk_length, content_length| {
                    let _ = handle.emit(
                        "update-download-progress",
                        serde_json::json!({
                            "chunk": chunk_length,
                            "total": content_length,
                        }),
                    );
                },
                || {},
            )
            .await
            .map_err(|e| e.to_string())?;
        app.restart();
    }
    Ok(())
}

// ── Quick Note popup ──────────────────────────────────────────────────────────

/// Toggle the frameless always-on-top quick note window.
/// Summoned by the global shortcut; also callable from the frontend.
fn toggle_quick_note(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("quicknote") {
        if win.is_visible().unwrap_or(false) && win.is_focused().unwrap_or(false) {
            let _ = win.hide();
        } else {
            let _ = win.show();
            let _ = win.set_focus();
            let _ = win.emit("quicknote:focus", ());
        }
        return;
    }
    let builder = tauri::WebviewWindowBuilder::new(
        app,
        "quicknote",
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title("Quick Note")
    .inner_size(400.0, 540.0)
    .min_inner_size(280.0, 240.0)
    .decorations(false)
    .transparent(true)
    // macOS draws a native rectangular drop shadow around borderless/transparent
    // windows, following the window bounds (not the rounded .qn-card). It compounded
    // with the card + fan CSS shadows into a ragged halo — kill it, keep only CSS.
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .visible_on_all_workspaces(true)
    .accept_first_mouse(true)
    // Stay hidden until the frontend reads the saved size pref and resizes
    // (JS calls quick_note_set_size, then shows it) — avoids a visible snap
    // from the 400x540 default to the user's chosen size on first summon.
    .visible(false);
    match builder.build() {
        Ok(w) => {
            let _ = w.set_focus();
        }
        Err(e) => eprintln!("[Gnos] quick note window failed: {}", e),
    }
}

#[tauri::command]
async fn quick_note_toggle(app: tauri::AppHandle) {
    toggle_quick_note(&app);
}

/// Move one or more paths (files or folders) to the OS Trash/Recycle Bin —
/// recoverable by the user in Finder, and actually gone from the archive folder.
/// Skips paths that don't exist (already deleted). Returns the paths that were
/// trashed so the caller can confirm.
#[tauri::command]
async fn move_to_trash(paths: Vec<String>) -> Result<Vec<String>, String> {
    let mut trashed = Vec::new();
    for p in paths {
        if !std::path::Path::new(&p).exists() {
            continue;
        }
        trash::delete(&p).map_err(|e| format!("{p}: {e}"))?;
        trashed.push(p);
    }
    Ok(trashed)
}

/// Mark a path hidden from Finder/Explorer WITHOUT renaming it — the archive's
/// `_internal/` bookkeeping folder needs to stay out of the user's way, but a
/// leading-dot rename is off the table (the fs capability scope rejects
/// dot-prefixed paths outright, the exact bug that broke the notebook index
/// twice before — see A52). This sets the OS-level hidden attribute instead:
/// same path, same normal file access for the app, just invisible in a
/// default Finder/Explorer browse. Best-effort — a failure here should never
/// block the caller, so errors are swallowed rather than propagated.
#[tauri::command]
async fn hide_path(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("chflags")
            .args(["hidden", &path])
            .status();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("attrib")
            .args(["+h", &path])
            .status();
    }
    Ok(())
}

/// Resize (and reveal) the quick note window. Used by the popup on boot to
/// restore its saved size before becoming visible, and by Settings to apply
/// a size change live while the popup is open.
#[tauri::command]
async fn quick_note_set_size(app: tauri::AppHandle, width: f64, height: f64, show: bool) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("quicknote") {
        win.set_size(tauri::LogicalSize::new(width, height))
            .map_err(|e| e.to_string())?;
        if show {
            win.show().map_err(|e| e.to_string())?;
            let _ = win.set_focus();
        }
    }
    Ok(())
}

/// A second, fully-independent main-app window — NOT a second OS process
/// (the single-instance plugin above rules that out on purpose: it's what
/// forwards a Finder file-open into the already-running instance instead of
/// spawning a duplicate). This is a second `WebviewWindow` in the SAME
/// process, running the SAME `index.html`/`App.jsx` bundle the primary
/// window does (main.jsx falls through to the default `App.jsx` branch for
/// any window label it doesn't specifically recognize — see main.jsx).
///
/// It has its own in-memory Zustand store, hydrated from disk at ITS OWN
/// boot time, with no live sync to the first window's store — two editors
/// open on the same on-disk archive is a real last-write-wins race if both
/// are touched at once. `refreshFromDisk` (useAppStore.js) mitigates this on
/// window focus — re-reads disk and overwrites the just-focused window's
/// stale copy — but that only narrows the race, it doesn't close it. This
/// is a known, accepted tradeoff (see PLAN_A38.md dock-menu follow-up), not
/// an oversight.
///
/// Labels are generated (`main-2`, `main-3`, …) since Tauri requires a
/// unique label per window and the primary window already owns "main".
/// Config mirrors the primary window's tauri.conf.json entry (size/overlay
/// titlebar/traffic-light position) — kept in sync by hand since Tauri has
/// no way to clone another window's config at runtime.
static NEXT_MAIN_WINDOW_ID: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(2);

#[tauri::command]
async fn open_new_main_window(app: tauri::AppHandle) -> Result<(), String> {
    let n = NEXT_MAIN_WINDOW_ID.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let label = format!("main-{n}");
    let builder = tauri::WebviewWindowBuilder::new(
        &app,
        &label,
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title(" ")
    .inner_size(1200.0, 800.0)
    .min_inner_size(760.0, 520.0)
    .resizable(true);
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .traffic_light_position(tauri::LogicalPosition::new(16.0, 22.0));
    let win = builder.build().map_err(|e| e.to_string())?;
    let _ = win.set_focus();
    Ok(())
}

/// Dedicated macOS-style settings window (label "settings").
/// Overlay title bar so the sidebar runs full height, like System Settings.
#[tauri::command]
async fn open_settings_window(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("settings") {
        win.show().map_err(|e| e.to_string())?;
        win.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }
    let builder = tauri::WebviewWindowBuilder::new(
        &app,
        "settings",
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title("Settings")
    .inner_size(780.0, 560.0)
    .min_inner_size(640.0, 420.0);
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    let win = builder.build().map_err(|e| e.to_string())?;
    let _ = win.set_focus();
    Ok(())
}

/// Profile window (label "profile") — stats, streak, reading log.
///
/// Builds the window if it doesn't exist yet. `visible` controls whether it's
/// shown immediately (a real user open) or created hidden (pre-warm at idle).
/// Closing the window HIDES it instead of destroying it, so it stays warm —
/// every open after the first is a native show()/focus() with zero webview
/// or JS reload. Without this, the native title-bar close button destroyed the
/// window and every reopen paid a full cold WebKit + React + vendor boot.
fn build_or_show_profile_window(app: &tauri::AppHandle, visible: bool) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("profile") {
        if visible {
            win.show().map_err(|e| e.to_string())?;
            win.set_focus().map_err(|e| e.to_string())?;
            // The window may have been pre-warmed (or last shown) with stale data;
            // tell the view to re-read the library/notebooks/log before it appears.
            let _ = win.emit("profile:refresh", ());
        }
        return Ok(());
    }
    let builder = tauri::WebviewWindowBuilder::new(
        app,
        "profile",
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title("Profile")
    .inner_size(600.0, 720.0)
    .resizable(false)
    .visible(visible);
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    let win = builder.build().map_err(|e| e.to_string())?;

    // Hide instead of destroy on close so the window stays warm for next time.
    let win_for_close = win.clone();
    win.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = win_for_close.hide();
        }
    });

    if visible {
        let _ = win.set_focus();
    }
    Ok(())
}

#[tauri::command]
async fn open_profile_window(app: tauri::AppHandle) -> Result<(), String> {
    build_or_show_profile_window(&app, true)
}

/// Pre-build the profile window hidden so the first user open is instant.
/// Called from the frontend once the main app has finished its own boot, so
/// it never competes with initial launch.
#[tauri::command]
async fn prewarm_profile_window(app: tauri::AppHandle) -> Result<(), String> {
    build_or_show_profile_window(&app, false)
}

// ── Quick View (PDF opened from Finder) ────────────────────────────────────

/// Path stashed for the quick-view window to read back on mount. Set right
/// before the window is created/shown; the frontend pulls it via
/// `quick_view_get_path` once its listener is ready, so we never race an
/// `emit` against a webview that hasn't booted yet (see open_quick_view).
struct QuickViewState(std::sync::Mutex<Option<String>>);

/// Only PDFs get the quick-view treatment — books (epub) need the full
/// library import to have anything to render (chapters, cover, progress),
/// so a non-pdf open just falls through to the normal main-window import
/// flow instead.
fn is_pdf_path(path: &str) -> bool {
    std::path::Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("pdf"))
        .unwrap_or(false)
}

/// Show (or build) the single reused "quickview" window for a PDF path opened
/// from Finder. One window total, not one per file — reopening a second PDF
/// while the first quick-view is open just re-points the same window, same
/// as the profile/settings singletons above.
fn open_quick_view(app: &tauri::AppHandle, path: String) {
    if !is_pdf_path(&path) {
        return;
    }

    if let Some(state) = app.try_state::<QuickViewState>() {
        *state.0.lock().unwrap() = Some(path.clone());
    }

    if let Some(win) = app.get_webview_window("quickview") {
        win.show().ok();
        win.set_focus().ok();
        let _ = win.emit("quickview:open", &path);
        return;
    }

    let builder = tauri::WebviewWindowBuilder::new(
        app,
        "quickview",
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title("Gnos — Quick View")
    .inner_size(900.0, 700.0)
    .min_inner_size(500.0, 400.0);
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);

    match builder.build() {
        Ok(win) => {
            let _ = win.set_focus();
            // No emit here — the webview hasn't loaded/mounted its listener
            // yet. The frontend calls quick_view_get_path on mount instead,
            // which reads the same QuickViewState set above.
        }
        Err(e) => eprintln!("[Gnos] quick view window failed: {}", e),
    }
}

/// Frontend pull for the path stashed by open_quick_view — called once on
/// the quickview window's mount, and again on `quickview:open` for a reused
/// window (a second file opened while quick-view is already showing).
#[tauri::command]
async fn quick_view_get_path(state: tauri::State<'_, QuickViewState>) -> Result<Option<String>, String> {
    Ok(state.0.lock().unwrap().clone())
}

/// Open a folder in the system file manager (Finder on macOS, Explorer on Windows, etc.)
#[tauri::command]
async fn open_in_finder(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        Command::new("open").arg(&path).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer").arg(&path).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open").arg(&path).spawn().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Reveal a single file in the system file manager WITH IT SELECTED (Finder
/// on macOS, Explorer on Windows) — unlike `open_in_finder` above, which
/// opens a path in its default app/location. PdfView's "Share" writes the
/// exported pdf to a temp file and calls this, so the file lands selected in
/// Finder and the user can right-click → Share → AirDrop/Mail/Messages —
/// the real native share sheet, without this app driving any share UI itself.
#[tauri::command]
async fn reveal_file_selected(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        Command::new("open").args(["-R", &path]).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer").args(["/select,", &path]).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        let dir = std::path::Path::new(&path)
            .parent()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or(path.clone());
        Command::new("xdg-open").arg(dir).spawn().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The real macOS share sheet (NSSharingServicePicker) — AirDrop, Mail,
/// Messages, Notes, and whatever other share extensions are installed —
/// anchored to the main window and populated with the given file. Runs on
/// the main thread (AppKit requirement) via `run_on_main_thread`; the
/// command itself returns as soon as that's scheduled, not when the picker
/// closes. PdfView's "Share" button tries this first and falls back to
/// `reveal_file_selected` (and ultimately a plain Save dialog) if it errors
/// or isn't available, since this is the one piece of new native UI code in
/// this app and I can't click-test it myself in this environment — treat it
/// as unverified until you've tried it in the real app.
#[cfg(target_os = "macos")]
#[tauri::command]
async fn share_file(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    app.run_on_main_thread(move || unsafe {
        let Ok(ns_view_ptr) = window.ns_view() else { return };
        if ns_view_ptr.is_null() {
            return;
        }
        let view: &objc2_app_kit::NSView = &*(ns_view_ptr as *const objc2_app_kit::NSView);

        let ns_path = objc2_foundation::NSString::from_str(&path);
        let url = objc2_foundation::NSURL::fileURLWithPath(&ns_path);
        // NSArray<NSURL> → the bare &NSArray (= NSArray<AnyObject>) initWithItems
        // wants. ObjC generics are erased at runtime — same class, same layout —
        // so a pointer reinterpret here is the standard escape hatch objc2 itself
        // doesn't paper over with a safe coercion.
        let items: objc2::rc::Retained<objc2_foundation::NSArray<objc2_foundation::NSURL>> =
            objc2_foundation::NSArray::from_slice(&[&*url]);
        let items_ref: &objc2_foundation::NSArray =
            &*(objc2::rc::Retained::as_ptr(&items) as *const objc2_foundation::NSArray);

        use objc2::AnyThread;
        let picker_alloc = objc2_app_kit::NSSharingServicePicker::alloc();
        let picker = objc2_app_kit::NSSharingServicePicker::initWithItems(picker_alloc, items_ref);

        // Anchor near the top-right of the webview — close enough to the
        // titlebar Share button without needing exact click coordinates
        // (which would mean reasoning about AppKit's flipped-view Y axis
        // vs. the browser's — not worth the risk for a 1pt anchor rect).
        let bounds = view.bounds();
        let rect = objc2_foundation::NSRect {
            origin: objc2_foundation::NSPoint {
                x: (bounds.size.width - 24.0).max(0.0),
                y: (bounds.size.height - 24.0).max(0.0),
            },
            size: objc2_foundation::NSSize { width: 1.0, height: 1.0 },
        };
        picker.showRelativeToRect_ofView_preferredEdge(rect, view, objc2_foundation::NSRectEdge::MinY);
    })
    .map_err(|e| e.to_string())
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
async fn share_file(_path: String) -> Result<(), String> {
    Err("native share is only available on macOS".to_string())
}

/// Copy a file's bytes — used for drag-drop from Finder where FS scope may not cover the path
#[tauri::command]
async fn copy_file_bytes(source: String) -> Result<Vec<u8>, String> {
    std::fs::read(&source).map_err(|e| format!("Failed to read {}: {}", source, e))
}

// ── Plugin system ─────────────────────────────────────────────────────────────

#[derive(serde::Serialize, serde::Deserialize, Debug, Clone)]
struct PluginManifest {
    id: String,
    name: String,
    version: String,
    #[serde(rename = "minAppVersion", default)]
    min_app_version: String,
    #[serde(default)]
    description: String,
    #[serde(default = "default_main")]
    main: String,
    #[serde(default)]
    permissions: Vec<String>,
    #[serde(default)]
    bundled: bool,
}

fn default_main() -> String { "index.js".to_string() }

/// List all community plugins found in {archive_path}/plugins/
/// Returns a list of (manifest, enabled) pairs.
#[tauri::command]
async fn plugin_list(plugins_dir: String) -> Result<Vec<PluginManifest>, String> {
    let dir = std::path::Path::new(&plugins_dir);
    if !dir.exists() { return Ok(vec![]) }
    let mut manifests = vec![];
    for entry in std::fs::read_dir(dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) { continue }
        let manifest_path = entry.path().join("manifest.json");
        if !manifest_path.exists() { continue }
        match std::fs::read_to_string(&manifest_path) {
            Ok(raw) => match serde_json::from_str::<PluginManifest>(&raw) {
                Ok(m) => manifests.push(m),
                Err(e) => eprintln!("[Gnos] Bad manifest in {:?}: {}", manifest_path, e),
            },
            Err(e) => eprintln!("[Gnos] Cannot read manifest {:?}: {}", manifest_path, e),
        }
    }
    Ok(manifests)
}

/// Read the JS bundle for a community plugin.
/// plugins_dir is the full path to the plugins/ folder.
#[tauri::command]
async fn plugin_load_bundle(plugins_dir: String, plugin_id: String, main_file: String) -> Result<String, String> {
    let path = std::path::Path::new(&plugins_dir)
        .join(&plugin_id)
        .join(&main_file);
    std::fs::read_to_string(&path)
        .map_err(|e| format!("Cannot read plugin bundle {:?}: {}", path, e))
}

/// Create the plugins directory if it doesn't exist.
#[tauri::command]
async fn plugin_ensure_dir(plugins_dir: String) -> Result<(), String> {
    std::fs::create_dir_all(&plugins_dir).map_err(|e| e.to_string())
}

/// Fetch the community plugin registry JSON from a URL.
#[tauri::command]
async fn plugin_fetch_registry(url: String) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .user_agent("Gnos/0.1")
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;
    let body = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Network error: {}", e))?
        .text()
        .await
        .map_err(|e| e.to_string())?;
    Ok(body)
}

/// Download and install a community plugin from GitHub release assets.
/// Creates {plugins_dir}/{plugin_id}/manifest.json and index.js.
#[tauri::command]
async fn plugin_install(
    plugins_dir: String,
    plugin_id: String,
    manifest_url: String,
    bundle_url: String,
) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .user_agent("Gnos/0.1")
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;

    let plugin_dir = std::path::Path::new(&plugins_dir).join(&plugin_id);
    std::fs::create_dir_all(&plugin_dir).map_err(|e| e.to_string())?;

    // Download manifest
    let manifest_bytes = client
        .get(&manifest_url)
        .send()
        .await
        .map_err(|e| format!("Failed to fetch manifest: {}", e))?
        .bytes()
        .await
        .map_err(|e| e.to_string())?;
    std::fs::write(plugin_dir.join("manifest.json"), &manifest_bytes)
        .map_err(|e| format!("Failed to write manifest: {}", e))?;

    // Download bundle
    let bundle_bytes = client
        .get(&bundle_url)
        .send()
        .await
        .map_err(|e| format!("Failed to fetch bundle: {}", e))?
        .bytes()
        .await
        .map_err(|e| e.to_string())?;
    std::fs::write(plugin_dir.join("index.js"), &bundle_bytes)
        .map_err(|e| format!("Failed to write bundle: {}", e))?;

    Ok(())
}

/// Remove a community plugin's folder from the plugins directory.
#[tauri::command]
async fn plugin_uninstall(plugins_dir: String, plugin_id: String) -> Result<(), String> {
    let plugin_dir = std::path::Path::new(&plugins_dir).join(&plugin_id);
    if plugin_dir.exists() {
        std::fs::remove_dir_all(&plugin_dir).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Check if piper binary is installed
#[tauri::command]
async fn piper_check(app: tauri::AppHandle) -> Result<bool, String> {
    let piper_path = piper_dir(&app);
    let bin = if cfg!(target_os = "windows") {
        piper_path.join("piper.exe")
    } else {
        piper_path.join("piper")
    };
    Ok(bin.exists())
}

/// Install bundled piper binary + voices from app resources into app_data_dir/piper/
/// Skips files that already exist (idempotent). Call on startup.
#[tauri::command]
async fn piper_install_bundled(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    use tauri::Manager;
    let dest_dir = piper_dir(&app);
    let models_dir = dest_dir.join("models");
    std::fs::create_dir_all(&models_dir).map_err(|e| e.to_string())?;

    let resource_dir = app.path().resource_dir().map_err(|e| e.to_string())?;
    let piper_resources = resource_dir.join("piper");

    if !piper_resources.exists() {
        return Ok(vec![]); // no bundled resources — silently no-op
    }

    let mut installed = vec![];

    // Copy binary
    let bin_src = if cfg!(target_os = "windows") {
        piper_resources.join("piper.exe")
    } else {
        piper_resources.join("piper")
    };
    let bin_dst = if cfg!(target_os = "windows") {
        dest_dir.join("piper.exe")
    } else {
        dest_dir.join("piper")
    };
    if bin_src.exists() && !bin_dst.exists() {
        std::fs::copy(&bin_src, &bin_dst).map_err(|e| format!("copy binary: {}", e))?;
        // Make executable on Unix
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = std::fs::metadata(&bin_dst).map_err(|e| e.to_string())?.permissions();
            perms.set_mode(0o755);
            std::fs::set_permissions(&bin_dst, perms).map_err(|e| e.to_string())?;
        }
        installed.push("piper".to_string());
    }

    // Copy model files (.onnx + .onnx.json)
    let models_src = piper_resources.join("models");
    if models_src.exists() {
        for entry in std::fs::read_dir(&models_src).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let name = entry.file_name().to_string_lossy().to_string();
            let dst = models_dir.join(&name);
            if !dst.exists() {
                std::fs::copy(entry.path(), &dst).map_err(|e| format!("copy {}: {}", name, e))?;
                if name.ends_with(".onnx") {
                    installed.push(name.trim_end_matches(".onnx").to_string());
                }
            }
        }
    }

    Ok(installed)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .manage(QuickViewState(std::sync::Mutex::new(None)))
    .plugin(tauri_plugin_updater::Builder::new().build())
    .plugin(tauri_plugin_process::init())
    .plugin(tauri_plugin_fs::init())
    .plugin(tauri_plugin_deep_link::init())
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_shell::init())
    // Second launch (e.g. double-clicking another PDF in Finder while Gnos
    // is already running) gets its argv forwarded here instead of spawning a
    // duplicate process. argv[0] is the exe path, so a real file path (if
    // the OS launched us with one) is argv[1]. Cold launches with a file
    // already open are instead caught by the RunEvent::Opened arm below —
    // this handler only covers the "app already running" case.
    .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
      if let Some(path) = argv.get(1) {
        open_quick_view(app, path.clone());
      }
    }))
    .plugin(
      tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, _shortcut, event| {
          if event.state() == tauri_plugin_global_shortcut::ShortcutState::Pressed {
            toggle_quick_note(app);
          }
        })
        .build(),
    )
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }

      let handle = app.handle();

      let gnos = SubmenuBuilder::new(handle, "Gnos")
        .item(&PredefinedMenuItem::about(handle, None, None)?)
        .item(&PredefinedMenuItem::separator(handle)?)
        .item(&tauri::menu::MenuItem::with_id(handle, "open_profile", "Profile…", true, None::<&str>)?)
        .item(&tauri::menu::MenuItem::with_id(handle, "profile_settings", "Settings…", true, Some("CmdOrCtrl+,"))?)
        .item(&PredefinedMenuItem::separator(handle)?)
        .item(&PredefinedMenuItem::hide(handle, None)?)
        .item(&PredefinedMenuItem::hide_others(handle, None)?)
        .item(&PredefinedMenuItem::show_all(handle, None)?)
        .item(&PredefinedMenuItem::separator(handle)?)
        .item(&PredefinedMenuItem::quit(handle, None)?)
        .build()?;

      // PDF editor save/export — id-routed through the same "menu" event as
      // everything else (see .on_menu_event below); App.jsx only acts on
      // these while the pdf view is active, so they're harmless elsewhere.
      let file_menu = SubmenuBuilder::new(handle, "File")
        .item(&tauri::menu::MenuItem::with_id(handle, "new_notebook", "New Note", true, Some("CmdOrCtrl+N"))?)
        .item(&tauri::menu::MenuItem::with_id(handle, "new_sketchbook", "New Sketch…", true, None::<&str>)?)
        .item(&tauri::menu::MenuItem::with_id(handle, "new_deck", "New Deck…", true, None::<&str>)?)
        .item(&PredefinedMenuItem::separator(handle)?)
        .item(&tauri::menu::MenuItem::with_id(handle, "import", "Import Books…", true, None::<&str>)?)
        .item(&tauri::menu::MenuItem::with_id(handle, "import_audio", "Import Audio…", true, None::<&str>)?)
        .item(&PredefinedMenuItem::separator(handle)?)
        .item(&tauri::menu::MenuItem::with_id(handle, "pdf_save", "Save", true, Some("CmdOrCtrl+S"))?)
        .item(&tauri::menu::MenuItem::with_id(handle, "pdf_export", "Share / Export PDF…", true, Some("CmdOrCtrl+Shift+S"))?)
        .build()?;

      let edit = SubmenuBuilder::new(handle, "Edit")
        .item(&PredefinedMenuItem::undo(handle, None)?)
        .item(&PredefinedMenuItem::redo(handle, None)?)
        .separator()
        .item(&PredefinedMenuItem::cut(handle, None)?)
        .item(&PredefinedMenuItem::copy(handle, None)?)
        .item(&PredefinedMenuItem::paste(handle, None)?)
        .item(&PredefinedMenuItem::select_all(handle, None)?)
        .build()?;

      let view = SubmenuBuilder::new(handle, "View")
        .item(&tauri::menu::MenuItem::with_id(handle, "tab_library", "Library", true, None::<&str>)?)
        .item(&tauri::menu::MenuItem::with_id(handle, "tab_books", "Books", true, None::<&str>)?)
        .item(&tauri::menu::MenuItem::with_id(handle, "tab_audiobooks", "Audiobooks", true, None::<&str>)?)
        .item(&tauri::menu::MenuItem::with_id(handle, "tab_notebooks", "Notebooks", true, None::<&str>)?)
        .item(&tauri::menu::MenuItem::with_id(handle, "tab_collections", "Collections", true, None::<&str>)?)
        .item(&PredefinedMenuItem::separator(handle)?)
        .item(&tauri::menu::MenuItem::with_id(handle, "open_calendar", "Calendar", true, None::<&str>)?)
        .item(&tauri::menu::MenuItem::with_id(handle, "open_kanban", "Task Board", true, None::<&str>)?)
        .item(&PredefinedMenuItem::separator(handle)?)
        .item(&tauri::menu::MenuItem::with_id(handle, "filter_all", "Show Everything", true, Some("CmdOrCtrl+Alt+0"))?)
        .item(&tauri::menu::MenuItem::with_id(handle, "filter_book", "Show Books", true, Some("CmdOrCtrl+Alt+1"))?)
        .item(&tauri::menu::MenuItem::with_id(handle, "filter_audio", "Show Audio", true, Some("CmdOrCtrl+Alt+2"))?)
        .item(&tauri::menu::MenuItem::with_id(handle, "filter_notebook", "Show Notes", true, Some("CmdOrCtrl+Alt+3"))?)
        .item(&tauri::menu::MenuItem::with_id(handle, "filter_sketchbook", "Show Sketches", true, Some("CmdOrCtrl+Alt+4"))?)
        .item(&tauri::menu::MenuItem::with_id(handle, "filter_flashcard", "Show Cards", true, Some("CmdOrCtrl+Alt+5"))?)
        .item(&PredefinedMenuItem::separator(handle)?)
        .item(&tauri::menu::MenuItem::with_id(handle, "manage_collections", "Manage Collections…", true, Some("CmdOrCtrl+Shift+M"))?)
        .item(&PredefinedMenuItem::separator(handle)?)
        .item(&tauri::menu::MenuItem::with_id(handle, "reload_library", "Reload Library", true, Some("CmdOrCtrl+R"))?)
        .item(&PredefinedMenuItem::separator(handle)?)
        .item(&tauri::menu::MenuItem::with_id(handle, "customize_toolbar", "Customize Toolbar…", true, None::<&str>)?)
        .item(&tauri::menu::MenuItem::with_id(handle, "page_settings", "Page Settings…", true, Some("CmdOrCtrl+Alt+,"))?)
        .build()?;

      let window_menu = SubmenuBuilder::new(handle, "Window")
        .item(&tauri::menu::MenuItem::with_id(handle, "new_window", "New Window", true, Some("CmdOrCtrl+Shift+N"))?)
        .item(&PredefinedMenuItem::separator(handle)?)
        .item(&PredefinedMenuItem::minimize(handle, Some("Minimize"))?)
        .item(&PredefinedMenuItem::maximize(handle, Some("Zoom"))?)
        .item(&tauri::menu::MenuItem::with_id(handle, "fullscreen", "Enter Full Screen", true, Some("Ctrl+Command+F"))?)
        .build()?;

      let menu = MenuBuilder::new(handle)
        .items(&[&gnos, &file_menu, &edit, &view, &window_menu])
        .build()?;

      app.set_menu(menu)?;

      // Quick note summon shortcut — Option+N (Alt+N), works while any app is focused.
      {
        use tauri_plugin_global_shortcut::GlobalShortcutExt;
        if let Err(e) = app.global_shortcut().register("Alt+N") {
          eprintln!("[Gnos] quick note shortcut registration failed: {}", e);
        }
      }

      let window = app.get_webview_window("main").unwrap();

      // macOS: the title bar style + traffic-light position are set once via
      // tauri.conf.json (titleBarStyle: Overlay + trafficLightPosition). We do
      // NOT re-apply the title bar style here — a runtime re-style forces a
      // titlebar relayout on every launch (startup lag) and, combined with the
      // traffic-light inset, could re-fire the inset in a loop (window-server
      // freeze). Config-only keeps it a one-shot at window creation.

      #[cfg(any(target_os = "windows", target_os = "linux"))]
      {
        window.set_decorations(true)?;
      }

      // Set icon based on current system theme, and update on theme change
      let initial_theme = window.theme().unwrap_or(tauri::Theme::Dark);
      set_app_icon(&window, initial_theme);
      let window_for_theme = window.clone();
      window.on_window_event(move |event| {
        if let tauri::WindowEvent::ThemeChanged(theme) = event {
          set_app_icon(&window_for_theme, *theme);
        }
      });

      // Dock right-click → "New Window" (see dockmenu.rs for why this needs
      // raw AppKit method-patching rather than a Tauri config option).
      #[cfg(target_os = "macos")]
      dockmenu::install(app.handle());

      Ok(())
    })
    .invoke_handler(tauri::generate_handler![
      piper_list_voices,
      piper_speak,
      piper_check,
      piper_install_bundled,
      plugin_list,
      plugin_load_bundle,
      plugin_ensure_dir,
      plugin_fetch_registry,
      plugin_install,
      plugin_uninstall,
      copy_file_bytes,
      open_in_finder,
      reveal_file_selected,
      share_file,
      quick_note_toggle,
      move_to_trash,
      hide_path,
      quick_note_set_size,
      open_new_main_window,
      open_settings_window,
      open_profile_window,
      prewarm_profile_window,
      quick_view_get_path,
      create_inline_webview,
      reposition_inline_webview,
      close_inline_webview,
      fetch_og_image,
      check_for_updates,
      download_and_install_update,
      eventkit::eventkit_fetch,
      eventkit::eventkit_status,
    ])
    .on_menu_event(|app, event| {
      let id = event.id().as_ref();
      if id == "fullscreen" {
        if let Some(win) = app.get_webview_window("main") {
          let is_fs = win.is_fullscreen().unwrap_or(false);
          let _ = win.set_fullscreen(!is_fs);
        }
        return;
      }
      if id == "new_window" {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
          let _ = open_new_main_window(app).await;
        });
        return;
      }
      // ⌘N in the quick note popup means a new quick note, not a library note.
      if id == "new_notebook" {
        if let Some(win) = app.get_webview_window("quicknote") {
          if win.is_focused().unwrap_or(false) {
            let _ = win.emit("quicknote:new", ());
            return;
          }
        }
      }
      app.emit("menu", id).unwrap();
    })
    .build(tauri::generate_context!())
    .expect("error while building tauri application")
    .run(|app_handle, event| {
      // Cold launch with a file already attached (double-click in Finder
      // when Gnos isn't running) surfaces here rather than through argv —
      // macOS delivers it as an Opened event, not a CLI arg. The
      // already-running case is handled by the single-instance plugin above
      // instead; this arm only fires once, at startup. RunEvent::Opened only
      // exists on macOS/iOS in Tauri's own enum (gated `#[cfg(any(target_os
      // = "macos", target_os = "ios"))]`) — this was silently never
      // compiling on Linux/Windows CI until a build there actually ran far
      // enough to hit it (see HANDOFF_A38.md session 12).
      #[cfg(target_os = "macos")]
      if let tauri::RunEvent::Opened { urls } = event {
        for url in urls {
          if let Ok(path) = url.to_file_path() {
            open_quick_view(app_handle, path.to_string_lossy().to_string());
          }
        }
      }
      #[cfg(not(target_os = "macos"))]
      { let _ = (app_handle, event); }
    });
}