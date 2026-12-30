use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, WindowEvent};

/// Whether closing the window hides to the tray (true, default) or exits
/// the app (false). The frontend mirrors its persisted setting here on
/// startup and whenever the user toggles it in Settings.
static HIDE_TO_TRAY: AtomicBool = AtomicBool::new(true);

#[tauri::command]
fn set_hide_to_tray(hide: bool) {
    HIDE_TO_TRAY.store(hide, Ordering::Relaxed);
}

// Submodules are filled in as their phase lands. Commands from them are
// referenced explicitly in `generate_handler!` (no glob re-exports — the
// `#[tauri::command]` macro's hidden helpers collide with them).
mod ai;
mod credstore;
mod difffiles;
mod git;
mod github;
mod jira;
mod repos;
mod spawn;
mod svn;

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
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        // Tray icon: closing the window hides the app instead of quitting
        // (unsaved drafts live in memory), so the tray is the reopen point.
        .setup(|app| {
            let account =
                MenuItem::with_id(app, "settings-account", "Account", true, None::<&str>)?;
            let theme =
                MenuItem::with_id(app, "settings-theme", "Theme", true, None::<&str>)?;
            let quit = MenuItem::with_id(
                app,
                "quit",
                "Exit AKI Diff Editor",
                true,
                None::<&str>,
            )?;
            let menu = Menu::with_items(app, &[&account, &theme, &quit])?;
            TrayIconBuilder::new()
                .icon(app.default_window_icon().cloned().unwrap())
                .tooltip("AKIRA Github Desktop")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    // Both restore the window and open Settings on the
                    // matching tab (the payload picks the tab).
                    "settings-account" | "settings-theme" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.unminimize();
                            let _ = w.set_focus();
                            let tab = if event.id().as_ref() == "settings-theme" {
                                "theme"
                            } else {
                                "account"
                            };
                            let _ = w.emit("app://tray-settings", tab);
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    // Left click only. A right click is handled natively:
                    // the tray shows the menu via TrackPopupMenu, which
                    // runs a nested loop — if we show/focus the main
                    // window here first, we steal the foreground and the
                    // menu is dismissed before the user sees it.
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left, ..
                    } = event
                    {
                        if let Some(w) = tray.app_handle().get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.unminimize();
                            let _ = w.set_focus();
                            let _ = w.emit("app://tray-shown", ());
                        }
                    }
                })
                .build(app)?;
            Ok(())
        })
        // Close (X / Alt-F4): by default hides to the tray (unsaved drafts
        // live in memory); with the setting turned off it exits for real.
        // A real exit also comes from the tray's Exit item or Settings.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if HIDE_TO_TRAY.load(Ordering::Relaxed) {
                    let _ = window.hide();
                    api.prevent_close();
                    let _ = window.emit("app://tray-hidden", ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            set_hide_to_tray,
            git::repo_open,
            git::repo_remote_url,
            git::repo_delete_local,
            git::repo_status,
            git::repo_branches,
            git::repo_checkout,
            git::repo_branch_create,
            git::repo_diff_file,
            git::diff_texts,
            git::repo_stage,
            git::repo_stage_content,
            git::repo_unstage,
            git::repo_discard,
            git::repo_commit,
            git::repo_push,
            git::repo_pull,
            git::repo_fetch,
            git::repo_merge_status,
            git::repo_resolve_conflict,
            git::repo_finish_merge,
            git::repo_abort_merge,
            git::repo_upstream_diff,
            git::repo_log,
            git::repo_amend,
            git::repo_undo_commit,
            git::repo_reset_to,
            git::repo_checkout_commit,
            git::repo_revert_commit,
            git::repo_branch_from,
            git::repo_tag_commit,
            git::repo_commit_tags,
            git::repo_tag_target,
            git::repo_push_tag,
            git::repo_tags,
            git::repo_cherry_pick,
            git::repo_reorder,
            git::repo_commit_files,
            git::repo_commit_file_diff,
            git::repo_ref_file,
            git::repo_image_bytes,
            git::repo_clone,
            git::repo_file_content,
            git::repo_read_file,
            git::repo_save_file,
            git::git_save_credentials,
            git::git_remove_credentials,
            git::github_oauth_login,
            git::open_url,
            git::reveal_in_explorer,
            git::open_with_default,
            repos::repos_load,
            repos::repos_save,
            svn::svn_open,
            svn::svn_status,
            svn::svn_diff_file,
            svn::svn_file_content,
            svn::svn_save_file,
            svn::svn_wc_folders,
            svn::svn_update,
            svn::svn_checkout_rev,
            svn::svn_revert,
            svn::svn_log,
            svn::svn_revision_files,
            svn::svn_revision_file_diff,
            svn::svn_revision_file_content,
            svn::svn_commit,
            svn::svn_cleanup,
            svn::svn_revert_all,
            svn::svn_resolve_all,
            svn::svn_repo_url,
            svn::svn_lock,
            svn::svn_unlock,
            svn::svn_export,
            svn::svn_create_patch,
            svn::svn_apply_patch,
            svn::svn_relocate,
            svn::svn_branch,
            svn::svn_show_log,
            difffiles::diff_files,
            ai::ai_key_status,
            ai::ai_key_set,
            ai::ai_key_clear,
            ai::ext_ai_key_status,
            ai::ext_ai_key_set,
            ai::ext_ai_key_clear,
            ai::ai_generate_commit_message,
            jira::jira_cred_status,
            jira::jira_cred_email,
            jira::jira_cred_set,
            jira::jira_cred_clear,
            jira::jira_issue,
            jira::jira_linked,
            jira::jira_search,
            github::github_open_issues,
            github::github_issue,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
