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

/// The stored Atlassian email — not a secret, shown in the settings field
/// so it reads as a filled-in account (only the token stays masked).
#[tauri::command]
pub(crate) async fn jira_cred_email() -> Result<String, String> {
    crate::git::block(|| Ok(cred_pair().map(|(e, _)| e).unwrap_or_default()))
        .await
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

/// One entry of a ticket's "Linked work items" list (Jira's panel):
/// the other side of the link, the relationship as read from this
/// ticket, and its status/priority for a quick at-a-glance read.
#[derive(Serialize)]
pub(crate) struct JiraLinkedItem {
    pub key: String,
    pub summary: String,
    pub relationship: String,
    pub status: String,
    pub priority: String,
}

#[tauri::command]
pub(crate) async fn jira_linked(key: String) -> Result<Vec<JiraLinkedItem>, String> {
    let key = key.trim().to_uppercase();
    crate::git::block(move || linked_sync(&key)).await
}

#[derive(Deserialize)]
struct RawIssueFull {
    fields: RawFullFields,
}

#[derive(Deserialize)]
struct RawFullFields {
    issuelinks: Option<Vec<RawLink>>,
}

#[derive(Deserialize)]
struct RawLink {
    #[serde(rename = "type")]
    link_type: RawLinkType,
    inward_issue: Option<RawLinked>,
    outward_issue: Option<RawLinked>,
}

#[derive(Deserialize)]
struct RawLinkType {
    name: Option<String>,
    inward: Option<String>,
    outward: Option<String>,
}

#[derive(Deserialize)]
struct RawLinked {
    key: String,
    fields: RawLinkedFields,
}

#[derive(Deserialize)]
struct RawLinkedFields {
    summary: Option<String>,
    status: Option<RawName>,
    priority: Option<RawName>,
}

#[derive(Deserialize)]
struct RawName {
    name: Option<String>,
}

fn linked_sync(key: &str) -> Result<Vec<JiraLinkedItem>, String> {
    let (email, token) = cred_pair().map_err(|_| {
        "No Jira Cloud credentials stored — add email + API token in Settings → AI"
            .to_string()
    })?;
    let url = format!("{API}/issue/{key}?fields=summary,issuelinks,status,priority");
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
    let raw: RawIssueFull =
        serde_json::from_str(&text).map_err(|e| format!("bad Jira response: {e}"))?;

    // A pair can link both ways (relates-to shows twice) — dedupe by key,
    // keeping the first relationship label seen.
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for link in raw.fields.issuelinks.unwrap_or_default() {
        let name = link
            .link_type
            .name
            .clone()
            .unwrap_or_default();
        let (other, relationship) = if let Some(i) = link.inward_issue {
            (i, link.link_type.inward.unwrap_or(name))
        } else if let Some(o) = link.outward_issue {
            (o, link.link_type.outward.unwrap_or(name))
        } else {
            continue;
        };
        if other.key.eq_ignore_ascii_case(key) || !seen.insert(other.key.to_lowercase()) {
            continue;
        }
        out.push(JiraLinkedItem {
            key: other.key,
            summary: other.fields.summary.unwrap_or_default(),
            relationship,
            status: other
                .fields
                .status
                .and_then(|s| s.name)
                .unwrap_or_default(),
            priority: other
                .fields
                .priority
                .and_then(|p| p.name)
                .unwrap_or_default(),
        });
    }
    Ok(out)
}

/// A Jira search hit for the ticket field's type-ahead.
#[derive(Serialize)]
pub(crate) struct JiraSearchResult {
    pub key: String,
    pub summary: String,
    pub status: String,
}

/// Fuzzy search by summary (JQL `~`), newest first — the ticket field's
/// type-ahead so the user can find a ticket without knowing its key.
#[tauri::command]
pub(crate) async fn jira_search(query: String) -> Result<Vec<JiraSearchResult>, String> {
    let q = query.trim().to_string();
    if q.chars().count() < 2 {
        return Ok(Vec::new());
    }
    crate::git::block(move || search_sync(&q)).await
}

fn search_sync(query: &str) -> Result<Vec<JiraSearchResult>, String> {
    let (email, token) = cred_pair().map_err(|_| {
        "No Jira Cloud credentials stored — add email + API token in Settings → AI"
            .to_string()
    })?;
    // JQL string literals can't carry quotes or backslashes — strip them.
    let cleaned: String = query
        .chars()
        .filter(|c| *c != '"' && *c != '\\')
        .collect();
    // A key (or key prefix like "A4-34") only ever matches via the issue
    // key — `text ~` covers keys with prefix matching. Anything else is
    // a title search over summaries, as before.
    let looks_like_key = {
        let b = cleaned.as_bytes();
        b.first().is_some_and(|c| c.is_ascii_alphabetic())
            && b.iter().any(|c| *c == b'-')
            && cleaned
                .split('-')
                .last()
                .is_some_and(|d| d.is_empty() || d.chars().all(|c| c.is_ascii_digit()))
            && cleaned.matches('-').count() == 1
    };
    let field = if looks_like_key { "text" } else { "summary" };
    let jql = format!("{field} ~ \"{}\" ORDER BY updated DESC", cleaned);
    // /search was removed by Atlassian (410 Gone) — the JQL variant
    // replaced it; same request body.
    let url = format!("{API}/search/jql");
    let resp = reqwest::blocking::Client::new()
        .post(&url)
        .basic_auth(email.as_str(), Some(token.as_str()))
        .json(&serde_json::json!({
            "jql": jql,
            "maxResults": 10,
            "fields": ["summary", "status"]
        }))
        .send()
        .map_err(|e| format!("request to Jira failed: {e}"))?;
    let status = resp.status();
    let text = resp.text().map_err(|e| format!("reading response: {e}"))?;
    if status.as_u16() == 401 {
        return Err("Jira rejected the credentials — check email + token in Settings → AI".into());
    }
    if !status.is_success() {
        let tail: String = text.chars().take(160).collect();
        return Err(format!("Jira error {status}: {tail}"));
    }
    #[derive(Deserialize)]
    struct RawSearch {
        issues: Vec<RawLinked>,
    }
    let raw: RawSearch =
        serde_json::from_str(&text).map_err(|e| format!("bad Jira response: {e}"))?;
    Ok(raw
        .issues
        .into_iter()
        .map(|i| JiraSearchResult {
            key: i.key,
            summary: i.fields.summary.unwrap_or_default(),
            status: i.fields.status.and_then(|s| s.name).unwrap_or_default(),
        })
        .collect())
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
