use serde::Serialize;

use crate::git::{
    parse_unified_diff, resolve_in_repo, ChangedFile, Commit, CommitFile, DiffLine, RepoStatus,
};

/**
 * SVN working-copy support: status, diff, edit, update, revert, log and
 * commit. Shells out to the `svn` CLI the same way the git backend does,
 * and reuses the git backend's unified-diff parser and path resolution.
 */

fn arg(s: &str) -> String {
    s.to_string()
}

pub(crate) fn run_svn(cwd: &str, args: &[String]) -> Result<String, String> {
    let mut cmd = crate::spawn::new_command("svn");
    cmd.args(args);
    cmd.current_dir(cwd);
    let out = cmd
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
    // Every column-1..6 byte of a real status line is one of these.
    const VALID: [u8; 20] = [
        b' ', b'!', b'~', b'?', b'A', b'C', b'D', b'G', b'I', b'L', b'M', b'R',
        b'S', b'X', b'-', b'#', b'K', b'W', b'/', b'*',
    ];
    let mut files = Vec::new();
    for line in out.lines() {
        if line.len() < 9 {
            continue;
        }
        let b = line.as_bytes();
        // Only accept real status lines: six single-char status columns,
        // two spaces, then the path. svn prints progress notes to stdout
        // too (e.g. "Running status on external item at …") — those must
        // not become file rows.
        if !(0..6).all(|i| VALID.contains(&b[i])) || b[6] != b' ' || b[7] != b' ' {
            continue;
        }
        let item = b[0];
        let prop = b[1];
        // No item and no property change — nothing to show.
        if item == b' ' && prop == b' ' {
            continue;
        }
        // Externals / ignored items are not local changes of this wc.
        if item == b'X' || item == b'I' {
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
    // Show the working-copy revision as the "branch" (r1234).
    let branch = run_svn(
        &repo,
        &[arg("info"), arg("--show-item"), arg("revision")],
    )
    .map(|s| format!("r{}", s.trim()))
    .unwrap_or_else(|_| "SVN".into());

    Ok(RepoStatus {
        branch,
        ahead: 0,
        behind: 0,
        files,
    })
}

/// Commit the given paths with one message. Unversioned (`?`) paths are
/// `svn add`ed first (the UI ticks them in as "new files"); conflicted
/// (`C`) paths are refused. Returns the committed revision ("1234") when
/// svn reports one.
#[tauri::command]
pub(crate) async fn svn_commit(
    repo: String,
    paths: Vec<String>,
    message: String,
) -> Result<String, String> {
    crate::git::block(move || svn_commit_sync(repo, paths, message)).await
}

fn svn_commit_sync(repo: String, paths: Vec<String>, message: String) -> Result<String, String> {
    if paths.is_empty() {
        return Err("no files selected".into());
    }
    if message.trim().is_empty() {
        return Err("commit message is empty".into());
    }
    // Pre-flight: add the new files, refuse conflicts.
    for p in &paths {
        let st = run_svn(&repo, &[arg("status"), arg("--"), arg(p)])?;
        let item = st
            .lines()
            .next()
            .and_then(|l| l.as_bytes().first())
            .copied();
        if item == Some(b'?') {
            run_svn(&repo, &[arg("add"), arg("--"), arg(p)])?;
        } else if item == Some(b'C') {
            return Err(format!("{p} has a conflict — resolve it before committing"));
        }
    }
    let mut args: Vec<String> = vec![arg("commit"), arg("--non-interactive")];
    for p in &paths {
        args.push(arg(p));
    }
    args.push(arg("--message"));
    args.push(message);
    let out = run_svn(&repo, &args)?;
    // svn prints "Committed revision 1234" on success.
    for line in out.lines().rev() {
        if let Some(r) = line.trim().strip_prefix("Committed revision ") {
            return Ok(r.trim().to_string());
        }
    }
    Ok(String::new())
}

/// Update the working copy from the repository.
///
/// `targets` is a list of top-level folder names ("" = whole working copy).
/// Per-folder results come back so one bad folder doesn't sink the rest.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SvnUpdateResult {
    pub target: String,
    pub ok: bool,
    pub error: String,
}

/// Immediate subfolders of the working-copy root — one layer only,
/// dot-folders like `.svn` skipped. Feeds the update checklist.
#[tauri::command]
pub(crate) async fn svn_wc_folders(repo: String) -> Result<Vec<String>, String> {
    crate::git::block(move || svn_wc_folders_sync(repo)).await
}

fn svn_wc_folders_sync(repo: String) -> Result<Vec<String>, String> {
    let mut folders = Vec::new();
    for entry in std::fs::read_dir(&repo).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        folders.push(name);
    }
    folders.sort();
    Ok(folders)
}

#[tauri::command]
pub(crate) async fn svn_update(
    repo: String,
    targets: Vec<String>,
) -> Result<Vec<SvnUpdateResult>, String> {
    crate::git::block(move || svn_update_sync(repo, targets)).await
}

fn svn_update_sync(
    repo: String,
    targets: Vec<String>,
) -> Result<Vec<SvnUpdateResult>, String> {
    let mut results = Vec::new();
    for t in &targets {
        match run_svn(&repo, &[arg("update"), arg("--"), arg(t)]) {
            Ok(_) => results.push(SvnUpdateResult {
                target: t.clone(),
                ok: true,
                error: String::new(),
            }),
            Err(e) => results.push(SvnUpdateResult {
                target: t.clone(),
                ok: false,
                error: e,
            }),
        }
    }
    Ok(results)
}

/// Check out a specific revision: `svn update -r <rev>` over the whole
/// working copy. Returns the working copy's new revision.
#[tauri::command]
pub(crate) async fn svn_checkout_rev(
    repo: String,
    rev: String,
) -> Result<String, String> {
    crate::git::block(move || svn_checkout_rev_sync(repo, rev)).await
}

fn svn_checkout_rev_sync(repo: String, rev: String) -> Result<String, String> {
    run_svn(&repo, &[arg("update"), arg("-r"), arg(&rev)])?;
    // Read the wc revision back rather than parsing update's (locale-
    // dependent) progress text.
    let out = run_svn(
        &repo,
        &[arg("info"), arg("--show-item"), arg("revision")],
    )?;
    Ok(out.trim().to_string())
}

/// Discard local changes to one file: `svn revert` for versioned
/// items, a plain file delete for unversioned (?) ones.
#[tauri::command]
pub(crate) async fn svn_revert(repo: String, path: String) -> Result<(), String> {
    crate::git::block(move || svn_revert_sync(repo, path)).await
}

fn svn_revert_sync(repo: String, path: String) -> Result<(), String> {
    let unversioned = run_svn(&repo, &[arg("status"), arg("--"), arg(&path)])
        .ok()
        .and_then(|out| out.lines().next().map(|l| l.starts_with('?')))
        .unwrap_or(false);
    if unversioned {
        let full = resolve_in_repo(&repo, &path)?;
        std::fs::remove_file(&full).map_err(|e| format!("failed to delete file: {e}"))
    } else {
        run_svn(&repo, &[arg("revert"), arg("--"), arg(&path)])?;
        Ok(())
    }
}

/// Recent revisions (newest first), shaped like git commits: the
/// revision number is the "hash".
#[tauri::command]
pub(crate) async fn svn_log(repo: String, limit: u32) -> Result<Vec<Commit>, String> {
    crate::git::block(move || svn_log_sync(repo, limit)).await
}

fn svn_log_sync(repo: String, limit: u32) -> Result<Vec<Commit>, String> {
    let out = run_svn(
        &repo,
        &[
            arg("log"),
            arg("-l"),
            arg(&limit.to_string()),
            arg("--xml"),
        ],
    )?;
    let doc = roxmltree::Document::parse(&out)
        .map_err(|e| format!("could not parse svn log: {e}"))?;
    let mut commits = Vec::new();
    for entry in doc
        .descendants()
        .filter(|n| n.tag_name().name() == "logentry")
    {
        let rev = entry.attribute("revision").unwrap_or_default().to_string();
        let mut author = String::new();
        let mut date = String::new();
        let mut msg = String::new();
        for child in entry.children() {
            if !child.is_element() {
                continue;
            }
            let text = child.text().unwrap_or("").to_string();
            match child.tag_name().name() {
                "author" => author = text,
                "date" => date = text,
                "msg" => msg = text,
                _ => {}
            }
        }
        commits.push(Commit {
            hash: rev.clone(),
            short_hash: format!("r{rev}"),
            message: msg.trim().to_string(),
            author,
            date,
        });
    }
    Ok(commits)
}

/// Launch a TortoiseSVN dialog for a repo or file
/// (`TortoiseProc /command:<command> /path:"<path>"`). The external
/// tool does the work — the same mechanism Explorer's context menu uses.
#[tauri::command]
pub(crate) async fn svn_tortoise(command: String, path: String) -> Result<(), String> {
    crate::git::block(move || svn_tortoise_sync(command, path)).await
}

fn svn_tortoise_sync(command: String, path: String) -> Result<(), String> {
    // Allowlist — only the dialogs the app's menus expose.
    const ALLOWED: &[&str] = &[
        "log", "commit", "update", "cleanup", "repostatus", "repobrowser",
        "revisiongraph", "diff", "blame", "revert", "lock", "unlock",
    ];
    let command = command.trim();
    if !ALLOWED.contains(&command) {
        return Err("unsupported TortoiseSVN command".into());
    }
    let dirs = [
        std::env::var("ProgramFiles").unwrap_or_else(|_| "C:\\Program Files".into()),
        std::env::var("ProgramFiles(x86)").unwrap_or_else(|_| "C:\\Program Files (x86)".into()),
    ];
    let exe = dirs
        .iter()
        .map(|d| format!("{d}\\TortoiseSVN\\bin\\TortoiseProc.exe"))
        .find(|p| std::path::Path::new(p).exists())
        .ok_or("TortoiseSVN not found — is it installed?".to_string())?;

    // TortoiseProc needs the /path: token with plain quotes around the
    // value (its parser breaks on Rust's backslash-escaped quotes and on
    // unquoted values with spaces). ShellExecuteW passes the parameter
    // string through verbatim and never pops a console window.
    use windows::core::HSTRING;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let params = format!("/command:{command} /path:\"{path}\"");
    let inst = unsafe {
        ShellExecuteW(
            None,
            &HSTRING::from("open"),
            &HSTRING::from(exe.as_str()),
            &HSTRING::from(params.as_str()),
            &HSTRING::from(""),
            SW_SHOWNORMAL,
        )
    };
    // SE_ERR_* failure codes come back as the pointer values 1..=32.
    if (inst.0 as usize) <= 32 {
        return Err("failed to open TortoiseSVN".into());
    }
    Ok(())
}

/// Files changed in one revision ("Added trunk/x" style summary).
#[tauri::command]
pub(crate) async fn svn_revision_files(
    repo: String,
    rev: String,
) -> Result<Vec<CommitFile>, String> {
    crate::git::block(move || svn_revision_files_sync(repo, rev)).await
}

fn svn_revision_files_sync(repo: String, rev: String) -> Result<Vec<CommitFile>, String> {
    // `svn log -v` returns the changed-path list with the log entry —
    // it only fetches revision *metadata* from the server. The old
    // `svn diff --summarize -c <rev>` had to download the full contents
    // of both revisions to summarise them, which made every revision
    // click slow on big repos.
    let out = run_svn(
        &repo,
        &[arg("log"), arg("-c"), arg(&rev), arg("--xml"), arg("--verbose")],
    )?;
    let doc = roxmltree::Document::parse(&out)
        .map_err(|e| format!("could not parse svn log: {e}"))?;
    // `svn log -v` paths are relative to the *repository* root; the UI
    // (and the WC-relative diff/cat commands) need them relative to the
    // working copy root, so strip the WC's position within the repo.
    let wc_rel = run_svn(
        &repo,
        &[arg("info"), arg("--show-item"), arg("relative-url")],
    )
    .unwrap_or_default()
    .trim()
    .trim_start_matches('^')
    .trim_matches('/')
    .to_string();
    let prefix = if wc_rel.is_empty() {
        String::new()
    } else {
        format!("{wc_rel}/")
    };
    let mut files = Vec::new();
    for node in doc
        .descendants()
        .filter(|n| n.tag_name().name() == "path")
    {
        let status = match node.attribute("action").unwrap_or("modify") {
            "add" => 'A',
            "delete" => 'D',
            "replace" | "copy" => 'R',
            _ => 'M',
        };
        let raw = node.text().unwrap_or("").trim().trim_matches('/').to_string();
        let path = match raw.strip_prefix(&prefix) {
            Some(p) => p.to_string(),
            None => raw,
        };
        if path.is_empty() {
            continue;
        }
        files.push(CommitFile { status, path });
    }
    Ok(files)
}

/// The change a revision made to one file (vs the previous revision).
#[tauri::command]
pub(crate) async fn svn_revision_file_diff(
    repo: String,
    rev: String,
    path: String,
) -> Result<Vec<DiffLine>, String> {
    crate::git::block(move || svn_revision_file_diff_sync(repo, rev, path)).await
}

fn svn_revision_file_diff_sync(
    repo: String,
    rev: String,
    path: String,
) -> Result<Vec<DiffLine>, String> {
    // WC-relative first (the file is still in the checkout). If it was
    // moved or deleted in a later revision, svn can't find the node —
    // fall back to diffing it by repository URL.
    if let Ok(out) = run_svn(
        &repo,
        &[arg("diff"), arg("-c"), arg(&rev), arg("--"), arg(&path)],
    ) {
        return Ok(parse_unified_diff(&out));
    }
    let out = run_svn(
        &repo,
        &[
            arg("diff"),
            arg("-c"),
            arg(&rev),
            arg("--"),
            arg(&repo_url_for_path(&repo, &path)?),
        ],
    )?;
    Ok(parse_unified_diff(&out))
}

/// Full repository URL for a working-copy-relative path, so historical
/// revisions can be diffed/cat'ed for files that are no longer in the
/// checkout.
fn repo_url_for_path(repo: &str, path: &str) -> Result<String, String> {
    let rel = run_svn(
        repo,
        &[arg("info"), arg("--show-item"), arg("relative-url")],
    )?
    .trim()
    .trim_start_matches('^')
    .trim_matches('/')
    .to_string();
    let root = run_svn(
        repo,
        &[arg("info"), arg("--show-item"), arg("repos-root-url")],
    )?
    .trim()
    .trim_end_matches('/')
    .to_string();
    Ok(format!(
        "{}/{}/{}",
        root,
        rel,
        path.replace('\\', "/")
    ))
}

/// File content at a specific revision.
#[tauri::command]
pub(crate) async fn svn_revision_file_content(
    repo: String,
    rev: String,
    path: String,
) -> Result<String, String> {
    crate::git::block(move || svn_revision_file_content_sync(repo, rev, path)).await
}

fn svn_revision_file_content_sync(
    repo: String,
    rev: String,
    path: String,
) -> Result<String, String> {
    // Same fallback as the diff: files missing from the checkout are
    // cat'ed by repository URL.
    if let Ok(out) = run_svn(
        &repo,
        &[arg("cat"), arg("-r"), arg(&rev), arg("--"), arg(&path)],
    ) {
        return Ok(out);
    }
    run_svn(
        &repo,
        &[
            arg("cat"),
            arg("-r"),
            arg(&rev),
            arg("--"),
            arg(&repo_url_for_path(&repo, &path)?),
        ],
    )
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
    // Unversioned files have no base revision — `svn diff` fails with
    // E155010. Synthesize an all-adds diff instead (git does the same).
    let st = run_svn(&repo, &[arg("status"), arg("--"), arg(&path)])?;
    if st.lines().next().and_then(|l| l.bytes().next()) == Some(b'?') {
        let abs = resolve_in_repo(&repo, &path)?;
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

/// `svn cleanup` — release locks and finish work left over from
/// interrupted operations.
#[tauri::command]
pub(crate) async fn svn_cleanup(repo: String) -> Result<(), String> {
    crate::git::block(move || svn_cleanup_sync(repo)).await
}

fn svn_cleanup_sync(repo: String) -> Result<(), String> {
    run_svn(&repo, &[arg("cleanup")])?;
    Ok(())
}

/// Revert the whole working copy (`svn revert -R`). Unversioned (`?`)
/// items are left in place.
#[tauri::command]
pub(crate) async fn svn_revert_all(repo: String) -> Result<(), String> {
    crate::git::block(move || svn_revert_all_sync(repo)).await
}

fn svn_revert_all_sync(repo: String) -> Result<(), String> {
    run_svn(&repo, &[arg("revert"), arg("-R"), arg("--"), arg(".")])?;
    Ok(())
}

/// Resolve every conflicted (`C`) item with `--accept working`.
/// Returns the number of items resolved (0 = nothing conflicted).
#[tauri::command]
pub(crate) async fn svn_resolve_all(repo: String) -> Result<u32, String> {
    crate::git::block(move || svn_resolve_all_sync(repo)).await
}

fn svn_resolve_all_sync(repo: String) -> Result<u32, String> {
    let out = run_svn(&repo, &[arg("status")])?;
    let mut n = 0u32;
    for line in out.lines() {
        if line.len() < 9 {
            continue;
        }
        let b = line.as_bytes();
        if b[0] != b'C' || b[6] != b' ' || b[7] != b' ' {
            continue;
        }
        let path = line[8..].trim();
        if path.is_empty() {
            continue;
        }
        run_svn(
            &repo,
            &[
                arg("resolve"),
                arg("--accept"),
                arg("working"),
                arg("--"),
                arg(path),
            ],
        )?;
        n += 1;
    }
    Ok(n)
}

/// The working copy's repository URL.
#[tauri::command]
pub(crate) async fn svn_repo_url(repo: String) -> Result<String, String> {
    crate::git::block(move || svn_repo_url_sync(repo)).await
}

fn svn_repo_url_sync(repo: String) -> Result<String, String> {
    let out = run_svn(&repo, &[arg("info"), arg("--show-item"), arg("url")])?;
    Ok(out.trim().to_string())
}

/// Take an exclusive lock on one item. Returns svn's summary text.
#[tauri::command]
pub(crate) async fn svn_lock(repo: String, path: String) -> Result<String, String> {
    crate::git::block(move || svn_lock_sync(repo, path)).await
}

fn svn_lock_sync(repo: String, path: String) -> Result<String, String> {
    let out = run_svn(
        &repo,
        &[
            arg("lock"),
            arg("--non-interactive"),
            arg("--"),
            arg(&path),
        ],
    )?;
    Ok(out.trim().to_string())
}

/// Release the lock on one item. Returns svn's summary text.
#[tauri::command]
pub(crate) async fn svn_unlock(repo: String, path: String) -> Result<String, String> {
    crate::git::block(move || svn_unlock_sync(repo, path)).await
}

fn svn_unlock_sync(repo: String, path: String) -> Result<String, String> {
    let out = run_svn(
        &repo,
        &[
            arg("unlock"),
            arg("--non-interactive"),
            arg("--"),
            arg(&path),
        ],
    )?;
    Ok(out.trim().to_string())
}

/// Export a clean copy (no .svn metadata) of the working copy to a
/// destination folder.
#[tauri::command]
pub(crate) async fn svn_export(repo: String, dest: String) -> Result<(), String> {
    crate::git::block(move || svn_export_sync(repo, dest)).await
}

fn svn_export_sync(repo: String, dest: String) -> Result<(), String> {
    run_svn(
        &repo,
        &[
            arg("export"),
            arg("--force"),
            arg("--non-interactive"),
            arg(&repo),
            arg(&dest),
        ],
    )?;
    Ok(())
}

/// Working-copy diff, written to a .patch file.
#[tauri::command]
pub(crate) async fn svn_create_patch(repo: String, dest: String) -> Result<(), String> {
    crate::git::block(move || svn_create_patch_sync(repo, dest)).await
}

fn svn_create_patch_sync(repo: String, dest: String) -> Result<(), String> {
    let out = run_svn(&repo, &[arg("diff")])?;
    std::fs::write(&dest, out).map_err(|e| format!("failed to write patch: {e}"))
}

/// Apply a patch file to the working copy (`svn merge <file>`).
/// The result is local until committed.
#[tauri::command]
pub(crate) async fn svn_apply_patch(repo: String, file: String) -> Result<(), String> {
    crate::git::block(move || svn_apply_patch_sync(repo, file)).await
}

fn svn_apply_patch_sync(repo: String, file: String) -> Result<(), String> {
    run_svn(
        &repo,
        &[arg("merge"), arg("--non-interactive"), arg(&file)],
    )?;
    Ok(())
}

/// Point the working copy at a new repository location
/// (`svn relocate old new`).
#[tauri::command]
pub(crate) async fn svn_relocate(
    repo: String,
    from: String,
    to: String,
) -> Result<(), String> {
    crate::git::block(move || svn_relocate_sync(repo, from, to)).await
}

fn svn_relocate_sync(repo: String, from: String, to: String) -> Result<(), String> {
    run_svn(
        &repo,
        &[
            arg("relocate"),
            arg("--non-interactive"),
            arg(&from),
            arg(&to),
        ],
    )?;
    Ok(())
}

/// Branch or tag from the working copy's current repository location:
/// a URL→URL `svn copy` into ^/branches/<name> or ^/tags/<name>,
/// committed in one step. Returns the committed revision.
#[tauri::command]
pub(crate) async fn svn_branch(
    repo: String,
    kind: String,
    name: String,
    message: String,
) -> Result<String, String> {
    crate::git::block(move || svn_branch_sync(repo, kind, name, message)).await
}

fn svn_branch_sync(
    repo: String,
    kind: String,
    name: String,
    message: String,
) -> Result<String, String> {
    if name.trim().is_empty() {
        return Err("name is empty".into());
    }
    if message.trim().is_empty() {
        return Err("commit message is empty".into());
    }
    let sub = if kind == "tag" { "tags" } else { "branches" };
    let src = run_svn(&repo, &[arg("info"), arg("--show-item"), arg("url")])?
        .trim()
        .to_string();
    let root = run_svn(
        &repo,
        &[arg("info"), arg("--show-item"), arg("repos-root-url")],
    )?
    .trim()
    .trim_end_matches('/')
    .to_string();
    let dst = format!("{root}/{sub}/{}", name.trim());
    let out = run_svn(
        &repo,
        &[
            arg("copy"),
            arg("--non-interactive"),
            arg(&src),
            arg(&dst),
            arg("--message"),
            arg(&message),
        ],
    )?;
    for line in out.lines().rev() {
        if let Some(r) = line.trim().strip_prefix("Committed revision ") {
            return Ok(r.trim().to_string());
        }
    }
    Ok(String::new())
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
    // The editor normalises to LF, but the file on disk is usually CRLF —
    // writing LF through would flag the entire file as changed in svn.
    // Preserve the existing file's line endings (new files keep LF).
    let out = match std::fs::read_to_string(&p) {
        Ok(existing) if existing.contains('\r') => {
            contents.replace("\r\n", "\n").replace('\n', "\r\n")
        }
        _ => contents,
    };
    std::fs::write(&p, out).map_err(|e| e.to_string())
}
