import { useCallback, useEffect, useState } from "react";
import type { Repo } from "../store/useAppStore";
import { useAppStore } from "../store/useAppStore";
import { git, type UpstreamDiff, type RepoStatus } from "../lib/git";
import { svn } from "../lib/svn";
import ChangesView from "./ChangesView";
import HistoryView from "./HistoryView";
import DiffViewer from "./DiffViewer";

function timeAgo(t: number): string {
  const m = Math.floor((Date.now() - t) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  return new Date(t).toLocaleString();
}

export default function RepoView({ repo }: { repo: Repo }) {
  const status = useAppStore((s) => s.status);
  const setStatus = useAppStore((s) => s.setStatus);
  const setStatusError = useAppStore((s) => s.setStatusError);
  const merge = useAppStore((s) => s.merge);
  const setMerge = useAppStore((s) => s.setMerge);
  const refreshNonce = useAppStore((s) => s.refreshNonce);
  const selectedFile = useAppStore((s) => s.selectedFile);
  const historyCommit = useAppStore((s) => s.historyCommit);
  const historyFile = useAppStore((s) => s.historyFile);
  const activeTab = useAppStore((s) => s.activeTab);
  const setTab = useAppStore((s) => s.setTab);
  const showToast = useAppStore((s) => s.showToast);
  const updateRepo = useAppStore((s) => s.updateRepo);
  const setBusy = useAppStore((s) => s.setBusy);
  const busy = useAppStore((s) => s.busy);

  const [branches, setBranches] = useState<string[]>([]);
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [newBranch, setNewBranch] = useState("");
  const [lastSynced, setLastSynced] = useState<number | null>(null);
  const [upstreamDiff, setUpstreamDiff] = useState<UpstreamDiff | null>(null);
  // SVN update checklist (top-level folders, one layer).
  const [svnMenuOpen, setSvnMenuOpen] = useState(false);
  const [svnFolders, setSvnFolders] = useState<string[] | null>(null);
  const [svnChecked, setSvnChecked] = useState<Set<string>>(new Set());

  // Folder list is per-repo — reset on switch.
  useEffect(() => {
    setSvnMenuOpen(false);
    setSvnFolders(null);
    setSvnChecked(new Set());
  }, [repo.id]);

  const isSvn = repo.kind === "svn";

  const refresh = useCallback(async () => {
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
      setStatus(st);
      setStatusError(null);
      // Git: track any in-progress merge, and if the remote is ahead,
      // work out what a pull would bring in. SVN has no upstream — skip.
      if (isSvn) {
        setMerge(null);
        setUpstreamDiff(null);
      } else {
        setMerge(await git.mergeStatus(repo.path).catch(() => null));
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

  const openBranchMenu = async () => {
    if (!branchMenuOpen) {
      try {
        setBranches(await git.branches(repo.path));
      } catch (e) {
        showToast(`Could not list branches: ${String(e)}`);
      }
    }
    setBranchMenuOpen((v) => !v);
  };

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
        setTab("changes");
        showToast("Merging — finish or abort it in Changes");
      } else {
        showToast("Pulled");
      }
      await refresh();
    } catch (e) {
      showToast(`Pull failed: ${String(e)}`);
    } finally {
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

  // SVN update: only the checked top-level folders, so you can pull
  // assets/prefabs without touching scripts etc.
  const openSvnMenu = async () => {
    if (!svnMenuOpen && svnFolders === null) {
      try {
        const fs = await svn.folders(repo.path);
        setSvnFolders(fs);
        setSvnChecked(new Set(fs)); // default: update everything
      } catch (e) {
        showToast(`Could not list folders: ${String(e)}`);
      }
    }
    setSvnMenuOpen((v) => !v);
  };

  const toggleSvnFolder = (f: string) =>
    setSvnChecked((prev) => {
      const next = new Set(prev);
      if (next.has(f)) next.delete(f);
      else next.add(f);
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

  return (
    <div className="repo-view">
      <div className="repo-header">
        {isSvn ? (
          <div className="repo-header-left">
            <button className="header-btn" disabled title="SVN working copy">
              <span className="hb-icon">S</span>
              <span className="hb-text">
                <span className="hb-weak">SVN working copy</span>
                <span className="hb-strong">{status?.branch ?? "…"}</span>
              </span>
            </button>
            <span className="header-divider" />
            <div className="branch-menu">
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
                      : `Last updated ${timeAgo(lastSynced)}`}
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
                      onClick={() => setSvnChecked(new Set(svnFolders))}
                    >
                      All
                    </button>
                    <button
                      className="btn btn-ghost btn-sm"
                      onClick={() => setSvnChecked(new Set())}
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
          <div className="branch-menu">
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
                {branches.map((b) => (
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
          <button
            className="header-btn"
            onClick={doFetch}
            disabled={busy !== null}
            title={
              lastSynced === null
                ? "Fetch from origin"
                : `Fetch from origin (last fetched ${timeAgo(lastSynced)})`
            }
          >
            <span className="hb-icon">⟳</span>
            <span className="hb-text">
              <span className="hb-strong">Fetch origin</span>
              <span className="hb-weak">
                {lastSynced === null
                  ? "Not fetched yet"
                  : `Last fetched ${timeAgo(lastSynced)}`}
              </span>
            </span>
          </button>
          <button
            className="header-btn"
            onClick={doPull}
            disabled={
              busy !== null ||
              (status?.behind ?? 0) === 0 ||
              (merge?.inMerge ?? false)
            }
            title={
              upstreamDiff
                ? `Pull from origin (${upstreamDiff.files} file${
                    upstreamDiff.files === 1 ? "" : "s"
                  } changed)`
                : "Pull from origin"
            }
          >
            <span className="hb-icon">↓</span>
            <span className="hb-text">
              <span className="hb-strong">Pull origin</span>
              <span className="hb-weak">
                {status && status.behind > 0
                  ? `${status.behind} behind`
                  : "Up to date"}
              </span>
            </span>
          </button>
          <button
            className="header-btn"
            onClick={doPush}
            disabled={busy !== null || (status?.ahead ?? 0) === 0}
            title="Push local commits to origin"
          >
            <span className="hb-icon">↑</span>
            <span className="hb-text">
              <span className="hb-strong">Push origin</span>
              <span className="hb-weak">
                {status && status.ahead > 0
                  ? `${status.ahead} ahead`
                  : "Up to date"}
              </span>
            </span>
          </button>
        </div>
        )}

        <div className="tabs">
          <button
            className={`tab ${activeTab === "changes" ? "active" : ""}`}
            onClick={() => setTab("changes")}
          >
            Changes
          </button>
          <button
            className={`tab ${activeTab === "history" ? "active" : ""}`}
            onClick={() => setTab("history")}
          >
            History
          </button>
        </div>

      </div>

      <div className="repo-body">
        <div className="repo-left">
          {activeTab === "changes" ? (
            <ChangesView repo={repo} onRefresh={refresh} />
          ) : (
            <HistoryView repo={repo} />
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
                commit={{ hash: historyCommit.hash }}
              />
            ) : (
              <div className="diff-placeholder">
                {historyCommit
                  ? "No files changed in this commit"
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
    </div>
  );
}
