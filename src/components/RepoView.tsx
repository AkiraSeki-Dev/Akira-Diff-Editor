import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Repo } from "../store/useAppStore";
import { useAppStore } from "../store/useAppStore";
import { git, type UpstreamDiff, type RepoStatus } from "../lib/git";
import { svn } from "../lib/svn";
import { formatTimestamp, type FormattingPrefs } from "../lib/format";
import { startColResize } from "../lib/resize";
import ChangesView from "./ChangesView";
import HistoryView from "./HistoryView";
import DiffViewer from "./DiffViewer";

// Folders the user unticked per SVN repo (localStorage, survives restarts).
// New folders default to checked; only unticks are remembered.
const LS_SVN_UNCHECKED = "akira:svnUnchecked";
function loadSvnUnchecked(): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(LS_SVN_UNCHECKED);
    const v = raw ? JSON.parse(raw) : {};
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}
function saveSvnUnchecked(
  repoPath: string,
  folders: string[],
  checked: Set<string>
): void {
  const v = loadSvnUnchecked();
  v[repoPath] = folders.filter((f) => !checked.has(f));
  localStorage.setItem(LS_SVN_UNCHECKED, JSON.stringify(v));
}

// Sync timestamps honour the user's Formatting prefs (Settings →
// Appearance): relative ("3 hours ago") or an absolute date/time in the
// chosen formats.
function timeAgo(t: number, p: FormattingPrefs): string {
  return formatTimestamp(t, p);
}

export default function RepoView({ repo }: { repo: Repo }) {
  const status = useAppStore((s) => s.status);
  const setStatus = useAppStore((s) => s.setStatus);
  const setStatusError = useAppStore((s) => s.setStatusError);
  const formatting = useAppStore((s) => s.formatting);
  const merge = useAppStore((s) => s.merge);
  const setMerge = useAppStore((s) => s.setMerge);
  const refreshNonce = useAppStore((s) => s.refreshNonce);
  const selectedFile = useAppStore((s) => s.selectedFile);
  const historyCommit = useAppStore((s) => s.historyCommit);
  const historyFiles = useAppStore((s) => s.historyFiles);
  const historyFile = useAppStore((s) => s.historyFile);
  const activeTab = useAppStore((s) => s.activeTab);
  const setTab = useAppStore((s) => s.setTab);
  const leftWidth = useAppStore((s) => s.leftWidth);
  const setLeftWidth = useAppStore((s) => s.setLeftWidth);
  const histListWidth = useAppStore((s) => s.histListWidth);
  const showToast = useAppStore((s) => s.showToast);
  const updateRepo = useAppStore((s) => s.updateRepo);
  const setBusy = useAppStore((s) => s.setBusy);
  const busy = useAppStore((s) => s.busy);
  const gitProgress = useAppStore((s) => s.gitProgress);
  const setGitProgress = useAppStore((s) => s.setGitProgress);

  const [branches, setBranches] = useState<{
    local: string[];
    remote: string[];
  }>({ local: [], remote: [] });
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [newBranch, setNewBranch] = useState("");
  const [lastSynced, setLastSynced] = useState<number | null>(null);
  const [upstreamDiff, setUpstreamDiff] = useState<UpstreamDiff | null>(null);
  // SVN update checklist (top-level folders, one layer).
  const [svnMenuOpen, setSvnMenuOpen] = useState(false);
  const [svnFolders, setSvnFolders] = useState<string[] | null>(null);
  const [svnChecked, setSvnChecked] = useState<Set<string>>(new Set());
  // Header popovers close when you click anywhere outside them.
  const svnMenuRef = useRef<HTMLDivElement>(null);
  const branchMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!svnMenuOpen && !branchMenuOpen) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (
        svnMenuOpen &&
        svnMenuRef.current &&
        !svnMenuRef.current.contains(t)
      ) {
        setSvnMenuOpen(false);
      }
      if (
        branchMenuOpen &&
        branchMenuRef.current &&
        !branchMenuRef.current.contains(t)
      ) {
        setBranchMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [svnMenuOpen, branchMenuOpen]);

  // Fetch/Pull/Push dropdown (only shown when ahead or behind).
  const [syncMenuOpen, setSyncMenuOpen] = useState(false);

  // Folder list is per-repo — reset on switch.
  useEffect(() => {
    setSvnMenuOpen(false);
    setSvnFolders(null);
    setSvnChecked(new Set());
    setSyncMenuOpen(false);
  }, [repo.id]);

  // Close the sync dropdown on any outside click / Escape.
  useEffect(() => {
    if (!syncMenuOpen) return;
    const close = () => setSyncMenuOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [syncMenuOpen]);

  const isSvn = repo.kind === "svn";

  const refresh = useCallback(async () => {
    // SVN status can be slow; if the user switches repos before it returns,
    // the stale result must not overwrite the new repo's view.
    const isCurrent = () => useAppStore.getState().activeRepoId === repo.id;
    try {
      let st: RepoStatus;
      try {
        st = isSvn ? await svn.status(repo.path) : await git.status(repo.path);
      } catch (e) {
        // A saved repo may predate the SVN flag — if git says "not a git
        // repository" but SVN reads it fine, re-tag it and move on.
        const msg = String(e);
        if (!isSvn && msg.includes("not a git repository")) {
          try {
            const svnSt = await svn.status(repo.path);
            if (!isCurrent()) return;
            updateRepo(repo.id, { kind: "svn" });
            showToast("This folder is an SVN working copy — saved as SVN");
            st = svnSt;
          } catch {
            throw e;
          }
        } else {
          throw e;
        }
      }
      if (!isCurrent()) return;
      setStatus(st);
      setStatusError(null);
      useAppStore.getState().setRepoDirty(repo.id, st.files.length > 0);
      // Git: track any in-progress merge, and if the remote is ahead,
      // work out what a pull would bring in. SVN has no upstream — skip.
      if (isSvn) {
        setMerge(null);
        setUpstreamDiff(null);
      } else {
        const m = await git.mergeStatus(repo.path).catch(() => null);
        if (!isCurrent()) return;
        setMerge(m);
        if (st.behind > 0) {
          try {
            setUpstreamDiff(await git.upstreamDiff(repo.path));
          } catch {
            setUpstreamDiff(null);
          }
        } else {
          setUpstreamDiff(null);
        }
      }
    } catch (e) {
      if (!isCurrent()) return;
      setStatusError(String(e));
    }
  }, [
    repo.path,
    repo.id,
    isSvn,
    setStatus,
    setStatusError,
    updateRepo,
    showToast,
  ]);

  // Re-fetch on repo change AND on re-selecting the same repo (the nonce
  // bumps on every sidebar click, and selectRepo nulls the status).
  useEffect(() => {
    refresh();
  }, [refresh, refreshNonce]);

  // Switching repos: drop cached SVN folder state so the next open
  // re-lists and re-applies the persisted unticks for THAT repo.
  useEffect(() => {
    setSvnMenuOpen(false);
    setSvnFolders(null);
    setSvnChecked(new Set());
  }, [repo.path]);

  const openBranchMenu = async () => {
    if (!branchMenuOpen) {
      try {
        // Tolerate the old flat-string response while a dev build's Rust
        // side is still catching up after a rebuild.
        const list = await git.branches(repo.path);
        setBranches(
          Array.isArray(list)
            ? { local: list, remote: [] }
            : { local: list.local, remote: list.remote }
        );
      } catch (e) {
        showToast(`Could not list branches: ${String(e)}`);
      }
    }
    setBranchMenuOpen((v) => !v);
  };

  /** `origin/foo` → `foo`; git then creates the local tracking branch. */
  const checkoutRemote = (b: string) =>
    checkout(b.includes("/") ? b.split("/").slice(1).join("/") : b);

  const checkout = async (b: string) => {
    setBusy(`Switching to ${b}…`);
    try {
      await git.checkout(repo.path, b);
      setBranchMenuOpen(false);
      showToast(`On ${b}`);
      await refresh();
    } catch (e) {
      showToast(`Checkout failed: ${String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const createBranch = async () => {
    const name = newBranch.trim();
    if (!name) return;
    setBusy(`Creating ${name}…`);
    try {
      await git.branchCreate(repo.path, name);
      setNewBranch("");
      setBranchMenuOpen(false);
      showToast(`On new branch ${name}`);
      await refresh();
    } catch (e) {
      showToast(`Branch create failed: ${String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  // Fetch only — if new remote commits appear, the button becomes "Pull".
  const doFetch = async () => {
    setBusy("Fetching…");
    try {
      await git.fetch(repo.path);
      setLastSynced(Date.now());
      await refresh();
    } catch (e) {
      showToast(`Fetch failed: ${String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  // Pull may fail because of conflicts — that is expected, not an error:
  // the merge is then in progress and the Changes tab shows what's wrong.
  const doPull = async () => {
    setBusy("Pulling…");
    setGitProgress({ phase: "pull", line: "Fetching from origin…" });
    try {
      await git.pull(repo.path).catch(() => null);
      const ms = await git.mergeStatus(repo.path);
      setMerge(ms);
      setUpstreamDiff(null);
      setLastSynced(Date.now());
      if (ms.inMerge && ms.conflicts.length > 0) {
        setTab("changes");
        showToast(
          `Pull finished with ${ms.conflicts.length} conflict${
            ms.conflicts.length === 1 ? "" : "s"
          } — resolve them in Changes`
        );
      } else if (ms.inMerge) {
        showToast("Pulled — a merge is in progress; your next commit finishes it");
      } else {
        showToast("Pulled");
      }
      await refresh();
    } catch (e) {
      showToast(`Pull failed: ${String(e)}`);
    } finally {
      setGitProgress(null);
      setBusy(null);
    }
  };

  // Push is separate from commit on purpose — batch several commits,
  // then push once so the remote (and Discord) sees one batch.
  const doPush = async () => {
    setBusy("Pushing…");
    try {
      await git.push(repo.path);
      showToast("Pushed to origin");
      await refresh();
    } catch (e) {
      showToast(`Push failed: ${String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  // Ahead AND behind — pull first; if it lands clean, push right after.
  // A conflicted pull stops the sequence so the merge can be resolved.
  const doPullAndPush = async () => {
    setBusy("Pulling…");
    setGitProgress({ phase: "pull", line: "Fetching from origin…" });
    try {
      await git.pull(repo.path).catch(() => null);
      const ms = await git.mergeStatus(repo.path);
      setMerge(ms);
      setLastSynced(Date.now());
      if (ms.inMerge && ms.conflicts.length > 0) {
        setTab("changes");
        showToast(
          `Pull finished with ${ms.conflicts.length} conflict${
            ms.conflicts.length === 1 ? "" : "s"
          } — resolve them in Changes`
        );
        await refresh();
        return;
      }
      if (ms.inMerge)
        showToast("Note: a merge is in progress — your next commit finishes it");
      setUpstreamDiff(null);
      setBusy("Pushing…");
      await git.push(repo.path);
      showToast("Pulled & pushed");
      await refresh();
    } catch (e) {
      showToast(`Pull & push failed: ${String(e)}`);
    } finally {
      setGitProgress(null);
      setBusy(null);
    }
  };

  // SVN update: only the checked top-level folders, so you can pull
  // assets/prefabs without touching scripts etc.
  const openSvnMenu = async () => {
    if (!svnMenuOpen && svnFolders === null) {
      try {
        const fs = await svn.folders(repo.path);
        setSvnFolders(fs);
        // Remembered unticks for this repo; everything else checked.
        const unchecked = loadSvnUnchecked()[repo.path] ?? [];
        setSvnChecked(new Set(fs.filter((f) => !unchecked.includes(f))));
      } catch (e) {
        showToast(`Could not list folders: ${String(e)}`);
      }
    }
    setSvnMenuOpen((v) => !v);
  };

  const applySvnChecked = (next: Set<string>) => {
    setSvnChecked(next);
    if (svnFolders) saveSvnUnchecked(repo.path, svnFolders, next);
  };

  const toggleSvnFolder = (f: string) =>
    setSvnChecked((prev) => {
      const next = new Set(prev);
      if (next.has(f)) next.delete(f);
      else next.add(f);
      if (svnFolders) saveSvnUnchecked(repo.path, svnFolders, next);
      return next;
    });

  const doSvnUpdateChecked = async () => {
    const targets = (svnFolders ?? []).filter((f) => svnChecked.has(f));
    if (targets.length === 0) {
      showToast("Check at least one folder to update");
      return;
    }
    setBusy(
      `Updating ${targets.length} folder${targets.length === 1 ? "" : "s"}…`
    );
    try {
      const results = await svn.update(repo.path, targets);
      const failed = results.filter((r) => !r.ok);
      setLastSynced(Date.now());
      setSvnMenuOpen(false);
      if (failed.length > 0) {
        showToast(
          `Updated ${results.length - failed.length}/${results.length} — ${
            failed[0].error
          }`
        );
      } else {
        showToast(
          `Updated ${targets.length} folder${targets.length === 1 ? "" : "s"}`
        );
      }
      await refresh();
    } catch (e) {
      showToast(`Update failed: ${String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  // The smart sync button, GitHub Desktop style: its label follows the
  // branch state — Fetch (even) / Pull Commits (behind) / Push origin
  // (ahead) / Pull and Push (both). The caret opens a dropdown with the
  // individual actions.
  const ahead = status?.ahead ?? 0;
  const behind = status?.behind ?? 0;
  // Only real conflicts block syncing. A merge with 0 conflicts is just
  // waiting on a commit — the next normal commit completes it.
  const merging =
    (merge?.inMerge ?? false) && (merge?.conflicts.length ?? 0) > 0;
  const syncLabel =
    ahead > 0 && behind > 0
      ? "Pull and Push"
      : ahead > 0
        ? "Push origin"
        : behind > 0
          ? "Pull Commits"
          : "Fetch origin";
  const syncIcon =
    ahead > 0 && behind > 0
      ? "↕"
      : ahead > 0
        ? "↑"
        : behind > 0
          ? "↓"
          : "⟳";
  const syncAction =
    ahead > 0 && behind > 0
      ? doPullAndPush
      : ahead > 0
        ? doPush
        : behind > 0
          ? doPull
          : doFetch;
  const syncTitle = merging
    ? "A merge is in progress — resolve the conflicts in Changes"
    : ahead > 0 && behind > 0
      ? "Pull the fetched commits, then push yours"
      : ahead > 0
        ? "Publish local commits to origin"
        : behind > 0
          ? upstreamDiff
            ? `Pull from origin (${upstreamDiff.files} file${
                upstreamDiff.files === 1 ? "" : "s"
              } changed)`
            : "Merge the fetched commits into this branch"
          : lastSynced === null
            ? "Fetch from origin"
            : `Fetch from origin (last fetched ${timeAgo(lastSynced, formatting)})`;
  // Live pull percentage, e.g. "Receiving objects: 52% (…)" → 52.
  const pullPct =
    gitProgress?.phase === "pull"
      ? (() => {
          const m = gitProgress.line.match(/(\d{1,3})\s*%/);
          return m ? parseInt(m[1], 10) : null;
        })()
      : undefined;
  const pullActive = gitProgress?.phase === "pull";
  const syncButton = (
    <div className="header-sync">
      <button
        className="header-btn"
        onClick={syncAction}
        disabled={busy !== null || merging}
        title={syncTitle}
      >
        {pullActive ? (
          <span className="hb-spin" />
        ) : (
          <span className="hb-icon">{syncIcon}</span>
        )}
        <span className="hb-text">
          <span className="hb-strong">
            {pullActive ? `Pulling${pullPct !== null ? ` ${pullPct}%` : "…"}` : syncLabel}
          </span>
          <span className="hb-weak">
            {pullActive
              ? gitProgress.line
              : lastSynced === null
                ? "Not fetched yet"
                : `Last fetched ${timeAgo(lastSynced, formatting)}`}
          </span>
        </span>
        {ahead > 0 && <span className="sync-pill">{ahead} ↑</span>}
        {behind > 0 && <span className="sync-pill">{behind} ↓</span>}
        {(ahead > 0 || behind > 0) && (
          <span
            className="hb-caret"
            title="More sync options"
            onClick={(e) => {
              e.stopPropagation();
              setSyncMenuOpen((v) => !v);
            }}
          >
            ▾
          </span>
        )}
      </button>
      {syncMenuOpen && (ahead > 0 || behind > 0) && (
        <div className="branch-popover sync-popover">
          <button
            className="sync-menu-item"
            onClick={() => {
              setSyncMenuOpen(false);
              doFetch();
            }}
          >
            <span className="sync-menu-icon">⟳</span>
            <span className="sync-menu-text">
              <span className="sync-menu-title">Fetch origin</span>
              <span className="sync-menu-desc">
                Fetch the latest changes from origin
              </span>
            </span>
          </button>
          {behind > 0 && (
            <button
              className="sync-menu-item"
              onClick={() => {
                setSyncMenuOpen(false);
                doPull();
              }}
            >
              <span className="sync-menu-icon">↓</span>
              <span className="sync-menu-text">
                <span className="sync-menu-title">Pull Commits</span>
                <span className="sync-menu-desc">
                  Merge {behind} fetched commit{behind === 1 ? "" : "s"} into
                  this branch
                </span>
              </span>
            </button>
          )}
          {ahead > 0 && (
            <button
              className="sync-menu-item"
              onClick={() => {
                setSyncMenuOpen(false);
                doPush();
              }}
            >
              <span className="sync-menu-icon">↑</span>
              <span className="sync-menu-text">
                <span className="sync-menu-title">Push origin</span>
                <span className="sync-menu-desc">
                  Publish {ahead} local commit{ahead === 1 ? "" : "s"} to
                  origin
                </span>
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  );

  // Stable object identity so DiffViewer's load effect doesn't re-run on
  // every re-render (e.g. divider drag) — it would refetch and flicker.
  const historyCommitRef = useMemo(
    () =>
      historyCommit
        ? { hash: historyCommit.hash }
        : undefined,
    [historyCommit?.hash]
  );

  const startLeftResize = (e: React.PointerEvent) => {
    // Parent is .repo-view; keep at least 420px for the diff pane.
    const view = e.currentTarget.parentElement;
    startColResize(e, {
      min: 260,
      max: (view?.clientWidth ?? 800) - 420,
      get: () => leftWidth,
      set: setLeftWidth,
    });
  };

  return (
    <div
      className="repo-view"
      style={
        {
          "--left-w": `${leftWidth}px`,
          // On .repo-view (inherited by .history) so the commits column
          // width survives without its own inline style.
          "--hist-list-w": `${histListWidth}px`,
        } as React.CSSProperties
      }
    >
      <div className="repo-header">
        {isSvn ? (
          <div className="repo-header-left">
            <div className="header-cell">
              <button className="header-btn" disabled title="SVN working copy">
                <span className="hb-icon">S</span>
                <span className="hb-text">
                  <span className="hb-weak">SVN working copy</span>
                  <span className="hb-strong">{status?.branch ?? "…"}</span>
                </span>
              </button>
            </div>
            <span className="header-divider" />
            <div className="branch-menu" ref={svnMenuRef}>
              <button
                className="header-btn"
                onClick={openSvnMenu}
                disabled={busy !== null}
                title="Choose which top-level folders to update"
              >
                <span className="hb-icon">↓</span>
                <span className="hb-text">
                  <span className="hb-strong">Update</span>
                  <span className="hb-weak">
                    {lastSynced === null
                      ? "svn update"
                      : `Last updated ${timeAgo(lastSynced, formatting)}`}
                  </span>
                </span>
                <span className="hb-caret">▾</span>
              </button>
              {svnMenuOpen && svnFolders && (
                <div className="branch-popover">
                  <div className="branch-popover-title">
                    Update folders · {svnChecked.size}/{svnFolders.length}
                  </div>
                  <div className="svn-folder-tools">
                    <button
                      className="btn btn-ghost btn-sm"
                      onClick={() => applySvnChecked(new Set(svnFolders))}
                    >
                      All
                    </button>
                    <button
                      className="btn btn-ghost btn-sm"
                      onClick={() => applySvnChecked(new Set())}
                    >
                      None
                    </button>
                  </div>
                  {svnFolders.map((f) => (
                    <label key={f} className="svn-folder-check">
                      <input
                        type="checkbox"
                        checked={svnChecked.has(f)}
                        onChange={() => toggleSvnFolder(f)}
                      />
                      <span>{f}</span>
                    </label>
                  ))}
                  <button
                    className="btn btn-primary btn-sm svn-folder-go"
                    onClick={doSvnUpdateChecked}
                    disabled={busy !== null}
                  >
                    {busy ? "Updating…" : "Update"}
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : (
        <div className="repo-header-left">
          <div className="branch-menu" ref={branchMenuRef}>
            <button className="header-btn" onClick={openBranchMenu}>
              <span className="hb-icon">⎇</span>
              <span className="hb-text">
                <span className="hb-weak">Current branch</span>
                <span className="hb-strong">{status?.branch ?? "…"}</span>
              </span>
              <span className="hb-caret">▾</span>
            </button>
            {branchMenuOpen && (
              <div className="branch-popover">
                <div className="branch-popover-title">Switch branch</div>
                {branches.local.map((b) => (
                  <button
                    key={b}
                    className={`branch-option ${
                      status?.branch === b ? "current" : ""
                    }`}
                    onClick={() => checkout(b)}
                  >
                    {b}
                    {status?.branch === b && (
                      <span className="branch-current-tag">✓</span>
                    )}
                  </button>
                ))}
                {branches.remote.length > 0 && (
                  <div className="branch-popover-title">Other branches</div>
                )}
                {branches.remote.map((b) => (
                  <button
                    key={b}
                    className={`branch-option ${
                      status?.branch === b.split("/").slice(1).join("/")
                        ? "current"
                        : ""
                    }`}
                    onClick={() => checkoutRemote(b)}
                  >
                    {b}
                    {status?.branch === b.split("/").slice(1).join("/") && (
                      <span className="branch-current-tag">✓</span>
                    )}
                  </button>
                ))}
                <div className="branch-create">
                  <input
                    className="text-input branch-create-input"
                    placeholder="New branch name"
                    value={newBranch}
                    onChange={(e) => setNewBranch(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && createBranch()}
                  />
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={createBranch}
                  >
                    Create
                  </button>
                </div>
              </div>
            )}
          </div>
          <span className="header-divider" />
          {syncButton}
        </div>
        )}

      </div>

      {/* Tab row under the header, framed like the header box: side
          borders + a divider between the two halves. */}
      <div className="tabs">
        <button
          className={`tab ${activeTab === "changes" ? "active" : ""}`}
          onClick={() => setTab("changes")}
        >
          Changes
        </button>
        <span className="tab-divider" />
        <button
          className={`tab ${activeTab === "history" ? "active" : ""}`}
          onClick={() => setTab("history")}
        >
          History
        </button>
      </div>

      <div className="repo-body">
        <div className="repo-left">
          {activeTab === "changes" ? (
            <ChangesView repo={repo} onRefresh={refresh} />
          ) : (
            <HistoryView repo={repo} onRefresh={refresh} />
          )}
        </div>
        <div className="repo-right">
          {activeTab === "history" ? (
            historyCommit && historyFile ? (
              <DiffViewer
                key={`${historyCommit.hash}:${historyFile}`}
                repo={repo}
                path={historyFile}
                onRefresh={refresh}
                commit={historyCommitRef}
              />
            ) : (
              <div className="diff-placeholder">
                {historyCommit
                  ? historyFiles === null
                    ? "Loading…"
                    : isSvn
                      ? "No files changed in this revision"
                      : "No files changed in this commit"
                  : "Select a commit to see its changes"}
              </div>
            )
          ) : selectedFile ? (
            <DiffViewer
              key={selectedFile}
              repo={repo}
              path={selectedFile}
              onRefresh={refresh}
            />
          ) : (
            <div className="diff-placeholder">
              Select a file on the left to see its diff
            </div>
          )}
        </div>
      </div>

      {/* Invisible full-height drag handle centred on the divider line. */}
      <div
        className="pane-resizer edge-resizer main-edge"
        title="Drag to resize"
        onPointerDown={startLeftResize}
      />
    </div>
  );
}
