import { invoke } from "@tauri-apps/api/core";

export interface JiraIssue {
  key: string;
  summary: string;
  description: string;
}

/** A Jira search hit (ticket field type-ahead). */
export interface JiraSearchResult {
  key: string;
  summary: string;
  status: string;
}

/** One row of a ticket's "Linked work items" (Jira's panel). */
export interface JiraLinkedItem {
  key: string;
  summary: string;
  relationship: string;
  status: string;
  priority: string;
}

/**
 * Extract the issue key from raw ticket input ("A4-7343" or a browse URL);
 * "" when it doesn't look like a Jira key.
 */
export function ticketKey(raw: string): string {
  const m = raw.trim().toUpperCase().match(/[A-Z][A-Z0-9]*-\d+$/);
  return m ? m[0] : "";
}

/**
 * All Jira keys in the ticket field — it accepts several, space- or
 * comma-separated (multiple prefabs → multiple tickets).
 */
export function ticketKeys(raw: string): string[] {
  const out: string[] = [];
  for (const tok of raw.split(/[\s,]+/).filter(Boolean)) {
    const k = ticketKey(tok);
    if (k && !out.includes(k)) out.push(k);
  }
  return out;
}

/**
 * Every Jira key anywhere in free text (commit messages, log messages) —
 * punctuation like "A4-34955." or "(TTC-43)" doesn't stop the match.
 */
export function keysInText(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\b([A-Z][A-Z0-9]+-\d+)\b/g)) {
    if (!out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

/**
 * Jira Cloud (jiracloud-bistudio) access. The Atlassian email + API token
 * live in the Windows Credential Manager (the webview only ever sees a
 * set/not-set flag). `issue` fetches a ticket's summary + description so
 * Generate can ground the message in what the ticket actually says.
 */
export const jira = {
  credStatus: () => invoke<boolean>("jira_cred_status"),
  /** The stored Atlassian email (not a secret) — shown in the field. */
  credEmail: () => invoke<string>("jira_cred_email"),
  credSet: (email: string, token: string) =>
    invoke<void>("jira_cred_set", { email, token }),
  credClear: () => invoke<void>("jira_cred_clear"),
  issue: (key: string) => invoke<JiraIssue>("jira_issue", { key }),
  linked: (key: string) =>
    invoke<JiraLinkedItem[]>("jira_linked", { key }),
  /** Fuzzy summary search, newest first — type-ahead for the ticket field. */
  search: (query: string) =>
    invoke<JiraSearchResult[]>("jira_search", { query }),
};
