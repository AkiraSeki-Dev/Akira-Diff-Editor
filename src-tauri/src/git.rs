//! Git backend — shells out to the `git` CLI.
//!
//! All commands take the repository path from the frontend (stateless).
//! NOTE: command fns must stay private (`fn`, not `pub fn`) — a `pub`
//! command makes the tauri command macro emit `#[macro_export]` + `pub use`
//! of its hidden helper macros, which rustc 1.100 rejects (E0255).

use serde::Serialize;
use std::path::{Component, Path, PathBuf};
use std::process::Command;

// ---------- helpers ----------

fn run_git(repo: Option<&str>, args: &[String]) -> Result<String, String> {
    let mut cmd = Command::new("git");
    cmd.args(args);
    if let Some(dir) = repo {
        cmd.current_dir(dir);
    }
    let out = cmd.output().map_err(|e| format!("failed to run git: {e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    if out.status.success() {
        Ok(stdout)
    } else {
        Err(format!(
            "{}",
            stderr.trim().lines().next().unwrap_or("git command failed")
        ))
    }
}

/// `git diff --no-index` exits 1 when files differ — not an error.
fn run_git_diff(repo: &str, args: &[String]) -> Result<String, String> {
    let out = Command::new("git")
        .args(args)
        .current_dir(repo)
        .output()
        .map_err(|e| format!("failed to run git: {e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    match out.status.code() {
        Some(0) | Some(1) => Ok(stdout),
        _ => Err(stderr.trim().to_string()),
    }
}

/// Join a repo-relative path to the repo dir, rejecting escapes.
fn resolve_in_repo(repo: &str, rel: &str) -> Result<PathBuf, String> {
    let p = Path::new(rel);
    if p.is_absolute() {
        return Err("absolute paths are not allowed".into());
    }
    for c in p.components() {
        if matches!(c, Component::ParentDir) {
            return Err("path traversal is not allowed".into());
        }
    }
    Ok(Path::new(repo).join(p))
}

fn arg(s: &str) -> String {
    s.to_string()
}

// ---------- types ----------

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ChangedFile {
    /// Index (staged) status: ' ', 'M', 'A', 'D', 'R', 'C'
    pub index_status: char,
    /// Worktree status: ' ', 'M', 'D', '?'
    pub worktree_status: char,
    pub path: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RepoStatus {
    pub branch: String,
    pub ahead: u32,
    pub behind: u32,
    pub files: Vec<ChangedFile>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    /// "context" | "add" | "del" | "hunk" | "note"
    pub kind: String,
    pub old_line: Option<u32>,
    pub new_line: Option<u32>,
    pub text: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub hash: String,
    pub short_hash: String,
    pub message: String,
    pub author: String,
    pub date: String,
}

// ---------- commands ----------

#[tauri::command]
pub(crate) fn repo_open(path: String) -> Result<String, String> {
    let out = run_git(Some(&path), &[arg("rev-parse"), arg("--show-toplevel")])?;
    Ok(out.trim().to_string())
}

#[tauri::command]
pub(crate) fn repo_status(repo: String) -> Result<RepoStatus, String> {
    let out = run_git(
        Some(&repo),
        &[arg("status"), arg("--porcelain=v1"), arg("--branch")],
    )?;
    let mut files = Vec::new();
    let mut branch = String::from("HEAD");
    let mut ahead = 0u32;
    let mut behind = 0u32;

    for line in out.lines() {
        if let Some(info) = line.strip_prefix("## ") {
            // e.g. "main...origin/main [ahead 1, behind 2]" or "HEAD (no branch)"
            let (name, rest) = match info.split_once("...") {
                Some((n, r)) => (n, r),
                None => (info, ""),
            };
            branch = name.to_string();
            if let Some(start) = rest.find('[') {
                if let Some(end) = rest.rfind(']') {
                    let spec = &rest[start + 1..end];
                    for part in spec.split(", ") {
                        if let Some(n) = part.strip_prefix("ahead ") {
                            ahead = n.parse().unwrap_or(0);
                        } else if let Some(n) = part.strip_prefix("behind ") {
                            behind = n.parse().unwrap_or(0);
                        }
                    }
                }
            }
        } else if line.len() >= 4 {
            let index_status = line.as_bytes()[0] as char;
            let worktree_status = line.as_bytes()[1] as char;
            let mut path = line[3..].to_string();
            // renames come through as "old -> new"
            if let Some(idx) = path.find(" -> ") {
                path = path[idx + 4..].to_string();
            }
            // porcelain quotes unusual paths: "path"
            let path = path.trim_matches('"').to_string();
            files.push(ChangedFile {
                index_status,
                worktree_status,
                path,
            });
        }
    }
    Ok(RepoStatus {
        branch,
        ahead,
        behind,
        files,
    })
}

#[tauri::command]
pub(crate) fn repo_branches(repo: String) -> Result<Vec<String>, String> {
    let out = run_git(
        Some(&repo),
        &[arg("branch"), arg("--format=%(refname:short)")],
    )?;
    Ok(out
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect())
}

#[tauri::command]
pub(crate) fn repo_checkout(repo: String, branch: String) -> Result<String, String> {
    run_git(Some(&repo), &[arg("checkout"), arg(&branch)])
}

#[tauri::command]
pub(crate) fn repo_branch_create(repo: String, name: String) -> Result<String, String> {
    run_git(Some(&repo), &[arg("checkout"), arg("-b"), arg(&name)])
}

fn parse_unified_diff(out: &str) -> Vec<DiffLine> {
    let mut lines: Vec<DiffLine> = Vec::new();
    let mut old_no: Option<u32> = None;
    let mut new_no: Option<u32> = None;

    for line in out.lines() {
        if line.starts_with("@@") {
            // @@ -old[,count] +new[,count] @@
            if let Some(start) = line.find("@@") {
                if let Some(end) = line.rfind("@@") {
                    if end > start + 2 {
                        let spec = &line[start + 2..end];
                        let mut parts = spec.split(" +");
                        if let Some(old_s) = parts.next() {
                            let num = old_s
                                .trim()
                                .strip_prefix('-')
                                .unwrap_or("1")
                                .split(',')
                                .next()
                                .unwrap_or("1");
                            old_no = Some(
                                num.parse::<u32>().unwrap_or(1).saturating_sub(1),
                            );
                        }
                        if let Some(new_s) = parts.next() {
                            let num = new_s
                                .trim()
                                .split(',')
                                .next()
                                .unwrap_or("1");
                            new_no = Some(
                                num.parse::<u32>().unwrap_or(1).saturating_sub(1),
                            );
                        }
                    }
                }
            }
            lines.push(DiffLine {
                kind: "hunk".into(),
                old_line: old_no,
                new_line: new_no,
                text: line.to_string(),
            });
        } else if line.starts_with('+') {
            new_no = new_no.map(|n| n + 1);
            lines.push(DiffLine {
                kind: "add".into(),
                old_line: None,
                new_line: new_no,
                text: line[1..].to_string(),
            });
        } else if line.starts_with('-') {
            old_no = old_no.map(|n| n + 1);
            lines.push(DiffLine {
                kind: "del".into(),
                old_line: old_no,
                new_line: None,
                text: line[1..].to_string(),
            });
        } else if line.starts_with('\\') {
            lines.push(DiffLine {
                kind: "note".into(),
                old_line: None,
                new_line: None,
                text: line.to_string(),
            });
        } else if line.starts_with("diff ")
            || line.starts_with("index ")
            || line.starts_with("--- ")
            || line.starts_with("+++ ")
            || line.starts_with("new file")
            || line.starts_with("deleted file")
            || line.starts_with("similarity")
            || line.starts_with("rename ")
            || line.starts_with("Binary files")
        {
            // file header lines — skip
        } else {
            old_no = old_no.map(|n| n + 1);
            new_no = new_no.map(|n| n + 1);
            let text = line.strip_prefix(' ').unwrap_or(line).to_string();
            lines.push(DiffLine {
                kind: "context".into(),
                old_line: old_no,
                new_line: new_no,
                text,
            });
        }
    }
    lines
}

#[tauri::command]
pub(crate) fn repo_diff_file(
    repo: String,
    path: String,
    staged: bool,
    new_file: bool,
) -> Result<Vec<DiffLine>, String> {
    let abs = resolve_in_repo(&repo, &path)?;

    // Untracked / brand-new files have no diff — synthesize an all-add diff.
    if new_file {
        let content = std::fs::read_to_string(&abs).map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for (i, l) in content.lines().enumerate() {
            out.push(DiffLine {
                kind: "add".into(),
                old_line: None,
                new_line: Some((i + 1) as u32),
                text: l.to_string(),
            });
        }
        return Ok(out);
    }

    let mut args = vec![arg("diff"), arg("--no-color"), arg("-U3")];
    if staged {
        args.push(arg("--staged"));
    }
    args.push(arg("--"));
    args.push(path);
    let out = run_git_diff(&repo, &args)?;
    Ok(parse_unified_diff(&out))
}

#[tauri::command]
pub(crate) fn repo_stage(repo: String, path: String) -> Result<(), String> {
    let _ = resolve_in_repo(&repo, &path)?;
    run_git(Some(&repo), &[arg("add"), arg("-A"), arg("--"), arg(&path)])?;
    Ok(())
}

#[tauri::command]
pub(crate) fn repo_unstage(repo: String, path: String) -> Result<(), String> {
    let _ = resolve_in_repo(&repo, &path)?;
    run_git(
        Some(&repo),
        &[arg("restore"), arg("--staged"), arg("--"), arg(&path)],
    )?;
    Ok(())
}

#[tauri::command]
pub(crate) fn repo_discard(repo: String, path: String) -> Result<(), String> {
    let abs = resolve_in_repo(&repo, &path)?;
    let st = run_git(
        Some(&repo),
        &[arg("status"), arg("--porcelain=v1"), arg("--"), arg(&path)],
    )?;
    let index_status = st.chars().next().unwrap_or(' ');

    if index_status == '?' {
        // Untracked: just remove it.
        remove_path(&abs)?;
    } else if index_status == 'A' {
        // Staged addition: unstage, then remove the file.
        run_git(
            Some(&repo),
            &[arg("restore"), arg("--staged"), arg("--"), arg(&path)],
        )?;
        remove_path(&abs)?;
    } else {
        // Modified/deleted: restore worktree from HEAD, then unstage.
        run_git(Some(&repo), &[arg("checkout"), arg("--"), arg(&path)])?;
        let _ = run_git(
            Some(&repo),
            &[arg("restore"), arg("--staged"), arg("--"), arg(&path)],
        );
    }
    Ok(())
}

fn remove_path(p: &Path) -> Result<(), String> {
    if p.is_dir() {
        std::fs::remove_dir_all(p).map_err(|e| e.to_string())
    } else {
        std::fs::remove_file(p).map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub(crate) fn repo_commit(repo: String, message: String) -> Result<String, String> {
    if message.trim().is_empty() {
        return Err("commit message is required".into());
    }
    run_git(Some(&repo), &[arg("commit"), arg("-m"), arg(&message)])
}

#[tauri::command]
pub(crate) fn repo_push(repo: String) -> Result<String, String> {
    match run_git(Some(&repo), &[arg("push")]) {
        Ok(out) => Ok(out.trim().to_string()),
        // No upstream yet — try to set it.
        Err(_) => {
            let out = run_git(
                Some(&repo),
                &[arg("push"), arg("-u"), arg("origin"), arg("HEAD")],
            )?;
            Ok(out.trim().to_string())
        }
    }
}

#[tauri::command]
pub(crate) fn repo_pull(repo: String) -> Result<String, String> {
    let out = run_git(Some(&repo), &[arg("pull"), arg("--ff-only")])?;
    Ok(out.trim().to_string())
}

#[tauri::command]
pub(crate) fn repo_log(repo: String, limit: u32) -> Result<Vec<Commit>, String> {
    let pretty = "--pretty=format:%H\x1f%h\x1f%s\x1f%an\x1f%aI".to_string();
    let n = format!("-n {limit}");
    let out = run_git(
        Some(&repo),
        &[arg("log"), pretty, n],
    )?;
    let mut commits = Vec::new();
    for line in out.lines() {
        let parts: Vec<&str> = line.split('\x1f').collect();
        if parts.len() == 5 {
            commits.push(Commit {
                hash: parts[0].to_string(),
                short_hash: parts[1].to_string(),
                message: parts[2].to_string(),
                author: parts[3].to_string(),
                date: parts[4].to_string(),
            });
        }
    }
    Ok(commits)
}

#[tauri::command]
pub(crate) fn repo_clone(url: String, dest: String) -> Result<String, String> {
    run_git(None, &[arg("clone"), arg(&url), arg(&dest)])?;
    Ok(dest)
}

/// Fetch a file's content from one of: "head" (HEAD), "index" (staged),
/// "worktree" (on disk). Errors mean the file doesn't exist in that source.
#[tauri::command]
pub(crate) fn repo_file_content(
    repo: String,
    path: String,
    source: String,
) -> Result<String, String> {
    match source.as_str() {
        "worktree" => {
            let p = resolve_in_repo(&repo, &path)?;
            std::fs::read_to_string(&p).map_err(|e| e.to_string())
        }
        "index" => {
            let spec = format!(":{}", path);
            run_git(Some(&repo), &[arg("show"), arg(&spec)])
        }
        "head" => {
            let spec = format!("HEAD:{}", path);
            run_git(Some(&repo), &[arg("show"), arg(&spec)])
        }
        _ => Err("unknown content source".into()),
    }
}

#[tauri::command]
pub(crate) fn repo_read_file(repo: String, path: String) -> Result<String, String> {
    let p = resolve_in_repo(&repo, &path)?;
    std::fs::read_to_string(&p).map_err(|e| e.to_string())
}

fn git_credentials_path() -> Result<PathBuf, String> {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map_err(|_| "cannot find home directory".to_string())?;
    Ok(PathBuf::from(home).join(".git-credentials"))
}

/// Store a GitHub token in ~/.git-credentials (the standard `store`
/// helper format) so push/pull authenticate without prompts.
#[tauri::command]
pub(crate) fn git_save_credentials(
    user: String,
    token: String,
) -> Result<(), String> {
    let p = git_credentials_path()?;
    let line = format!("https://{}:{}@github.com", user, token);
    let mut lines: Vec<String> = std::fs::read_to_string(&p)
        .unwrap_or_default()
        .lines()
        .map(|l| l.trim_end().to_string())
        .filter(|l| !l.is_empty() && !l.starts_with(&format!("https://{}:", user)))
        .collect();
    lines.push(line);
    std::fs::write(&p, lines.join("\n") + "\n").map_err(|e| e.to_string())?;

    // Make sure the `store` helper is active globally.
    let out = Command::new("git")
        .args(["config", "--global", "--get-all", "credential.helper"])
        .output()
        .map_err(|e| e.to_string())?;
    let current = String::from_utf8_lossy(&out.stdout);
    if !current.lines().any(|l| l.trim() == "store") {
        let add = Command::new("git")
            .args(["config", "--global", "--add", "credential.helper", "store"])
            .output()
            .map_err(|e| e.to_string())?;
        if !add.status.success() {
            return Err(String::from_utf8_lossy(&add.stderr).to_string());
        }
    }
    Ok(())
}

/// Remove a user's stored credentials (sign out).
#[tauri::command]
pub(crate) fn git_remove_credentials(user: String) -> Result<(), String> {
    let p = git_credentials_path()?;
    if !p.exists() {
        return Ok(());
    }
    let content = std::fs::read_to_string(&p).map_err(|e| e.to_string())?;
    let prefix = format!("https://{}:", user);
    let lines: Vec<&str> = content
        .lines()
        .filter(|l| !l.starts_with(&prefix))
        .collect();
    std::fs::write(&p, lines.join("\n") + "\n").map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub(crate) fn repo_save_file(repo: String, path: String, contents: String) -> Result<(), String> {
    let p = resolve_in_repo(&repo, &path)?;
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&p, contents).map_err(|e| e.to_string())
}
