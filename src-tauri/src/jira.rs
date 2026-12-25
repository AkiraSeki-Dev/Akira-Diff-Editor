//! Jira Cloud (jiracloud-bistudio.atlassian.net) access for the commit
//! panel: the user's Atlassian email + API token live in the Windows
//! Credential Manager, and `jira_issue` fetches a ticket's summary and
//! description so the Generate button can ground the message in what the
//! ticket actually says.

use serde::{Deserialize, Serialize};

pub(crate) const CRED_TARGET: &str = "akira-github-desktop/jiracloud";
const API: &str = "https://jiracloud-bistudio.atlassian.net/rest/api/3";

/// Stored blob format: `<email>\t<token>`.
fn cred_pair() -> Result<(String, String), String> {
    let blob = crate::credstore::get(CRED_TARGET)
        .map_err(|_| "Credential Manager: no Jira Cloud entry".to_string())?;
    let (email, token) = blob
        .split_once('\t')
        .ok_or_else(|| "stored Jira credentials are malformed".to_string())?;
    let (email, token) = (email.trim(), token.trim());
    if email.is_empty() || token.is_empty() {
        return Err("stored Jira credentials are malformed".into());
    }
    Ok((email.to_string(), token.to_string()))
}

/// Whether a Jira Cloud email + token pair is stored (never the values).
#[tauri::command]
pub(crate) async fn jira_cred_status() -> Result<bool, String> {
    crate::git::block(|| Ok(cred_pair().is_ok())).await
}

#[tauri::command]
pub(crate) async fn jira_cred_set(email: String, token: String) -> Result<(), String> {
    let email = email.trim().to_string();
    let token = token.trim().to_string();
    if email.is_empty() || token.is_empty() {
        return Err("Email and API token are both required".into());
    }
    crate::git::block(move || crate::credstore::set(CRED_TARGET, &format!("{email}\t{token}")))
        .await
}

#[tauri::command]
pub(crate) async fn jira_cred_clear() -> Result<(), String> {
    crate::git::block(|| crate::credstore::del(CRED_TARGET)).await
}

#[derive(Serialize)]
pub(crate) struct JiraIssue {
    pub key: String,
    pub summary: String,
    /// Plain text rendered from the ADF description (may be empty).
    pub description: String,
}

#[derive(Deserialize)]
struct RawIssue {
    key: String,
    fields: RawFields,
}

#[derive(Deserialize)]
struct RawFields {
    summary: Option<String>,
    description: Option<serde_json::Value>,
}

/// Fetch one issue. 404 → "<KEY> not found"; 401 → bad credentials.
#[tauri::command]
pub(crate) async fn jira_issue(key: String) -> Result<JiraIssue, String> {
    let key = key.trim().to_uppercase();
    crate::git::block(move || issue_sync(&key)).await
}

fn issue_sync(key: &str) -> Result<JiraIssue, String> {
    let (email, token) = cred_pair().map_err(|_| {
        "No Jira Cloud credentials stored — add email + API token in Settings → AI"
            .to_string()
    })?;
    let url = format!("{API}/issue/{key}");
    let resp = reqwest::blocking::Client::new()
        .get(&url)
        .basic_auth(email.as_str(), Some(token.as_str()))
        .send()
        .map_err(|e| format!("request to Jira failed: {e}"))?;
    let status = resp.status();
    let text = resp.text().map_err(|e| format!("reading response: {e}"))?;
    if status.as_u16() == 404 {
        return Err(format!("{key} not found"));
    }
    if status.as_u16() == 401 {
        return Err("Jira rejected the credentials — check email + token in Settings → AI".into());
    }
    if !status.is_success() {
        let tail: String = text.chars().take(160).collect();
        return Err(format!("Jira error {status}: {tail}"));
    }
    let raw: RawIssue =
        serde_json::from_str(&text).map_err(|e| format!("bad Jira response: {e}"))?;

    let mut description = String::new();
    match &raw.fields.description {
        Some(serde_json::Value::String(s)) => description = s.clone(),
        Some(v) => adf_text(v, &mut description),
        None => {}
    }
    // Collapse blank runs and cap — LLM context, not a document.
    let mut desc: String = description
        .lines()
        .map(str::trim)
        .collect::<Vec<_>>()
        .join("\n");
    if desc.chars().count() > 2000 {
        desc = desc.chars().take(2000).collect::<String>();
        desc.push_str(" […truncated…]");
    }

    Ok(JiraIssue {
        key: raw.key,
        summary: raw.fields.summary.unwrap_or_default(),
        description: desc,
    })
}

/// Flatten an ADF (Atlassian Document Format) tree to plain text: text
/// nodes in document order, a newline after block-level elements.
fn adf_text(v: &serde_json::Value, out: &mut String) {
    match v {
        serde_json::Value::Object(o) => {
            if let Some(text) = o.get("text").and_then(|t| t.as_str()) {
                if !out.is_empty() && !out.ends_with('\n') {
                    out.push(' ');
                }
                out.push_str(text);
            }
            for child in o.values() {
                adf_text(child, out);
            }
            let block = matches!(
                o.get("type").and_then(|t| t.as_str()),
                Some("paragraph" | "heading" | "list-item" | "code-block" | "th" | "td")
            );
            if block && !out.is_empty() && !out.ends_with('\n') {
                out.push('\n');
            }
        }
        serde_json::Value::Array(items) => {
            for item in items {
                adf_text(item, out);
            }
        }
        _ => {}
    }
}
