import { invoke } from "@tauri-apps/api/core";
import type { RepoStatus, DiffLine, Commit, CommitFile } from "./git";

export interface SvnUpdateResult {
  target: string;
  ok: boolean;
  error: string;
}

/**
 * Typed wrappers around the Tauri SVN commands.
 * Reuses the git status/diff/commit shapes so the UI code stays shared.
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
  /** Top-level subfolders of the working copy (1 layer). */
  folders: (repo: string) => invoke<string[]>("svn_wc_folders", { repo }),
  /** Update the given top-level folders; "" = whole working copy. */
  update: (repo: string, targets: string[]) =>
    invoke<SvnUpdateResult[]>("svn_update", { repo, targets }),
  /** Move the whole working copy to a revision (svn update -r).
      Returns the working copy's new revision. */
  checkoutRev: (repo: string, rev: string) =>
    invoke<string>("svn_checkout_rev", { repo, rev }),
  /** Discard local changes (revert, or delete for unversioned). */
  revert: (repo: string, path: string) =>
    invoke<void>("svn_revert", { repo, path }),
  /** Commit the given paths in one message; unversioned paths are
      `svn add`ed first. Returns the committed revision, or "" if svn
      didn't report one. */
  commit: (repo: string, paths: string[], message: string) =>
    invoke<string>("svn_commit", { repo, paths, message }),
  log: (repo: string, limit = 50) =>
    invoke<Commit[]>("svn_log", { repo, limit }),
  /** Open a TortoiseSVN dialog for a repo or file: log, commit, update,
      cleanup, repostatus, repobrowser, revisiongraph, diff, blame,
      revert, lock, unlock. */
  tortoise: (command: string, path: string) =>
    invoke<void>("svn_tortoise", { command, path }),
  revisionFiles: (repo: string, rev: string) =>
    invoke<CommitFile[]>("svn_revision_files", { repo, rev }),
  revisionFileDiff: (repo: string, rev: string, path: string) =>
    invoke<DiffLine[]>("svn_revision_file_diff", { repo, rev, path }),
  revisionFileContent: (repo: string, rev: string, path: string) =>
    invoke<string>("svn_revision_file_content", { repo, rev, path }),
  /** svn cleanup — releases locks, finishes interrupted operations. */
  cleanup: (repo: string) => invoke<void>("svn_cleanup", { repo }),
  /** Revert the whole working copy (unversioned files left in place). */
  revertAll: (repo: string) => invoke<void>("svn_revert_all", { repo }),
  /** Resolve all conflicted items with --accept working; returns count. */
  resolveAll: (repo: string) => invoke<number>("svn_resolve_all", { repo }),
  /** The working copy's repository URL. */
  repoUrl: (repo: string) => invoke<string>("svn_repo_url", { repo }),
  /** Lock / unlock one item; returns svn's summary text. */
  lock: (repo: string, path: string) =>
    invoke<string>("svn_lock", { repo, path }),
  unlock: (repo: string, path: string) =>
    invoke<string>("svn_unlock", { repo, path }),
  /** Clean export (no .svn) of the working copy to a folder. */
  export: (repo: string, dest: string) =>
    invoke<void>("svn_export", { repo, dest }),
  /** Working-copy diff → .patch file. */
  createPatch: (repo: string, dest: string) =>
    invoke<void>("svn_create_patch", { repo, dest }),
  /** Apply a patch file (svn merge); local until committed. */
  applyPatch: (repo: string, file: string) =>
    invoke<void>("svn_apply_patch", { repo, file }),
  /** Point the WC at a new repository location. */
  relocate: (repo: string, from: string, to: string) =>
    invoke<void>("svn_relocate", { repo, from, to }),
  /** Branch/tag from the WC's location into ^/branches|tags/<name>. */
  branch: (repo: string, kind: string, name: string, message: string) =>
    invoke<string>("svn_branch", { repo, kind, name, message }),
};
