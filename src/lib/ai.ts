import { invoke } from "@tauri-apps/api/core";

export interface FileDiff {
  path: string;
  diff: string;
}

/**
 * ai.bistudio.com integration for commit-message generation.
 * The API key lives in the Windows Credential Manager (the webview only
 * ever sees a set/not-set flag); the base URL is a plain setting.
 * `generate` asks `qwen-coder` for a message following the Enfusion
 * commit rules (Fixed:/Added:/… prefixes, JIRA link last).
 */
export const ai = {
  keyStatus: () => invoke<boolean>("ai_key_status"),
  keySet: (key: string) => invoke<void>("ai_key_set", { key }),
  keyClear: () => invoke<void>("ai_key_clear"),
  diffFiles: (kind: string, repo: string, paths: string[]) =>
    invoke<FileDiff[]>("diff_files", { kind, repo, paths }),
  generate: (baseUrl: string, ticket: string, files: FileDiff[]) =>
    invoke<string>("ai_generate_commit_message", { baseUrl, ticket, files }),
};
