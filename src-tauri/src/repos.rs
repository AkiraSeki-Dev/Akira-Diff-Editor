//! Repo list persistence (JSON in the app data dir) and alias handling.

use serde::{Deserialize, Serialize};
use tauri::Manager;

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RepoEntry {
    pub id: String,
    pub name: String,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clone_url: Option<String>,
    /// "git" | "svn" — older lists predate SVN support and omit it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// Sidebar lock icon state (GitHub privacy check / clone list).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_private: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alias_prefix: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alias_suffix: Option<String>,
    /// Full display-name override — wins over prefix/suffix when set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    /// Sidebar group ("folder") the repo is filed under, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
}

fn repos_file(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("repos.json"))
}

#[tauri::command]
pub(crate) fn repos_load(app: tauri::AppHandle) -> Result<Vec<RepoEntry>, String> {
    let p = repos_file(&app)?;
    if !p.exists() {
        return Ok(Vec::new());
    }
    let raw = std::fs::read_to_string(&p).map_err(|e| e.to_string())?;
    serde_json::from_str(&raw).map_err(|e| format!("corrupt repo list: {e}"))
}

#[tauri::command]
pub(crate) fn repos_save(
    app: tauri::AppHandle,
    repos: Vec<RepoEntry>,
) -> Result<(), String> {
    let p = repos_file(&app)?;
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let raw = serde_json::to_string_pretty(&repos).map_err(|e| e.to_string())?;
    std::fs::write(&p, raw).map_err(|e| e.to_string())
}
