//! Git backend — shells out to the `git` CLI.
//!
//! All commands take the repository path from the frontend (stateless).
//! NOTE: command fns must stay private (`fn`, not `pub fn`) — a `pub`
//! command makes the tauri command macro emit `#[macro_export]` + `pub use`
//! of its hidden helper macros, which rustc 1.100 rejects (E0255).

use serde::Serialize;
use std::io::{BufReader, Read};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use tauri::{AppHandle, Emitter};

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

/// Like `run_git` but writes `stdin` to the child's standard input (for
/// `git hash-object --stdin`).
fn run_git_stdin(
    repo: Option<&str>,
    args: &[String],
    stdin: &str,
) -> Result<String, String> {
    use std::io::Write;
    let mut cmd = Command::new("git");
    cmd.args(args);
    if let Some(dir) = repo {
        cmd.current_dir(dir);
    }
    cmd.stdin(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("failed to run git: {e}"))?;
    if let Some(mut s) = child.stdin.take() {
        s.write_all(stdin.as_bytes())
            .map_err(|e| format!("failed to write to git stdin: {e}"))?;
    }
    let out = child
        .wait_with_output()
        .map_err(|e| format!("failed to wait for git: {e}"))?;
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

/// Run a blocking closure on the thread pool and hand back its result.
/// Tauri runs *sync* commands on the main thread, which freezes the UI
/// while git/svn works — so every heavy command is an async wrapper
/// around its `*_sync` body dispatched through this helper.
pub(crate) async fn block<F, T>(f: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
}

/// Payload for the `git-progress` event streamed to the frontend while
/// clone/pull run.
#[derive(Serialize, Clone)]
struct GitProgressEvent {
    phase: String,
    line: String,
}

/// Like `run_git` but streams stderr progress lines to the frontend as
/// they arrive (`git-progress` event) — for long network operations.
/// Git rewrites progress with `\r`, so chunks are split on both `\r`
/// and `\n`.
fn run_git_progress(
    app: &AppHandle,
    repo: Option<&str>,
    args: &[String],
    phase: &str,
) -> Result<String, String> {
    let mut cmd = Command::new("git");
    cmd.args(args);
    if let Some(dir) = repo {
        cmd.current_dir(dir);
    }
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("failed to run git: {e}"))?;
    let mut stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();

    // Drain stdout on a thread so a chatty command can't deadlock us
    // while we read stderr.
    let out_thread = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = Read::read_to_end(&mut stdout, &mut buf);
        buf
    });

    // Git updates progress in place with `\r` (no `\n` until the phase
    // ends), so line-based reads would freeze the UI mid-transfer —
    // read raw bytes and emit on every `\r`/`\n` boundary.
    let mut last_line = String::from("git command failed");
    let mut reader = BufReader::new(stderr);
    let mut pending = String::new();
    let mut buf = [0u8; 1024];
    loop {
        let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        pending.push_str(&String::from_utf8_lossy(&buf[..n]));
        loop {
            let cut = pending
                .char_indices()
                .find(|&(_, c)| c == '\r' || c == '\n')
                .map(|(i, _)| i);
            let Some(cut) = cut else { break };
            let seg: String = pending.drain(..=cut).collect();
            let t = seg.trim();
            if !t.is_empty() {
                last_line = t.to_string();
                let _ = app.emit(
                    "git-progress",
                    GitProgressEvent {
                        phase: phase.to_string(),
                        line: t.to_string(),
                    },
                );
            }
        }
    }
    let t = pending.trim();
    if !t.is_empty() {
        last_line = t.to_string();
        let _ = app.emit(
            "git-progress",
            GitProgressEvent {
                phase: phase.to_string(),
                line: t.to_string(),
            },
        );
    }

    let status = child.wait().map_err(|e| e.to_string())?;
    let out = out_thread.join().unwrap_or_default();
    let stdout = String::from_utf8_lossy(&out).to_string();
    if status.success() {
        Ok(stdout)
    } else {
        Err(last_line)
    }
}

/// Like `run_git` but keeps stdout as raw bytes (for binary file content).
fn run_git_bytes(repo: Option<&str>, args: &[String]) -> Result<Vec<u8>, String> {
    let mut cmd = Command::new("git");
    cmd.args(args);
    if let Some(dir) = repo {
        cmd.current_dir(dir);
    }
    let out = cmd.output().map_err(|e| format!("failed to run git: {e}"))?;
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    if out.status.success() {
        Ok(out.stdout)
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
pub(crate) fn resolve_in_repo(repo: &str, rel: &str) -> Result<PathBuf, String> {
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

fn url_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < b.len() => {
                let h = (b[i + 1] as char).to_digit(16);
                let l = (b[i + 2] as char).to_digit(16);
                match (h, l) {
                    (Some(h), Some(l)) => {
                        out.push((h * 16 + l) as u8);
                        i += 3;
                    }
                    _ => {
                        out.push(b[i]);
                        i += 1;
                    }
                }
            }
            c => {
                out.push(c);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

// ---------- browser sign-in (GitHub OAuth loopback flow) ----------

#[tauri::command]
pub(crate) fn open_url(url: String) -> Result<(), String> {
    // Shell out to a browser for the OAuth URL. Both `cmd /C start`
    // (splits on '&') and `explorer.exe <url>` (splits on '=') mangle
    // query-string URLs, so use ShellExecuteW via the `opener` crate,
    // which hands the string verbatim to the default browser.
    if cfg!(target_os = "windows") {
        opener::open(&url).map_err(|e| e.to_string())
    } else {
        Command::new("xdg-open")
            .arg(&url)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
}

/// Browser-based GitHub sign-in (loopback flow, same as VS Code).
/// Opens the system browser on github.com, catches the redirect on a
/// local port, exchanges the code for an access token. Blocks up to 4 min.
#[tauri::command]
pub(crate) async fn github_oauth_login(client_id: String) -> Result<String, String> {
    // Sync Tauri commands run on the main thread and would freeze the UI
    // for the whole browser wait — do the blocking work off-main.
    tauri::async_runtime::spawn_blocking(move || oauth_login_inner(client_id))
        .await
        .map_err(|e| e.to_string())?
}

fn oauth_debug(msg: &str) {
    use std::io::Write;
    let p = std::env::temp_dir().join("akira-oauth-debug.log");
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&p)
    {
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let _ = writeln!(f, "[{ts}] {msg}");
    }
}

fn oauth_login_inner(client_id: String) -> Result<String, String> {
    use std::io::{Read, Write};

    // Must exactly match the redirect URI registered on the OAuth App
    // (GitHub does not apply the any-port loopback rule for OAuth Apps).
    const CALLBACK_PORT: u16 = 8080;
    let listener = std::net::TcpListener::bind(("127.0.0.1", CALLBACK_PORT))
        .map_err(|e| format!("Port {CALLBACK_PORT} is busy — close whatever is using it and retry ({e})"))?;
    let port = CALLBACK_PORT;

    let url = format!(
        // read:org is required for the API to resolve org membership
        // (without it, org repos never appear in /user/repos).
        "https://github.com/login/oauth/authorize?client_id={}&redirect_uri=http://127.0.0.1:{}/callback&scope=repo%2Cread:org&state=akira",
        client_id, port
    );
    oauth_debug(&format!("client_id={client_id} authorize_url={url}"));
    open_url(url)?;

    let _ = listener.set_nonblocking(true);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(240);
    let mut outcome: Option<Result<String, String>> = None;
    while outcome.is_none() {
        if std::time::Instant::now() > deadline {
            outcome = Some(Err("Timed out waiting for the browser sign-in".into()));
            continue;
        }
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(5)));
                let mut buf = [0u8; 2048];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                let line = req.lines().next().unwrap_or("???");
                let header = |name: &str| -> String {
                    req.lines()
                        .find_map(|l| {
                            let (k, v) = l.split_once(':')?;
                            (k.eq_ignore_ascii_case(name)).then(|| v.trim().to_string())
                        })
                        .unwrap_or_default()
                };
                oauth_debug(&format!(
                    "redirect: {line} | referer: {} | ua: {}",
                    header("referer"),
                    header("user-agent")
                ));
                let target = req
                    .lines()
                    .next()
                    .and_then(|l| l.split_whitespace().nth(1))
                    .unwrap_or("");
                let mut code: Option<String> = None;
                let mut err: Option<String> = None;
                if let Some(q) = target.split('?').nth(1) {
                    for kv in q.split('&') {
                        if let Some(v) = kv.strip_prefix("code=") {
                            code = Some(v.to_string());
                        } else if let Some(v) = kv.strip_prefix("error_description=") {
                            err = Some(url_decode(v));
                        } else if let Some(v) = kv.strip_prefix("error=") {
                            err.get_or_insert_with(|| v.to_string());
                        }
                    }
                }
                let (title, msg) = match (&code, &err) {
                    (Some(_), _) => (
                        "Sign-in complete",
                        "You can close this tab and return to AKIRA Github Desktop.",
                    ),
                    (_, Some(e)) => ("Sign-in failed", e.as_str()),
                    _ => ("Sign-in failed", "No code received."),
                };
                let body = format!(
                    "<!doctype html><html><body style=\"font-family:sans-serif;background:#101010;color:#ddd;text-align:center;padding-top:90px\"><h3>{}</h3><p>{}</p></body></html>",
                    title, msg
                );
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes());
                outcome = Some(match code {
                    Some(c) => Ok(c),
                    None => Err(err.unwrap_or_else(|| "Browser sign-in failed".into())),
                });
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(std::time::Duration::from_millis(150));
            }
            Err(_) => outcome = Some(Err("Local sign-in listener closed".into())),
        }
    }

    let code = outcome
        .take()
        .unwrap_or(Err("Browser sign-in failed".into()))?;

    // New-platform OAuth apps require the client secret for the token
    // exchange. Personal app — keep this repo private.
    const GITHUB_CLIENT_SECRET: &str = "f46ab736f0191acd895e3d48967e0f196205593f";
    let body = format!(
        "client_id={}&client_secret={}&code={}&redirect_uri=http%3A%2F%2F127.0.0.1%3A{}%2Fcallback&grant_type=authorization_code",
        client_id, GITHUB_CLIENT_SECRET, code, port
    );
    let resp = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?
        .post("https://github.com/login/oauth/access_token")
        .header("Accept", "application/json")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .map_err(|e| e.to_string())?;
    let resp_text = resp.text().map_err(|e| e.to_string())?;
    oauth_debug(&format!("token_response: {resp_text}"));
    let token: serde_json::Value = serde_json::from_str(&resp_text).map_err(|e| e.to_string())?;
    if let Some(e) = token
        .get("error_description")
        .or_else(|| token.get("error"))
        .and_then(|v| v.as_str())
    {
        return Err(e.to_string());
    }
    token
        .get("access_token")
        .and_then(|v| v.as_str())
        .map(String::from)
        .ok_or_else(|| "GitHub did not return an access token".into())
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
pub struct CommitFile {
    /// 'A', 'M', 'D', 'R', 'C' …
    pub status: char,
    pub path: String,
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
pub(crate) async fn repo_open(path: String) -> Result<String, String> {
    block(move || repo_open_sync(path)).await
}

fn repo_open_sync(path: String) -> Result<String, String> {
    let out = run_git(Some(&path), &[arg("rev-parse"), arg("--show-toplevel")])?;
    Ok(out.trim().to_string())
}

/// Remove a repo's local folder from disk. Refuses to touch anything
/// that is not a git worktree or SVN working-copy root.
#[tauri::command]
pub(crate) async fn repo_delete_local(path: String) -> Result<String, String> {
    block(move || {
        let p = PathBuf::from(&path);
        let p = p
            .canonicalize()
            .map_err(|e| format!("no such folder: {e}"))?;
        if !p.is_dir() {
            return Err("not a folder".to_string());
        }
        let is_git = run_git(
            Some(&p.to_string_lossy()),
            &[arg("rev-parse"), arg("--show-toplevel")],
        )
        .map(|t| t.trim() == p.to_str().unwrap_or(""))
        .unwrap_or(false);
        let is_svn = Command::new("svn")
            .current_dir(&p)
            .arg("info")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !is_git && !is_svn {
            return Err("not a git or SVN repository root".to_string());
        }
        std::fs::remove_dir_all(&p).map_err(|e| format!("delete failed: {e}"))?;
        Ok(p.to_string_lossy().to_string())
    })
    .await
}

/// Origin's URL, or "" when the repo has no origin remote.
#[tauri::command]
pub(crate) async fn repo_remote_url(repo: String) -> Result<String, String> {
    block(move || {
        Ok(run_git(Some(&repo), &[arg("remote"), arg("get-url"), arg("origin")])?
            .trim()
            .to_string())
    })
    .await
}

#[tauri::command]
pub(crate) async fn repo_status(repo: String) -> Result<RepoStatus, String> {
    block(move || repo_status_sync(repo)).await
}

fn repo_status_sync(repo: String) -> Result<RepoStatus, String> {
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

#[derive(Serialize)]
pub struct BranchList {
    pub local: Vec<String>,
    /// Remote branches as `remote/name` (e.g. `origin/main`); the
    /// symbolic `origin/HEAD` pointer is filtered out.
    pub remote: Vec<String>,
}

#[tauri::command]
pub(crate) async fn repo_branches(repo: String) -> Result<BranchList, String> {
    block(move || repo_branches_sync(repo)).await
}

fn repo_branches_sync(repo: String) -> Result<BranchList, String> {
    let parse = |out: String| -> Vec<String> {
        out.lines()
            .map(|l| l.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect()
    };
    let local = parse(run_git(
        Some(&repo),
        &[arg("branch"), arg("--format=%(refname:short)")],
    )?);
    let remote = parse(run_git(
        Some(&repo),
        &[arg("branch"), arg("-r"), arg("--format=%(refname:short)")],
    )?)
    .into_iter()
    .filter(|s| s.as_str() != "HEAD" && !s.ends_with("/HEAD"))
    .collect();
    Ok(BranchList { local, remote })
}

#[tauri::command]
pub(crate) async fn repo_checkout(
    repo: String,
    branch: String,
) -> Result<String, String> {
    block(move || repo_checkout_sync(repo, branch)).await
}

fn repo_checkout_sync(repo: String, branch: String) -> Result<String, String> {
    run_git(Some(&repo), &[arg("checkout"), arg(&branch)])
}

#[tauri::command]
pub(crate) async fn repo_branch_create(
    repo: String,
    name: String,
) -> Result<String, String> {
    block(move || repo_branch_create_sync(repo, name)).await
}

fn repo_branch_create_sync(repo: String, name: String) -> Result<String, String> {
    run_git(Some(&repo), &[arg("checkout"), arg("-b"), arg(&name)])
}

pub(crate) fn parse_unified_diff(out: &str) -> Vec<DiffLine> {
    let mut lines: Vec<DiffLine> = Vec::new();
    let mut old_no: Option<u32> = None;
    let mut new_no: Option<u32> = None;
    // Header lines ("diff ", "--- ", "+++ ", …) only occur before the first
    // hunk. Once a hunk starts, a content line whose text begins with "-- "
    // renders as "--- …" (and "++ " as "+++ …") — treating those as headers
    // drops a real line WITHOUT advancing the counters, corrupting every
    // subsequent line number (duplicate/rewinding numbers in the row model).
    let mut in_hunk = false;

    for line in out.lines() {
        if line.starts_with("@@") {
            in_hunk = true;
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
        } else if !in_hunk
            && (line.starts_with("diff ")
                || line.starts_with("index ")
                || line.starts_with("Index: ") // svn header line
                || line.starts_with("===") // svn header line
                || line.starts_with("--- ")
                || line.starts_with("+++ ")
                || line.starts_with("new file")
                || line.starts_with("deleted file")
                || line.starts_with("similarity")
                || line.starts_with("rename ")
                || line.starts_with("Binary files"))
        {
            // File header lines only occur before the first hunk, and must be
            // checked BEFORE the +/- body checks: "--- a/file" starts with '-'
            // and "+++ b/file" with '+', so letting those branches win turns
            // the headers into phantom del/add lines with null numbers, which
            // desyncs the aligned row model (duplicated first row, shifted
            // line numbers).
        } else if in_hunk && line.starts_with('+') {
            new_no = new_no.map(|n| n + 1);
            lines.push(DiffLine {
                kind: "add".into(),
                old_line: None,
                new_line: new_no,
                text: line[1..].to_string(),
            });
        } else if in_hunk && line.starts_with('-') {
            old_no = old_no.map(|n| n + 1);
            lines.push(DiffLine {
                kind: "del".into(),
                old_line: old_no,
                new_line: None,
                text: line[1..].to_string(),
            });
        } else if in_hunk && line.starts_with('\\') {
            lines.push(DiffLine {
                kind: "note".into(),
                old_line: None,
                new_line: None,
                text: line.to_string(),
            });
        } else if !in_hunk {
            // Anything else before the first hunk is not part of the body.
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
pub(crate) async fn repo_diff_file(
    repo: String,
    path: String,
    staged: bool,
    new_file: bool,
) -> Result<Vec<DiffLine>, String> {
    block(move || repo_diff_file_sync(repo, path, staged, new_file)).await
}

fn repo_diff_file_sync(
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

/// Files changed in a commit. `--root` makes the initial commit list its
/// files instead of nothing.
#[tauri::command]
pub(crate) async fn repo_commit_files(
    repo: String,
    hash: String,
) -> Result<Vec<CommitFile>, String> {
    block(move || repo_commit_files_sync(repo, hash)).await
}

fn repo_commit_files_sync(repo: String, hash: String) -> Result<Vec<CommitFile>, String> {
    let out = run_git(
        Some(&repo),
        &[
            arg("diff-tree"),
            arg("--no-commit-id"),
            arg("--name-status"),
            arg("-r"),
            arg("--root"),
            arg(&hash),
        ],
    )?;
    let mut files = Vec::new();
    for line in out.lines() {
        let mut parts = line.splitn(3, '\t');
        let st = parts.next().unwrap_or("");
        let p1 = parts.next().unwrap_or("");
        let p2 = parts.next().unwrap_or("");
        let status = st.chars().next().unwrap_or('M');
        // Renames arrive as "R100\told\tnew" — show the new path.
        let rel = if status == 'R' && !p2.is_empty() { p2 } else { p1 };
        if rel.is_empty() {
            continue;
        }
        files.push(CommitFile {
            status,
            path: rel.to_string(),
        });
    }
    Ok(files)
}

/// The diff a commit made to one file (vs its parent; vs the empty tree
/// for the root commit), parsed to DiffLine.
#[tauri::command]
pub(crate) async fn repo_commit_file_diff(
    repo: String,
    hash: String,
    path: String,
) -> Result<Vec<DiffLine>, String> {
    block(move || repo_commit_file_diff_sync(repo, hash, path)).await
}

fn repo_commit_file_diff_sync(
    repo: String,
    hash: String,
    path: String,
) -> Result<Vec<DiffLine>, String> {
    let out = run_git(
        Some(&repo),
        &[
            arg("show"),
            arg("--no-color"),
            arg("--format="),
            arg(&hash),
            arg("--"),
            arg(&path),
        ],
    )?;
    Ok(parse_unified_diff(&out))
}

/// File content at an arbitrary ref: "<hash>" or "<hash>^" (parent).
/// Errors when the file doesn't exist at that ref.
#[tauri::command]
pub(crate) async fn repo_ref_file(
    repo: String,
    refspec: String,
    path: String,
) -> Result<String, String> {
    block(move || repo_ref_file_sync(repo, refspec, path)).await
}

fn repo_ref_file_sync(
    repo: String,
    refspec: String,
    path: String,
) -> Result<String, String> {
    let spec = format!("{}:{}", refspec, path);
    run_git(Some(&repo), &[arg("show"), arg(&spec)])
}

/// True once a visible explorer browser window exists (class
/// CabinetWClass / ExplorerW). The explorer *process* can be up well
/// before its first window is, and a /select sent in that gap lands in
/// a stray default window.
#[cfg(windows)]
fn explorer_window_visible() -> bool {
    use std::sync::atomic::{AtomicBool, Ordering};
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetClassNameW, IsWindowVisible,
    };

    // Function pointers can't capture, so the hit flag is thread-local,
    // written by the callback and read back after the enumeration.
    thread_local! {
        static FOUND: AtomicBool = const { AtomicBool::new(false) };
    }
    extern "system" fn probe(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let _ = lparam;
        unsafe {
            if IsWindowVisible(hwnd).as_bool() {
                let mut buf = [0u16; 256];
                let n = GetClassNameW(hwnd, &mut buf);
                if n > 0 {
                    let cls = String::from_utf16_lossy(&buf[..n as usize]);
                    if cls == "CabinetWClass" || cls == "ExplorerW" {
                        FOUND.with(|f| f.store(true, Ordering::SeqCst));
                        return BOOL(0);
                    }
                }
            }
        }
        BOOL(1)
    }
    FOUND.with(|f| f.store(false, Ordering::SeqCst));
    unsafe {
        let _ = EnumWindows(Some(probe), LPARAM(0));
    }
    FOUND.with(|f| f.load(Ordering::SeqCst))
}

/// Reveal a path in the file manager — files are selected in their folder.
#[tauri::command]
pub(crate) fn reveal_in_explorer(path: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        // Explorer's /select rejects mixed / and \ separators (it just
        // opens the desktop) — normalize to backslashes first.
        let path = path.replace('/', "\\");
        // Explorer fails silently (opens Documents/Desktop) for missing
        // paths — surface the attempted path instead.
        if !std::path::Path::new(&path).exists() {
            return Err(format!("path does not exist: {path}"));
        }
        // With no explorer window open, a direct /select launch also
        // spawns a stray default (Documents/Home) window in front of
        // the right one. So: start a plain explorer first (no-op when
        // one is already open), then — on a background thread, once a
        // real explorer WINDOW is visible (the process existing is not
        // enough; it still takes a couple of seconds) — send
        // /select,"path" as ONE argument (CreateProcess escaping keeps
        // the quotes around the path, the form explorer requires for
        // spaces).
        std::process::Command::new("explorer.exe")
            .spawn()
            .map_err(|e| format!("failed to open explorer: {e}"))?;
        std::thread::spawn(move || {
            for _ in 0..60 {
                if explorer_window_visible() {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            // A beat for the fresh window to settle before it handles
            // the select.
            std::thread::sleep(std::time::Duration::from_millis(300));
            let _ = std::process::Command::new("explorer.exe")
                .arg(format!("/select,\"{}\"", path))
                .spawn();
        });
        Ok(())
    }
    #[cfg(not(windows))]
    {
        opener::open(&path).map_err(|e| format!("failed to open path: {e}"))
    }
}

/// Open a file with its default application.
#[tauri::command]
pub(crate) fn open_with_default(path: String) -> Result<(), String> {
    opener::open(&path).map_err(|e| format!("failed to open file: {e}"))
}

/// Binary file content as base64, for image previews. `refspec` is one of:
///   "disk"          — the working-copy file on disk
///   "git:<ref>"     — git show <ref>:<path>  (ref may be "" for the index)
///   "svn:base"      — svn cat (pristine copy)
/// Returns None when the file doesn't exist at that ref.
#[tauri::command]
pub(crate) async fn repo_image_bytes(
    repo: String,
    refspec: String,
    path: String,
) -> Result<Option<String>, String> {
    block(move || repo_image_bytes_sync(repo, refspec, path)).await
}

fn repo_image_bytes_sync(
    repo: String,
    refspec: String,
    path: String,
) -> Result<Option<String>, String> {
    let bytes: Option<Vec<u8>> = if refspec == "disk" {
        let p = resolve_in_repo(&repo, &path)?;
        std::fs::read(&p).ok()
    } else if let Some(r) = refspec.strip_prefix("git:") {
        // r == "" means the index: "git:" -> spec ":path"
        let spec = format!("{}:{}", r, path);
        run_git_bytes(Some(&repo), &[arg("show"), arg(&spec)].as_slice()).ok()
    } else if refspec == "svn:base" {
        crate::svn::run_svn(&repo, &[arg("cat"), arg("--"), arg(&path)])
            .ok()
            .map(|s| s.into_bytes())
    } else if let Some(r) = refspec.strip_prefix("svn:rev:") {
        let mut args = vec![arg("cat"), arg("-r"), arg(r)];
        args.push(arg("--"));
        args.push(arg(&path));
        crate::svn::run_svn(&repo, &args).ok().map(|s| s.into_bytes())
    } else {
        return Err(format!("unknown refspec: {refspec}"));
    };
    Ok(bytes.map(|v| {
        use base64::Engine;
        base64::engine::general_purpose::STANDARD.encode(v)
    }))
}

#[tauri::command]
pub(crate) async fn repo_stage(repo: String, path: String) -> Result<(), String> {
    block(move || repo_stage_sync(repo, path)).await
}

fn repo_stage_sync(repo: String, path: String) -> Result<(), String> {
    let _ = resolve_in_repo(&repo, &path)?;
    run_git(Some(&repo), &[arg("add"), arg("-A"), arg("--"), arg(&path)])?;
    Ok(())
}

/// Stage an exact file content into the index (partial line-level commit):
/// hash the content, then point the index entry at the new object.
#[tauri::command]
pub(crate) async fn repo_stage_content(
    repo: String,
    path: String,
    content: String,
) -> Result<(), String> {
    block(move || repo_stage_content_sync(repo, path, content)).await
}

fn repo_stage_content_sync(
    repo: String,
    path: String,
    content: String,
) -> Result<(), String> {
    let _ = resolve_in_repo(&repo, &path)?;
    let sha = run_git_stdin(
        Some(&repo),
        &[arg("hash-object"), arg("-w"), arg("--stdin")],
        &content,
    )?
    .trim()
    .to_string();
    if !sha.chars().all(|c| c.is_ascii_hexdigit()) || sha.len() != 40 {
        return Err("git hash-object returned no object id".into());
    }
    run_git(
        Some(&repo),
        &[
            arg("update-index"),
            arg("--add"),
            arg("--cacheinfo"),
            arg(&format!("100644,{sha}")),
            arg("--"),
            arg(&path),
        ],
    )?;
    Ok(())
}

/// Diff two arbitrary texts with git's own engine. The in-app re-diff (after
/// the user edits the right pane) uses this instead of its own LCS, which
/// breaks ties differently than git and renders the same change with a
/// different alignment than the load-time diff.
#[tauri::command]
pub(crate) async fn diff_texts(
    old_text: String,
    new_text: String,
) -> Result<Vec<DiffLine>, String> {
    block(move || diff_texts_sync(old_text, new_text)).await
}

fn diff_texts_sync(old_text: String, new_text: String) -> Result<Vec<DiffLine>, String> {
    if old_text == new_text {
        return Ok(Vec::new());
    }
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let id = format!(
        "akira-diff-{}-{}",
        std::process::id(),
        COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    );
    let dir = std::env::temp_dir();
    let a = dir.join(format!("{id}-old.txt"));
    let b = dir.join(format!("{id}-new.txt"));
    std::fs::write(&a, old_text.as_bytes()).map_err(|e| e.to_string())?;
    std::fs::write(&b, new_text.as_bytes()).map_err(|e| e.to_string())?;
    // `--no-index` exits 1 when the files differ — that is the success case.
    let out = Command::new("git")
        .args(["diff", "--no-index", "--no-color", "--unified=3"])
        .arg(&a)
        .arg(&b)
        .output()
        .map_err(|e| format!("failed to run git: {e}"))?;
    let _ = std::fs::remove_file(&a);
    let _ = std::fs::remove_file(&b);
    match out.status.code() {
        Some(0) | Some(1) => {}
        _ => {
            let stderr = String::from_utf8_lossy(&out.stderr);
            return Err(stderr
                .trim()
                .lines()
                .next()
                .unwrap_or("git diff failed")
                .to_string());
        }
    }
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    Ok(parse_unified_diff(&stdout))
}

#[tauri::command]
pub(crate) async fn repo_unstage(repo: String, path: String) -> Result<(), String> {
    block(move || repo_unstage_sync(repo, path)).await
}

fn repo_unstage_sync(repo: String, path: String) -> Result<(), String> {
    let _ = resolve_in_repo(&repo, &path)?;
    run_git(
        Some(&repo),
        &[arg("restore"), arg("--staged"), arg("--"), arg(&path)],
    )?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn repo_discard(repo: String, path: String) -> Result<(), String> {
    block(move || repo_discard_sync(repo, path)).await
}

fn repo_discard_sync(repo: String, path: String) -> Result<(), String> {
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
pub(crate) async fn repo_commit(
    repo: String,
    message: String,
) -> Result<String, String> {
    block(move || repo_commit_sync(repo, message)).await
}

fn repo_commit_sync(repo: String, message: String) -> Result<String, String> {
    if message.trim().is_empty() {
        return Err("commit message is required".into());
    }
    run_git(Some(&repo), &[arg("commit"), arg("-m"), arg(&message)])
}

#[tauri::command]
pub(crate) async fn repo_push(repo: String) -> Result<String, String> {
    block(move || repo_push_sync(repo)).await
}

fn repo_push_sync(repo: String) -> Result<String, String> {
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
pub(crate) async fn repo_pull(app: AppHandle, repo: String) -> Result<String, String> {
    block(move || {
        let pull = |args: &[&str]| -> Result<String, String> {
            let args: Vec<String> = args.iter().map(|s| s.to_string()).collect();
            run_git_progress(&app, Some(&repo), &args, "pull")
        };
        match pull(&["pull", "--ff-only", "--progress"]) {
            Ok(out) => Ok(out.trim().to_string()),
            Err(_) => {
                // Diverged histories — do a real merge. On conflict the
                // command errors but the working tree stays in a merge
                // state; `repo_merge_status` then reports the conflicts.
                let out = pull(&["pull", "--progress"])?;
                Ok(out.trim().to_string())
            }
        }
    })
    .await
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MergeStatus {
    pub in_merge: bool,
    /// Unmerged paths, e.g. "src/foo.rs".
    pub conflicts: Vec<String>,
}

#[tauri::command]
pub(crate) async fn repo_merge_status(repo: String) -> Result<MergeStatus, String> {
    block(move || repo_merge_status_sync(repo)).await
}

fn repo_merge_status_sync(repo: String) -> Result<MergeStatus, String> {
    let in_merge = run_git(
        Some(&repo),
        &[arg("rev-parse"), arg("-q"), arg("--verify"), arg("MERGE_HEAD")],
    )
    .is_ok();
    let mut conflicts = Vec::new();
    if in_merge {
        if let Ok(out) = run_git(
            Some(&repo),
            &[arg("diff"), arg("--name-only"), arg("--diff-filter=U")],
        ) {
            for line in out.lines() {
                if !line.is_empty() {
                    conflicts.push(line.trim_matches('"').to_string());
                }
            }
        }
    }
    Ok(MergeStatus { in_merge, conflicts })
}

/// Stage a conflicted file as resolved — but only once it is clean.
/// Returns the number of conflict-marker lines still in the file
/// (the file is NOT staged when that is > 0).
#[tauri::command]
pub(crate) async fn repo_resolve_conflict(
    repo: String,
    path: String,
) -> Result<u32, String> {
    block(move || repo_resolve_conflict_sync(repo, path)).await
}

fn repo_resolve_conflict_sync(repo: String, path: String) -> Result<u32, String> {
    let full = std::path::Path::new(&repo).join(&path);
    let content = std::fs::read_to_string(&full)
        .map_err(|e| format!("cannot read {}: {e}", full.display()))?;
    let markers = content
        .lines()
        .filter(|l| {
            let t = l.trim_start();
            t.starts_with("<<<<<<<")
                || t.starts_with("=======")
                || t.starts_with(">>>>>>>")
        })
        .count() as u32;
    if markers > 0 {
        return Ok(markers);
    }
    run_git(Some(&repo), &[arg("add"), arg("--"), arg(&path)])?;
    Ok(0)
}

/// Finalize the in-progress merge with its default message.
#[tauri::command]
pub(crate) async fn repo_finish_merge(repo: String) -> Result<String, String> {
    block(move || {
        run_git(Some(&repo), &[arg("commit"), arg("--no-edit")])
            .map(|o| o.trim().to_string())
    })
    .await
}

#[tauri::command]
pub(crate) async fn repo_abort_merge(repo: String) -> Result<String, String> {
    block(move || {
        run_git(Some(&repo), &[arg("merge"), arg("--abort")])
            .map(|o| o.trim().to_string())
    })
    .await
}

#[tauri::command]
pub(crate) async fn repo_fetch(repo: String) -> Result<String, String> {
    block(move || repo_fetch_sync(repo)).await
}

fn repo_fetch_sync(repo: String) -> Result<String, String> {
    let out = run_git(Some(&repo), &[arg("fetch")])?;
    Ok(out.trim().to_string())
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UpstreamDiff {
    /// Files added or modified on the remote (green +).
    pub added: u32,
    /// Files deleted on the remote (red -).
    pub removed: u32,
    /// Total files changed on the remote.
    pub files: u32,
}

/// What a `git pull` would bring in: file stats between HEAD and the
/// current branch's upstream.
#[tauri::command]
pub(crate) async fn repo_upstream_diff(
    repo: String,
) -> Result<UpstreamDiff, String> {
    block(move || repo_upstream_diff_sync(repo)).await
}

fn repo_upstream_diff_sync(repo: String) -> Result<UpstreamDiff, String> {
    let upstream = run_git(
        Some(&repo),
        &[arg("rev-parse"), arg("--abbrev-ref"), arg("@{upstream}")],
    )
    .map_err(|e| format!("no upstream branch ({e})"))?;
    let upstream = upstream.trim().to_string();
    let out = run_git(
        Some(&repo),
        &[arg("diff"), arg("--name-status"), arg("HEAD"), arg(&upstream)],
    )?;
    let (mut added, mut removed, mut files) = (0u32, 0u32, 0u32);
    for line in out.lines() {
        files += 1;
        if line.chars().next() == Some('D') {
            removed += 1;
        } else {
            added += 1;
        }
    }
    Ok(UpstreamDiff { added, removed, files })
}

#[tauri::command]
pub(crate) async fn repo_log(repo: String, limit: u32) -> Result<Vec<Commit>, String> {
    block(move || repo_log_sync(repo, limit)).await
}

fn repo_log_sync(repo: String, limit: u32) -> Result<Vec<Commit>, String> {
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

// ---------- commit actions (history right-click menu) ----------

/// Rewrite HEAD's message. Frontend restricts this to the latest commit.
#[tauri::command]
pub(crate) async fn repo_amend(repo: String, message: String) -> Result<String, String> {
    block(move || {
        run_git(Some(&repo), &[arg("commit"), arg("--amend"), arg("-m"), arg(&message)])
            .map(|o| o.trim().to_string())
    })
    .await
}

/// `git reset --soft HEAD^` — undo the latest commit, keep changes staged.
#[tauri::command]
pub(crate) async fn repo_undo_commit(repo: String) -> Result<String, String> {
    block(move || {
        run_git(Some(&repo), &[arg("reset"), arg("--soft"), arg("HEAD^")])
            .map(|o| o.trim().to_string())
    })
    .await
}

/// `git reset --soft|mixed|hard <sha>` — move the branch to that commit.
#[tauri::command]
pub(crate) async fn repo_reset_to(
    repo: String,
    sha: String,
    mode: String,
) -> Result<String, String> {
    block(move || {
        let m = match mode.as_str() {
            "soft" => "soft",
            "mixed" => "mixed",
            "hard" => "hard",
            _ => return Err("unknown reset mode".into()),
        };
        run_git(Some(&repo), &[arg("reset"), arg(&format!("--{m}")), arg(&sha)])
            .map(|o| o.trim().to_string())
    })
    .await
}

/// Detached checkout of a commit.
#[tauri::command]
pub(crate) async fn repo_checkout_commit(repo: String, sha: String) -> Result<String, String> {
    block(move || {
        run_git(Some(&repo), &[arg("checkout"), arg("--detach"), arg(&sha)])
            .map(|o| o.trim().to_string())
    })
    .await
}

/// New commit that undoes this one.
#[tauri::command]
pub(crate) async fn repo_revert_commit(repo: String, sha: String) -> Result<String, String> {
    block(move || {
        run_git(Some(&repo), &[arg("revert"), arg("--no-edit"), arg(&sha)])
            .map(|o| o.trim().to_string())
    })
    .await
}

#[tauri::command]
pub(crate) async fn repo_branch_from(
    repo: String,
    name: String,
    sha: String,
) -> Result<String, String> {
    block(move || {
        run_git(Some(&repo), &[arg("branch"), arg(&name), arg(&sha)])
            .map(|o| o.trim().to_string())
    })
    .await
}

#[tauri::command]
pub(crate) async fn repo_tag_commit(
    repo: String,
    name: String,
    sha: String,
) -> Result<String, String> {
    block(move || {
        run_git(Some(&repo), &[arg("tag"), arg(&name), arg(&sha)])
            .map(|o| o.trim().to_string())
    })
    .await
}

/// Tags pointing at a commit (empty = none).
#[tauri::command]
pub(crate) async fn repo_commit_tags(repo: String, sha: String) -> Result<Vec<String>, String> {
    block(move || repo_commit_tags_sync(repo, sha)).await
}

/// The commit a tag points at ("" when the tag doesn't exist).
#[tauri::command]
pub(crate) async fn repo_tag_target(repo: String, name: String) -> Result<String, String> {
    block(move || {
        Ok(run_git(
            Some(&repo),
            &[arg("rev-list"), arg("-n"), arg("1"), arg(&format!("refs/tags/{name}"))],
        )?
        .trim()
        .to_string())
    })
    .await
}

/// Push a single tag to origin.
#[tauri::command]
pub(crate) async fn repo_push_tag(repo: String, name: String) -> Result<String, String> {
    block(move || {
        run_git(Some(&repo), &[arg("push"), arg("origin"), arg(&name)])
            .map(|o| o.trim().to_string())
    })
    .await
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TagInfo {
    pub name: String,
    /// Full commit hash the tag points at.
    pub commit: String,
}

/// All local tags with the commit each points at (newest tags first).
#[tauri::command]
pub(crate) async fn repo_tags(repo: String) -> Result<Vec<TagInfo>, String> {
    block(move || repo_tags_sync(repo)).await
}

fn repo_tags_sync(repo: String) -> Result<Vec<TagInfo>, String> {
    let out = run_git(
        Some(&repo),
        &[
            arg("for-each-ref"),
            arg("refs/tags"),
            arg("--sort=-creatordate"),
            arg("--format=%(refname:short)%09%(objectname)"),
        ],
    )?;
    let mut tags = Vec::new();
    for line in out.lines() {
        let (name, commit) = match line.split_once('\t') {
            Some((n, c)) => (n.trim(), c.trim()),
            None => continue,
        };
        if name.is_empty() || commit.is_empty() {
            continue;
        }
        tags.push(TagInfo {
            name: name.to_string(),
            commit: commit.to_string(),
        });
    }
    Ok(tags)
}

fn repo_commit_tags_sync(repo: String, sha: String) -> Result<Vec<String>, String> {
    let out = run_git(Some(&repo), &[arg("tag"), arg("--points-at"), arg(&sha)])?;
    Ok(out
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect())
}

/// Apply this commit on top of the current branch.
#[tauri::command]
pub(crate) async fn repo_cherry_pick(repo: String, sha: String) -> Result<String, String> {
    block(move || {
        match run_git(Some(&repo), &[arg("cherry-pick"), arg(&sha)]) {
            Ok(out) => Ok(out.trim().to_string()),
            Err(e) => {
                // A conflict leaves a cherry-pick in flight — abort it so
                // the repo isn't left half-rewritten.
                let _ = run_git(Some(&repo), &[arg("cherry-pick"), arg("--abort")]);
                Err(format!("cherry-pick failed ({e}) — aborted"))
            }
        }
    })
    .await
}

/// Move an unpushed commit one step toward "up" (HEAD) or "down" (root).
/// Rewrites SHAs via a reset + cherry-pick dance; any conflict aborts and
/// leaves the branch untouched.
#[tauri::command]
pub(crate) async fn repo_reorder(
    repo: String,
    sha: String,
    dir: String,
) -> Result<String, String> {
    block(move || repo_reorder_sync(repo, sha, dir)).await
}

fn repo_reorder_sync(repo: String, sha: String, dir: String) -> Result<String, String> {
    let dir = match dir.as_str() {
        "up" => "up",
        "down" => "down",
        _ => return Err("unknown direction".into()),
    };

    // The branch tip, so we can restore it if anything goes wrong.
    let head = run_git(Some(&repo), &[arg("rev-parse"), arg("HEAD")])?.trim().to_string();

    // Commits to replay, oldest first.
    let replay: Vec<String> = if dir == "up" {
        // X moves one step toward HEAD: replay X's neighbor (and what's
        // above it), then X, in that order.
        //   ... P - X - Y - Z(HEAD)  ->  ... P - Y - X - Z
        let rest = run_git(
            Some(&repo),
            &[arg("rev-list"), arg("--reverse"), arg("--first-parent"), arg(&sha), arg("..HEAD")],
        )?
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>();
        // rest = [Y, Z...] — we want [Y, Z..., X]
        let mut v = rest;
        v.push(sha);
        v
    } else {
        // X moves one step toward the root, under its parent:
        //   ... P2 - P - X - Y(HEAD)  ->  ... P2 - X' - P' - Y
        // Replay X first, then its parent, then everything above X.
        let parent = run_git(Some(&repo), &[arg("rev-parse"), arg(&format!("{sha}^"))])?
            .trim()
            .to_string();
        let above = run_git(
            Some(&repo),
            &[arg("rev-list"), arg("--reverse"), arg("--first-parent"), arg(&sha), arg("..HEAD")],
        )?
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>();
        let mut v = vec![sha, parent];
        v.extend(above);
        v
    };

    // Reset to the common base (first replayed commit's parent) and
    // cherry-pick everything back in the new order.
    let base = run_git(
        Some(&repo),
        &[arg("rev-parse"), arg(&format!("{}^", replay[0]))],
    )?
    .trim()
    .to_string();

    let result = (|| -> Result<String, String> {
        run_git(Some(&repo), &[arg("reset"), arg("--hard"), arg(&base)])?;
        for c in &replay {
            run_git(Some(&repo), &[arg("cherry-pick"), arg(c)])?;
        }
        Ok(format!("reordered around {head}"))
    })();

    match result {
        Ok(msg) => Ok(msg),
        Err(e) => {
            // Roll back to exactly where we started.
            let _ = run_git(Some(&repo), &[arg("cherry-pick"), arg("--abort")]);
            let _ = run_git(Some(&repo), &[arg("reset"), arg("--hard"), arg(&head)]);
            Err(format!("reorder failed ({e}) — branch restored"))
        }
    }
}

#[tauri::command]
pub(crate) async fn repo_clone(
    app: AppHandle,
    url: String,
    dest: String,
) -> Result<String, String> {
    block(move || {
        run_git_progress(
            &app,
            None,
            &[arg("clone"), arg("--progress"), arg(&url), arg(&dest)],
            "clone",
        )?;
        Ok(dest)
    })
    .await
}

/// Fetch a file's content from one of: "head" (HEAD), "index" (staged),
/// "worktree" (on disk). Errors mean the file doesn't exist in that source.
#[tauri::command]
pub(crate) async fn repo_file_content(
    repo: String,
    path: String,
    source: String,
) -> Result<String, String> {
    block(move || repo_file_content_sync(repo, path, source)).await
}

fn repo_file_content_sync(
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
pub(crate) async fn repo_read_file(
    repo: String,
    path: String,
) -> Result<String, String> {
    block(move || repo_read_file_sync(repo, path)).await
}

fn repo_read_file_sync(repo: String, path: String) -> Result<String, String> {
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
pub(crate) async fn git_save_credentials(
    user: String,
    token: String,
) -> Result<(), String> {
    block(move || git_save_credentials_sync(user, token)).await
}

fn git_save_credentials_sync(user: String, token: String) -> Result<(), String> {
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
pub(crate) async fn git_remove_credentials(user: String) -> Result<(), String> {
    block(move || git_remove_credentials_sync(user)).await
}

fn git_remove_credentials_sync(user: String) -> Result<(), String> {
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
pub(crate) async fn repo_save_file(
    repo: String,
    path: String,
    contents: String,
) -> Result<(), String> {
    block(move || repo_save_file_sync(repo, path, contents)).await
}

fn repo_save_file_sync(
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
