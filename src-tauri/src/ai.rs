use serde::Deserialize;
use windows::core::PCWSTR;
use windows::Win32::Foundation::{ERROR_NOT_FOUND, HLOCAL, LocalFree};
use windows::Win32::Security::Credentials::{
    CredDeleteW, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_SESSION, CRED_TYPE_GENERIC,
};

const CRED_TARGET: &str = "akira-github-desktop";
const CRED_USER: &str = "ai.bistudio.com";

/// Per-file and total caps on the diff text sent to the LLM — the model
/// has a 250K context, but commit messages don't need more than this.
const PER_FILE_CAP: usize = 8_000;
const TOTAL_CAP: usize = 48_000;

fn w(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/**
 * The API key lives in the Windows Credential Manager as a *generic
 * credential* (target `akira-github-desktop`, user `ai.bistudio.com`).
 * WinAPI is called directly with `CRED_PERSIST_LOCAL`: the `keyring`
 * crate hardcodes `CRED_PERSIST_ENTERPRISE` on Windows, which silently
 * fails to persist on machines without the enterprise credential store
 * (write reports Ok, the entry is never stored).
 */
fn cred_set(key: &str) -> Result<(), String> {
    let mut target = w(CRED_TARGET);
    let mut user = w(CRED_USER);
    let mut blob: Vec<u8> = key.bytes().collect();
    unsafe {
        let cred = CREDENTIALW {
            Flags: Default::default(),
            Type: CRED_TYPE_GENERIC,
            TargetName: windows::core::PWSTR(target.as_mut_ptr()),
            Comment: windows::core::PWSTR::null(),
            LastWritten: Default::default(),
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_mut_ptr(),
            // CRED_PERSIST_SESSION is the WinAPI "CRED_PERSIST_LOCAL" (1) —
            // user-local store, visible in Credential Manager / cmdkey.
            Persist: CRED_PERSIST_SESSION,
            AttributeCount: 0,
            Attributes: std::ptr::null_mut(),
            TargetAlias: windows::core::PWSTR::null(),
            UserName: windows::core::PWSTR(user.as_mut_ptr()),
        };
        CredWriteW(&cred, 0)
            .map_err(|e| format!("Credential Manager: {e}"))?;
    }
    Ok(())
}

fn cred_get() -> Result<String, String> {
    let target = w(CRED_TARGET);
    unsafe {
        let mut ptr: *mut CREDENTIALW = std::ptr::null_mut();
        CredReadW(PCWSTR(target.as_ptr()), CRED_TYPE_GENERIC, None, &mut ptr)
            .map_err(|e| format!("Credential Manager: {e}"))?;
        let cred = &*ptr;
        let key = String::from_utf8_lossy(std::slice::from_raw_parts(
            cred.CredentialBlob as *const u8,
            cred.CredentialBlobSize as usize,
        ))
        .to_string();
        LocalFree(Some(HLOCAL(ptr as *mut _)));
        Ok(key)
    }
}

fn cred_del() -> Result<(), String> {
    let target = w(CRED_TARGET);
    match unsafe { CredDeleteW(PCWSTR(target.as_ptr()), CRED_TYPE_GENERIC, None) } {
        Ok(()) => Ok(()),
        Err(e) if e.code() == ERROR_NOT_FOUND.into() => Ok(()),
        Err(e) => Err(format!("Credential Manager: {e}")),
    }
}

/// Whether an ai.bistudio.com API key is stored (never its value).
#[tauri::command]
pub(crate) async fn ai_key_status() -> Result<bool, String> {
    crate::git::block(|| Ok(cred_get().is_ok())).await
}

#[tauri::command]
pub(crate) async fn ai_key_set(key: String) -> Result<(), String> {
    let key = key.trim().to_string();
    if key.is_empty() {
        return Err("API key is empty".into());
    }
    crate::git::block(move || cred_set(&key)).await
}

#[tauri::command]
pub(crate) async fn ai_key_clear() -> Result<(), String> {
    crate::git::block(|| cred_del()).await
}

#[derive(Deserialize)]
pub(crate) struct FileDiff {
    path: String,
    diff: String,
}

fn truncate(s: &str, cap: usize) -> String {
    if s.chars().count() <= cap {
        return s.to_string();
    }
    let cut: String = s.chars().take(cap).collect();
    format!("{cut}\n[…truncated…]")
}

/// Build the (system, user) prompt pair. The system prompt carries the
/// game's commit-message convention: one line shaped like
/// `Fixed: Prefab - Bunker_vz37 material inheritances … <ticket URL>`.
/// `ticket` is already a full URL (or empty).
fn build_prompt(ticket: &str, files: &[FileDiff]) -> (String, String) {
    let mut system = String::from(
        "You write commit messages for the Arma 4 game repository. The \
         message is ONE line with this exact shape:\n\
         <Prefix>: <Category> - <Main name> <short description>[ <ticket URL>]\n\
         Rules:\n\
         - Prefix: exactly one of Fixed, Added, Updated, Removed, Tweaked \
         (followed by a colon), capitalized\n\
         - Category: the asset type of the changed file(s) — Prefab, Asset, \
         Animation, Material, Model, Script, etc. For several files, pick the \
         dominant one\n\
         - Main name: the main prefab/asset name — strip the file extension \
         (.et etc.) and any variant suffixes so only the base name remains\n\
         - Description: concise what/why, no trailing period\n",
    );
    if !ticket.is_empty() {
        system.push_str(&format!(
            "- End the line with this ticket URL, space-separated: {ticket}\n"
        ));
    }
    system.push_str(
        "Example: Fixed: Prefab - Bunker_vz37 material inheritances and wrong \
         nested prefab on sockets \
         https://jiracloud-bistudio.atlassian.net/browse/A4-7343\n\
         Reply with the single-line commit message only — no quotes, no \
         commentary, no line breaks.",
    );

    let mut user = String::from("Changed files:");
    let mut total = 0;
    for f in files {
        let d = truncate(f.diff.trim(), PER_FILE_CAP);
        let add = f.path.len() + d.len() + 8;
        if total + add > TOTAL_CAP {
            user.push_str("\n\n[remaining files omitted for length]");
            break;
        }
        total += add;
        user.push_str(&format!("\n\n--- {} ---\n{}", f.path, d));
    }
    (system, user)
}

/// Generate a commit message via the ai.bistudio.com OpenAI-compatible
/// endpoint (model `qwen-coder`). The API key is read from the Windows
/// Credential Manager — it never crosses into the webview.
#[tauri::command]
pub(crate) async fn ai_generate_commit_message(
    base_url: String,
    ticket: String,
    files: Vec<FileDiff>,
) -> Result<String, String> {
    crate::git::block(move || generate_sync(base_url, ticket, files)).await
}

fn generate_sync(base_url: String, ticket: String, files: Vec<FileDiff>) -> Result<String, String> {
    if files.is_empty() {
        return Err("no files to generate a message for".into());
    }
    let key = cred_get().map_err(|_| {
        "No ai.bistudio.com API key stored — add it in Settings → AI".to_string()
    })?;

    let ticket = ticket.trim().to_string();
    let (system, user) = build_prompt(&ticket, &files);

    let url = format!(
        "{}/chat/completions",
        base_url.trim().trim_end_matches('/')
    );
    let body = serde_json::json!({
        "model": "qwen-coder",
        "temperature": 0.3,
        "max_tokens": 500,
        "messages": [
            { "role": "system", "content": system },
            { "role": "user", "content": user }
        ]
    });

    let resp = reqwest::blocking::Client::new()
        .post(&url)
        .header("Authorization", format!("Bearer {key}"))
        .json(&body)
        .send()
        .map_err(|e| format!("request to {url} failed: {e}"))?;
    let status = resp.status();
    let text = resp.text().map_err(|e| format!("reading response: {e}"))?;
    if !status.is_success() {
        return Err(format!("API error {status}: {}", truncate(&text, 300)));
    }
    let v: serde_json::Value =
        serde_json::from_str(&text).map_err(|e| format!("bad API response: {e}"))?;
    v.get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(|c| c.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "the model returned an empty message".into())
}
