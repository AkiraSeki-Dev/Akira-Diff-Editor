use keyring::Entry;
use serde::Deserialize;

const SERVICE: &str = "akira-github-desktop";
const KEY_USER: &str = "ai.bistudio.com";

/// Per-file and total caps on the diff text sent to the LLM — the model
/// has a 250K context, but commit messages don't need more than this.
const PER_FILE_CAP: usize = 8_000;
const TOTAL_CAP: usize = 48_000;

fn entry() -> Result<Entry, String> {
    Entry::new(SERVICE, KEY_USER).map_err(|e| format!("Credential Manager error: {e}"))
}

/// Whether an ai.bistudio.com API key is stored (never its value).
#[tauri::command]
pub(crate) async fn ai_key_status() -> Result<bool, String> {
    crate::git::block(move || match entry() {
        Ok(e) => Ok(e.get_password().is_ok()),
        Err(e) => Err(e),
    })
    .await
}

#[tauri::command]
pub(crate) async fn ai_key_set(key: String) -> Result<(), String> {
    let key = key.trim().to_string();
    if key.is_empty() {
        return Err("API key is empty".into());
    }
    crate::git::block(move || {
        entry()?
            .set_password(&key)
            .map_err(|e| format!("Credential Manager: {e}"))
    })
    .await
}

#[tauri::command]
pub(crate) async fn ai_key_clear() -> Result<(), String> {
    crate::git::block(move || match entry()?.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Credential Manager: {e}")),
    })
    .await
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
/// Enfusion commit rules — same conventions as the company
/// commit-message skill: Fixed:/Added:/Changed:/Tweaked:/Removed:
/// prefixes, 50-char subject, JIRA link last.
fn build_prompt(ticket: &str, files: &[FileDiff]) -> (String, String) {
    let mut system = String::from(
        "You write commit messages for the Enfusion game engine. Rules:\n\
         - Start the subject with one or more of the prefixes: Fixed:, Added:, \
         Changed:, Tweaked:, Removed: — capitalize the first word after the prefix\n\
         - Subject: at most 50 characters, no trailing period, describe what and \
         why (not how)\n\
         - Optional longer body: blank line after the subject, lines under 70 \
         characters, first word capitalized\n",
    );
    if !ticket.is_empty() {
        system.push_str(&format!(
            "- End with the JIRA link on its own line after a blank line: \
             https://jira.bistudio.com/browse/{ticket}\n"
        ));
    }
    system.push_str("Reply with the commit message text only — no quotes, no commentary.");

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
    let key = entry()?.get_password().map_err(|_| {
        "No ai.bistudio.com API key stored — add it in Settings → AI".to_string()
    })?;

    let ticket = ticket.trim().to_uppercase();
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
