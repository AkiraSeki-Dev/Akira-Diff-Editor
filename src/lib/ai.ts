import { invoke } from "@tauri-apps/api/core";

export interface FileDiff {
  path: string;
  diff: string;
}

/**
 * Resolve the raw ticket input to a full URL. Full URLs pass through
 * untouched; plain ids (A4-123) go to the A4 Jira Cloud project.
 */
export function ticketUrl(raw: string): string {
  const v = raw.trim();
  if (!v) return "";
  if (/^https?:\/\//i.test(v)) return v;
  const t = v.toUpperCase();
  return /^[A-Z][A-Z0-9]*-\d+$/.test(t)
    ? `https://jiracloud-bistudio.atlassian.net/browse/${t}`
    : "";
}

/**
 * ai.bistudio.com integration for commit-message generation.
 * The API key lives in the Windows Credential Manager (the webview only
 * ever sees a set/not-set flag); the base URL is a plain setting.
 * `generate` asks `qwen-coder` for a one-line message in the game's
 * convention: `Prefix: Category - Main name description <ticket URL>`.
 */
export const ai = {
  keyStatus: () => invoke<boolean>("ai_key_status"),
  keySet: (key: string) => invoke<void>("ai_key_set", { key }),
  keyClear: () => invoke<void>("ai_key_clear"),
  diffFiles: (kind: string, repo: string, paths: string[]) =>
    invoke<FileDiff[]>("diff_files", { kind, repo, paths }),
  generate: (
    baseUrl: string,
    ticket: string,
    files: FileDiff[],
    issueSummary = "",
    issueDescription = ""
  ) =>
    invoke<string>("ai_generate_commit_message", {
      baseUrl,
      ticket,
      files,
      issueSummary,
      issueDescription,
    }),
};
