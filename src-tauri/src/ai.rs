use serde::Deserialize;

/// Credential Manager target for the ai.bistudio.com API key.
const CRED_TARGET: &str = "akira-github-desktop";

/// Per-file and total caps on the diff text sent to the LLM — the model
/// has a 250K context, but commit messages don't need more than this.
const PER_FILE_CAP: usize = 8_000;
const TOTAL_CAP: usize = 48_000;

/// Whether an ai.bistudio.com API key is stored (never its value).
#[tauri::command]
pub(crate) async fn ai_key_status() -> Result<bool, String> {
    crate::git::block(|| {
        Ok(crate::credstore::get(CRED_TARGET).is_ok())
    }).await
}

#[tauri::command]
pub(crate) async fn ai_key_set(key: String) -> Result<(), String> {
    let key = key.trim().to_string();
    if key.is_empty() {
        return Err("API key is empty".into());
    }
    crate::git::block(move || crate::credstore::set(CRED_TARGET, &key)).await
}

#[tauri::command]
pub(crate) async fn ai_key_clear() -> Result<(), String> {
    crate::git::block(|| crate::credstore::del(CRED_TARGET)).await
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

/// The changed-files section, shared by both prompt flavours.
fn files_section(files: &[FileDiff]) -> String {
    let mut s = String::from("Changed files:");
    let mut total = 0;
    for f in files {
        let d = truncate(f.diff.trim(), PER_FILE_CAP);
        let add = f.path.len() + d.len() + 8;
        if total + add > TOTAL_CAP {
            s.push_str("\n\n[remaining files omitted for length]");
            break;
        }
        total += add;
        s.push_str(&format!("\n\n--- {} ---\n{}", f.path, d));
    }
    s
}

/// RHS (StatusQuo) flavour: SVN commits feeding a public changelog. Each
/// line starts with a changelog symbol (+ Added, - Removed, ^ Improved,
/// @ Fixed); `ticket` is the issue reference to end the first line with
/// (`#123` or `Fixes #123`, or empty); `issue_title` is the fetched
/// issue's title (may be empty).
fn build_rhs_prompt(
    ticket: &str,
    issue_title: &str,
    files: &[FileDiff],
) -> (String, String) {
    let mut system = String::from(
        "You write commit messages for the RHS (StatusQuo) Arma 3 mod. The \
         message goes to an SVN commit and feeds a public changelog: each \
         user-visible change is its own line starting with a changelog \
         symbol — + Added, - Removed, ^ Improved, @ Fixed.\n\
         Rules:\n\
         - Proper English: capitalize the first letter, write item names \
         exactly (BMP-1, PKM, M2A2 — never \"pkm\" or \"m2a2\")\n\
         - Concise what the change does, no trailing period\n\
         - Pick the symbol from the change: new content = +, deleted = -, \
         refinement of existing content = ^, bug fix = @\n",
    );
    if !ticket.is_empty() {
        system.push_str(&format!(
            "- End the FIRST line with the issue reference exactly as given \
             ({ticket}) — a single space in front, nothing after it\n"
        ));
    }
    if !issue_title.is_empty() {
        system.push_str(
            "- The related GitHub issue title is in the user message: ground \
             the wording in what the issue says, not just the diff\n",
        );
    }
    system.push_str(
        "Example:\n+ Added 6B7 helmet #123\n\
         Reply with the commit message line(s) only — no quotes, no \
         commentary, no line breaks inside a line.",
    );

    let mut user = String::new();
    if !issue_title.is_empty() {
        user.push_str(&format!(
            "GitHub issue:\n{}\n\n",
            truncate(issue_title, 500)
        ));
    }
    user.push_str(&files_section(files));
    (system, user)
}

/// Build the (system, user) prompt pair. The system prompt carries the
/// game's commit-message convention: one line shaped like
/// `Fixed: Prefab - Bunker_vz37 material inheritances … <ticket URL>`.
/// `ticket` is already a full URL (or empty); `issue_summary` /
/// `issue_description` are the fetched Jira ticket's fields (may be empty
/// — the user typed a ticket but no Jira lookup happened).
fn build_prompt(
    rhs: bool,
    ticket: &str,
    issue_summary: &str,
    issue_description: &str,
    files: &[FileDiff],
) -> (String, String) {
    if rhs {
        return build_rhs_prompt(ticket, issue_summary, files);
    }
    let has_issue = !issue_summary.is_empty() || !issue_description.is_empty();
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
            "- End the line with the ticket URL(s) exactly as given: \
             {ticket} — appended right after the description with a single \
             space, no label, prefix or punctuation in front of them \
             (never \"Ticket:\" or similar), space-separated if several\n"
        ));
    }
    if has_issue {
        system.push_str(
            "- The related Jira ticket is provided in the user message: \
             ground the prefix and description in what the ticket says, not \
             just the diff\n",
        );
    }
    system.push_str(
        "Example: Fixed: Prefab - Bunker_vz37 material inheritances and wrong \
         nested prefab on sockets \
         https://jiracloud-bistudio.atlassian.net/browse/A4-7343\n\
         Reply with the single-line commit message only — no quotes, no \
         commentary, no line breaks.",
    );

    let mut user = String::new();
    // The ticket's own text, if fetched — this is what the change is for.
    if has_issue {
        // The first URL's key — the primary ticket; the others ride
        // along as plain URLs at the end of the line.
        let first = ticket.split_whitespace().next().unwrap_or("ticket");
        let key = first
            .rsplit('/')
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or("ticket");
        user.push_str(&format!("Jira ticket {key}:\n"));
        if !issue_summary.is_empty() {
            user.push_str(&format!("{}\n", truncate(issue_summary, 500)));
        }
        if !issue_description.is_empty() {
            user.push_str(&truncate(issue_description, 2_000));
        }
        user.push_str("\n\n");
    }

    user.push_str(&files_section(files));
    (system, user)
}

/// Generate a commit message via the ai.bistudio.com OpenAI-compatible
/// endpoint (model `qwen-coder`). The API key is read from the Windows
/// Credential Manager — it never crosses into the webview.
#[tauri::command]
pub(crate) async fn ai_generate_commit_message(
    base_url: String,
    rhs: bool,
    ticket: String,
    files: Vec<FileDiff>,
    issue_summary: String,
    issue_description: String,
) -> Result<String, String> {
    crate::git::block(move || generate_sync(base_url, rhs, ticket, files, issue_summary, issue_description))
        .await
}

fn generate_sync(
    base_url: String,
    rhs: bool,
    ticket: String,
    files: Vec<FileDiff>,
    issue_summary: String,
    issue_description: String,
) -> Result<String, String> {
    if files.is_empty() {
        return Err("no files to generate a message for".into());
    }
    let key = crate::credstore::get(CRED_TARGET).map_err(|_| {
        "No ai.bistudio.com API key stored — add it in Settings → AI".to_string()
    })?;

    let ticket = ticket.trim().to_string();
    let (system, user) = build_prompt(
        rhs,
        &ticket,
        issue_summary.trim(),
        issue_description.trim(),
        &files,
    );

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
