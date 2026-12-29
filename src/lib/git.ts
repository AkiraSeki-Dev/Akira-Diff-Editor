import { invoke } from "@tauri-apps/api/core";
import type { Repo } from "../store/useAppStore";

/**
 * Typed wrappers around the Tauri git commands.
 */

// Client ID of the registered GitHub OAuth app (see src-tauri/src/git.rs).
export const GITHUB_CLIENT_ID = "Ov23li323CnktACszXcJ";

export interface ChangedFile {
  indexStatus: string;
  worktreeStatus: string;
  path: string;
}

export interface RepoStatus {
  branch: string;
  ahead: number;
  behind: number;
  files: ChangedFile[];
}

export type DiffKind = "context" | "add" | "del" | "hunk" | "note";

export interface DiffLine {
  kind: DiffKind;
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface UpstreamDiff {
  added: number;
  removed: number;
  files: number;
}

export interface MergeStatus {
  inMerge: boolean;
  /** Unmerged (conflicted) paths. */
  conflicts: string[];
}

export interface Commit {
  hash: string;
  shortHash: string;
  message: string;
  author: string;
  date: string;
}

export interface CommitFile {
  /** 'A' | 'M' | 'D' | 'R' | 'C' … */
  status: string;
  path: string;
}

export interface TagInfo {
  name: string;
  /** Full commit hash the tag points at. */
  commit: string;
}

export interface BranchList {
  local: string[];
  /** Remote branches as `remote/name` (e.g. `origin/main`). */
  remote: string[];
}

export const git = {
  open: (path: string) => invoke<string>("repo_open", { path }),
  remoteUrl: (path: string) => invoke<string>("repo_remote_url", { repo: path }),
  deleteLocal: (path: string) => invoke<string>("repo_delete_local", { path }),
  status: (repo: string) => invoke<RepoStatus>("repo_status", { repo }),
  branches: (repo: string) => invoke<BranchList>("repo_branches", { repo }),
  checkout: (repo: string, branch: string) =>
    invoke<string>("repo_checkout", { repo, branch }),
  branchCreate: (repo: string, name: string) =>
    invoke<string>("repo_branch_create", { repo, name }),
  diffFile: (repo: string, path: string, staged: boolean, newFile: boolean) =>
    invoke<DiffLine[]>("repo_diff_file", { repo, path, staged, newFile }),
  /** Diff two arbitrary texts with git's engine (editor re-diff). */
  diffTexts: (oldText: string, newText: string) =>
    invoke<DiffLine[]>("diff_texts", { oldText, newText }),
  stage: (repo: string, path: string) =>
    invoke<void>("repo_stage", { repo, path }),
  /** Stage an exact file content (partial line-level commit). */
  stageContent: (repo: string, path: string, content: string) =>
    invoke<void>("repo_stage_content", { repo, path, content }),
  unstage: (repo: string, path: string) =>
    invoke<void>("repo_unstage", { repo, path }),
  discard: (repo: string, path: string) =>
    invoke<void>("repo_discard", { repo, path }),
  commit: (repo: string, message: string) =>
    invoke<string>("repo_commit", { repo, message }),
  push: (repo: string) => invoke<string>("repo_push", { repo }),
  pull: (repo: string) => invoke<string>("repo_pull", { repo }),
  fetch: (repo: string) => invoke<string>("repo_fetch", { repo }),
  mergeStatus: (repo: string) =>
    invoke<MergeStatus>("repo_merge_status", { repo }),
  /** Stages the file as resolved; returns conflict markers still present. */
  resolveConflict: (repo: string, path: string) =>
    invoke<number>("repo_resolve_conflict", { repo, path }),
  finishMerge: (repo: string) => invoke<string>("repo_finish_merge", { repo }),
  abortMerge: (repo: string) => invoke<string>("repo_abort_merge", { repo }),
  upstreamDiff: (repo: string) =>
    invoke<UpstreamDiff>("repo_upstream_diff", { repo }),
  amend: (repo: string, message: string) =>
    invoke<string>("repo_amend", { repo, message }),
  undoCommit: (repo: string) => invoke<string>("repo_undo_commit", { repo }),
  resetTo: (repo: string, sha: string, mode: "soft" | "mixed" | "hard") =>
    invoke<string>("repo_reset_to", { repo, sha, mode }),
  checkoutCommit: (repo: string, sha: string) =>
    invoke<string>("repo_checkout_commit", { repo, sha }),
  revertCommit: (repo: string, sha: string) =>
    invoke<string>("repo_revert_commit", { repo, sha }),
  branchFrom: (repo: string, name: string, sha: string) =>
    invoke<string>("repo_branch_from", { repo, name, sha }),
  tagCommit: (repo: string, name: string, sha: string) =>
    invoke<string>("repo_tag_commit", { repo, name, sha }),
  commitTags: (repo: string, sha: string) =>
    invoke<string[]>("repo_commit_tags", { repo, sha }),
  /** Commit a tag points at ("" when the tag doesn't exist). */
  tagTarget: (repo: string, name: string) =>
    invoke<string>("repo_tag_target", { repo, name }),
  /** Push a single tag to origin. */
  pushTag: (repo: string, name: string) =>
    invoke<string>("repo_push_tag", { repo, name }),
  /** All local tags with the commit each points at. */
  tags: (repo: string) => invoke<TagInfo[]>("repo_tags", { repo }),
  cherryPick: (repo: string, sha: string) =>
    invoke<string>("repo_cherry_pick", { repo, sha }),
  reorder: (repo: string, sha: string, dir: "up" | "down") =>
    invoke<string>("repo_reorder", { repo, sha, dir }),
  log: (repo: string, limit = 50) => invoke<Commit[]>("repo_log", { repo, limit }),
  commitFiles: (repo: string, hash: string) =>
    invoke<CommitFile[]>("repo_commit_files", { repo, hash }),
  commitFileDiff: (repo: string, hash: string, path: string) =>
    invoke<DiffLine[]>("repo_commit_file_diff", { repo, hash, path }),
  refFile: (repo: string, refspec: string, path: string) =>
    invoke<string>("repo_ref_file", { repo, refspec, path }),
  imageBytes: (repo: string, refspec: string, path: string) =>
    invoke<string | null>("repo_image_bytes", { repo, refspec, path }),
  revealInExplorer: (path: string) =>
    invoke<void>("reveal_in_explorer", { path }),
  openWithDefault: (path: string) =>
    invoke<void>("open_with_default", { path }),
  clone: (url: string, dest: string) =>
    invoke<string>("repo_clone", { url, dest }),
  readFile: (repo: string, path: string) =>
    invoke<string>("repo_read_file", { repo, path }),
  fileContent: (repo: string, path: string, source: string) =>
    invoke<string>("repo_file_content", { repo, path, source }),
  saveFile: (repo: string, path: string, contents: string) =>
    invoke<void>("repo_save_file", { repo, path, contents }),
  saveCredentials: (user: string, token: string) =>
    invoke<void>("git_save_credentials", { user, token }),
  removeCredentials: (user: string) =>
    invoke<void>("git_remove_credentials", { user }),
  oauthLogin: (clientId: string) =>
    invoke<string>("github_oauth_login", { clientId }),
  openUrl: (url: string) => invoke<void>("open_url", { url }),
  reposLoad: () => invoke<Repo[]>("repos_load"),
  reposSave: (repos: Repo[]) => invoke<void>("repos_save", { repos }),
};

/** App identity from the Tauri backend (IPC health check). */
export const appInfo = () =>
  invoke<{ name: string; version: string }>("app_info");
