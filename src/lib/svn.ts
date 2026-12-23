import { invoke } from "@tauri-apps/api/core";
import type { RepoStatus, DiffLine } from "./git";

/**
 * Typed wrappers around the Tauri SVN commands (view + edit only).
 * Reuses the git status/diff shapes so the UI code stays shared.
 */
export const svn = {
  open: (path: string) => invoke<string>("svn_open", { path }),
  status: (repo: string) => invoke<RepoStatus>("svn_status", { repo }),
  diffFile: (repo: string, path: string) =>
    invoke<DiffLine[]>("svn_diff_file", { repo, path }),
  fileContent: (repo: string, path: string, source: string) =>
    invoke<string>("svn_file_content", { repo, path, source }),
  saveFile: (repo: string, path: string, contents: string) =>
    invoke<void>("svn_save_file", { repo, path, contents }),
};
