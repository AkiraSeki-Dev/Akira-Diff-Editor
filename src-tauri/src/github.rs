use serde::{Deserialize, Serialize};

/// The RHS (StatusQuo) repo — its issues appear in the commit flow for
/// RHS-marked folders, in place of Jira Cloud tickets.
const RHS_REPO: &str = "RHSMODS/statusquo";

/// A GitHub issue (or PR — filtered out) of the RHS repo.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GhIssue {
    pub number: u64,
    pub title: String,
    pub state: String,
}

#[derive(Deserialize)]
struct GhIssueRaw {
    number: u64,
    title: String,
    state: String,
    /// Present on pull requests — those are not issues, skip them.
    #[serde(default)]
    pull_request: Option<serde_json::Value>,
}

fn client() -> Result<reqwest::blocking::Client, String> {
    Ok(reqwest::blocking::Client::builder()
        // GitHub requires a User-Agent on the API.
        .user_agent("akira-github-desktop")
        .build()
        .map_err(|e| format!("building http client: {e}"))?)
}

/// Recent open issues of the RHS repo (most recently updated first) —
/// the type-ahead list for the commit ticket field.
#[tauri::command]
pub(crate) async fn github_open_issues() -> Result<Vec<GhIssue>, String> {
    crate::git::block(github_open_issues_sync).await
}

fn github_open_issues_sync() -> Result<Vec<GhIssue>, String> {
    let url = format!(
        "https://api.github.com/repos/{RHS_REPO}/issues?state=open&per_page=100&sort=updated&direction=desc"
    );
    let v: Vec<GhIssueRaw> = client()?
        .get(&url)
        .send()
        .map_err(|e| format!("request to {url} failed: {e}"))?
        .error_for_status()
        .map_err(|e| format!("GitHub API error: {e}"))?
        .json()
        .map_err(|e| format!("bad GitHub response: {e}"))?;
    Ok(v.into_iter()
        .filter(|i| i.pull_request.is_none())
        .map(|i| GhIssue {
            number: i.number,
            title: i.title,
            state: i.state,
        })
        .collect())
}

/// Resolve one issue number to its title (validates a hand-typed number).
/// Null when the number doesn't exist (GitHub answers 404).
#[tauri::command]
pub(crate) async fn github_issue(number: u64) -> Result<Option<GhIssue>, String> {
    crate::git::block(move || github_issue_sync(number)).await
}

fn github_issue_sync(number: u64) -> Result<Option<GhIssue>, String> {
    let url = format!("https://api.github.com/repos/{RHS_REPO}/issues/{number}");
    let resp = client()?
        .get(&url)
        .send()
        .map_err(|e| format!("request to {url} failed: {e}"))?;
    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    let i: GhIssueRaw = resp
        .error_for_status()
        .map_err(|e| format!("GitHub API error: {e}"))?
        .json()
        .map_err(|e| format!("bad GitHub response: {e}"))?;
    Ok(Some(GhIssue {
        number: i.number,
        title: i.title,
        state: i.state,
    }))
}
