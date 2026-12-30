use serde::Serialize;
use std::fs;

/// Cap on the content of a single new file (a diff doesn't exist yet for
/// unversioned files — we send the file itself, marked as new).
const NEW_FILE_CAP: usize = 8_000;
const DIFF_CAP: usize = 8_000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDiffOut {
    pub path: String,
    pub diff: String,
}

fn arg(s: &str) -> String {
    s.to_string()
}

fn run(cwd: &str, bin: &str, args: &[String]) -> Result<String, String> {
    let mut cmd = crate::spawn::new_command(bin);
    cmd.args(args);
    cmd.current_dir(cwd);
    let out = cmd
        .output()
        .map_err(|e| format!("failed to run {bin}: {e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("{bin} command failed")
        } else {
            stderr
        });
    }
    Ok(stdout)
}

fn cap(s: &str, cap: usize) -> String {
    if s.chars().count() <= cap {
        return s.to_string();
    }
    let cut: String = s.chars().take(cap).collect();
    format!("{cut}\n[…truncated…]")
}

/// Collect the diff text of the given paths, one entry per path. Used to
/// feed the commit-message generator. Git: `git diff HEAD -- <path>`
/// (untracked files → their content, marked as new). SVN: `svn diff
/// <path>` (unversioned files → their content, marked as new).
#[tauri::command]
pub(crate) async fn diff_files(
    kind: String,
    repo: String,
    paths: Vec<String>,
) -> Result<Vec<FileDiffOut>, String> {
    crate::git::block(move || diff_files_sync(&kind, &repo, &paths))
        .await
}

fn diff_files_sync(kind: &str, repo: &str, paths: &[String]) -> Result<Vec<FileDiffOut>, String> {
    let mut out = Vec::new();
    for p in paths {
        let diff = if kind == "svn" { svn_file_diff(repo, p)? } else { git_file_diff(repo, p)? };
        out.push(FileDiffOut {
            path: p.clone(),
            diff,
        });
    }
    Ok(out)
}

fn new_file_content(repo: &str, p: &str) -> String {
    match fs::read_to_string(format!("{repo}/{p}")) {
        Ok(c) => format!("(new file)\n{c}", c = cap(&c, NEW_FILE_CAP)),
        Err(e) => format!("(new file, unreadable: {e})"),
    }
}

fn git_file_diff(repo: &str, p: &str) -> Result<String, String> {
    let st = run(repo, "git", &[arg("status"), arg("--porcelain"), arg("--"), arg(p)])?;
    let line = st.lines().find(|l| l.ends_with(p) || l.contains(&format!(" -> {p}")));
    let code = line
        .map(|l| l.chars().take(2).collect::<String>())
        .unwrap_or_default();
    if code == "?? " || code == "??" {
        return Ok(new_file_content(repo, p));
    }
    if code.starts_with('D') {
        return Ok(format!("(file deleted) {p}"));
    }
    let d = run(
        repo,
        "git",
        &[arg("diff"), arg("HEAD"), arg("--"), arg(p)],
    )?;
    Ok(cap(&d, DIFF_CAP))
}

fn svn_file_diff(repo: &str, p: &str) -> Result<String, String> {
    let st = run(repo, "svn", &[arg("status"), arg("--"), arg(p)])?;
    let item = st
        .lines()
        .next()
        .and_then(|l| l.as_bytes().first())
        .copied();
    if Some(b'?') == item {
        return Ok(new_file_content(repo, p));
    }
    if Some(b'D') == item {
        return Ok(format!("(file deleted) {p}"));
    }
    let d = run(repo, "svn", &[arg("diff"), arg("--"), arg(p)])?;
    Ok(cap(&d, DIFF_CAP))
}
