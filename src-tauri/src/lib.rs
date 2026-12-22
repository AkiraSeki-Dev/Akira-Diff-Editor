use serde::Serialize;

// Submodules are filled in as their phase lands. Commands from them are
// referenced explicitly in `generate_handler!` (no glob re-exports — the
// `#[tauri::command]` macro's hidden helpers collide with them).
mod git;
mod repos;

/// Minimal app metadata, used to verify IPC works end-to-end.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: &'static str,
    pub version: String,
}

// NOTE: keep this private. A `pub` command fn makes the `#[tauri::command]`
// macro emit `#[macro_export]` + `pub use` of its hidden helper macros,
// which rustc 1.100 rejects with E0255 in the crate root.
#[tauri::command]
fn app_info() -> AppInfo {
    AppInfo {
        name: "AKIRA Github Desktop",
        version: env!("CARGO_PKG_VERSION").to_string(),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![app_info])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
