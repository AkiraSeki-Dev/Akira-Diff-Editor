import { useCallback, useEffect, useState } from "react";
import type { Repo } from "../store/useAppStore";
import { useAppStore } from "../store/useAppStore";
import { git } from "../lib/git";
import ChangesView from "./ChangesView";
import HistoryView from "./HistoryView";
import DiffViewer from "./DiffViewer";

export default function RepoView({ repo }: { repo: Repo }) {
  const status = useAppStore((s) => s.status);
  const setStatus = useAppStore((s) => s.setStatus);
  const setStatusError = useAppStore((s) => s.setStatusError);
  const refreshNonce = useAppStore((s) => s.refreshNonce);
  const selectedFile = useAppStore((s) => s.selectedFile);
  const activeTab = useAppStore((s) => s.activeTab);
  const setTab = useAppStore((s) => s.setTab);
  const showToast = useAppStore((s) => s.showToast);
  const setBusy = useAppStore((s) => s.setBusy);

  const [branches, setBranches] = useState<string[]>([]);
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [newBranch, setNewBranch] = useState("");

  const refresh = useCallback(async () => {
    try {
      setStatus(await git.status(repo.path));
      setStatusError(null);
    } catch (e) {
      setStatusError(String(e));
    }
  }, [repo.path, setStatus, setStatusError]);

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

  const push = async () => {
    setBusy("Pushing…");
    try {
      await git.push(repo.path);
      showToast("Pushed");
      await refresh();
    } catch (e) {
      showToast(`Push failed: ${String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const pull = async () => {
    setBusy("Pulling…");
    try {
      await git.pull(repo.path);
      showToast("Pulled");
      await refresh();
    } catch (e) {
      showToast(`Pull failed: ${String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const aheadBehind =
    status && (status.ahead > 0 || status.behind > 0) ? (
      <span className="sync-label">
        {status.behind > 0 && `↓${status.behind} `}
        {status.ahead > 0 && `↑${status.ahead}`}
      </span>
    ) : null;

  return (
    <div className="repo-view">
      <div className="repo-header">
        <div className="repo-header-left">
          <div className="branch-menu">
            <button className="branch-chip" onClick={openBranchMenu}>
              <span className="branch-icon">⎇</span>
              {status?.branch ?? "…"}
              <span className="branch-caret">▾</span>
            </button>
            {aheadBehind}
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
        </div>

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

        <div className="repo-header-right">
          <div className="sync-buttons">
            <button className="btn btn-ghost btn-sm" onClick={pull}>
              Pull
            </button>
            <button className="btn btn-ghost btn-sm" onClick={push}>
              Push
            </button>
          </div>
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
          {selectedFile ? (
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
