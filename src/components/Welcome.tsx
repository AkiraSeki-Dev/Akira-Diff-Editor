import { open as openDialog } from "@tauri-apps/plugin-dialog";
import wordmark from "../assets/akira-logo.png";
import { useAppStore, baseName, type Repo } from "../store/useAppStore";
import { appInfo, git } from "../lib/git";
import { svn } from "../lib/svn";
import { useEffect, useState } from "react";

export default function Welcome() {
  const showToast = useAppStore((s) => s.showToast);
  const addRepo = useAppStore((s) => s.addRepo);
  const selectRepo = useAppStore((s) => s.selectRepo);
  const setCloneDialogOpen = useAppStore((s) => s.setCloneDialogOpen);
  // Shared with RepoView: pick a tab here and the opened repo starts on it.
  const activeTab = useAppStore((s) => s.activeTab);
  const setTab = useAppStore((s) => s.setTab);
  const [info, setInfo] = useState<{ name: string; version: string } | null>(
    null
  );

  useEffect(() => {
    appInfo()
      .then(setInfo)
      .catch(() => setInfo(null));
  }, []);

  const openRepo = async () => {
    try {
      const picked = await openDialog({ directory: true, multiple: false });
      if (typeof picked !== "string") return;
      // Try git first, then SVN — the picker works for either.
      let top: string;
      let kind: "git" | "svn" = "git";
      try {
        top = await git.open(picked);
      } catch {
        top = await svn.open(picked);
        kind = "svn";
      }
      const repo: Repo = { id: top, name: baseName(top), path: top, kind };
      addRepo(repo);
      selectRepo(repo.id);
    } catch (e) {
      showToast(`Not a git or SVN working copy: ${String(e)}`);
    }
  };

  return (
    <div className="welcome-view">
      {/* Same tab row as the repo view, so the pick carries over. */}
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

      <div className="welcome">
        <img src={wordmark} alt="AKIRA" className="welcome-wordmark" />
        <div className="welcome-sub">GITHUB DESKTOP</div>

        <div className="welcome-actions">
          <button className="btn btn-primary" onClick={openRepo}>
            Open existing repository
          </button>
          <button
            className="btn btn-ghost"
            onClick={() => setCloneDialogOpen(true)}
          >
            Clone from URL
          </button>
        </div>

        {info && (
          <div className="welcome-meta">
            {info.name} v{info.version} · IPC connected
          </div>
        )}
      </div>
    </div>
  );
}
