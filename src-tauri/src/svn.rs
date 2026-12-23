use std::process::Command;

use crate::git::{parse_unified_diff, resolve_in_repo, ChangedFile, DiffLine, RepoStatus};

/**
 * SVN working-copy support (view + edit only — no commit/update yet).
 * Shells out to the `svn` CLI the same way the git backend does, and
 * reuses the git backend's unified-diff parser and path resolution.
 */

fn arg(s: &str) -> String {
    s.to_string()
}

pub(crate) fn run_svn(cwd: &str, args: &[String]) -> Result<String, String> {
    let out = Command::new("svn")
        .args(args)
        .current_dir(cwd)
        .output()
        .map_err(|e| format!("failed to run svn: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "svn command failed".to_string()
        } else {
            stderr
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

/// Verify the folder is an SVN working copy; return its root.
#[tauri::command]
pub(crate) async fn svn_open(path: String) -> Result<String, String> {
    crate::git::block(move || svn_open_sync(path)).await
}

fn svn_open_sync(path: String) -> Result<String, String> {
    let out = run_svn(
        &path,
        &[arg("info"), arg("--show-item"), arg("wc-root")],
    )?;
    let root = out.trim().to_string();
    if root.is_empty() {
        return Err("svn reported an empty working-copy root".into());
    }
    Ok(root)
}

/// Changed files in the working copy. `svn status` only lists items of
/// interest; the status letter goes into `worktreeStatus` so the rest of
/// the UI (badges, untracked detection) can reuse the git shapes.
#[tauri::command]
pub(crate) async fn svn_status(repo: String) -> Result<RepoStatus, String> {
    crate::git::block(move || svn_status_sync(repo)).await
}

fn svn_status_sync(repo: String) -> Result<RepoStatus, String> {
    let out = run_svn(&repo, &[arg("status")])?;
    let mut files = Vec::new();
    for line in out.lines() {
        if line.len() < 9 {
            continue;
        }
        let item = line.as_bytes()[0];
        let prop = line.as_bytes()[1];
        // No item and no property change — nothing to show.
        if item == b' ' && prop == b' ' {
            continue;
        }
        let status = if item != b' ' {
            item as char
        } else {
            prop as char
        };
        let path = line[8..].trim().to_string();
        if path.is_empty() {
            continue;
        }
        files.push(ChangedFile {
            index_status: ' ',
            worktree_status: status,
            path,
        });
    }
    Ok(RepoStatus {
        branch: "SVN".into(),
        ahead: 0,
        behind: 0,
        files,
    })
}

/// Working-copy diff for one file (unified, parsed to DiffLine).
/// Unversioned files produce no output — the frontend synthesizes an
/// all-adds diff, same as git untracked files.
#[tauri::command]
pub(crate) async fn svn_diff_file(
    repo: String,
    path: String,
) -> Result<Vec<DiffLine>, String> {
    crate::git::block(move || svn_diff_file_sync(repo, path)).await
}

fn svn_diff_file_sync(repo: String, path: String) -> Result<Vec<DiffLine>, String> {
    let out = run_svn(&repo, &[arg("diff"), arg("--"), arg(&path)])?;
    Ok(parse_unified_diff(&out))
}

/// File content from "base" (the pristine copy in .svn) or "worktree"
/// (on disk).
#[tauri::command]
pub(crate) async fn svn_file_content(
    repo: String,
    path: String,
    source: String,
) -> Result<String, String> {
    crate::git::block(move || svn_file_content_sync(repo, path, source)).await
}

fn svn_file_content_sync(
    repo: String,
    path: String,
    source: String,
) -> Result<String, String> {
    match source.as_str() {
        "worktree" => {
            let p = resolve_in_repo(&repo, &path)?;
            std::fs::read_to_string(&p).map_err(|e| e.to_string())
        }
        "base" => run_svn(&repo, &[arg("cat"), arg("--"), arg(&path)]),
        _ => Err("unknown content source".into()),
    }
}

/// Write edited content back to the working copy (no commit — SVN has no
/// staging).
#[tauri::command]
pub(crate) async fn svn_save_file(
    repo: String,
    path: String,
    contents: String,
) -> Result<(), String> {
    crate::git::block(move || svn_save_file_sync(repo, path, contents)).await
}

fn svn_save_file_sync(
    repo: String,
    path: String,
    contents: String,
) -> Result<(), String> {
    let p = resolve_in_repo(&repo, &path)?;
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&p, contents).map_err(|e| e.to_string())
}
