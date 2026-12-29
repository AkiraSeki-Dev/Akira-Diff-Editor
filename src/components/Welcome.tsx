import { open as openDialog } from "@tauri-apps/plugin-dialog";
import wordmark from "../assets/akira-logo.png";
import { useAppStore, baseName, type Repo } from "../store/useAppStore";
import { appInfo, git } from "../lib/git";
import { svn } from "../lib/svn";
import { useEffect, useState } from "react";

const PULL_STATUS_LABEL: Record<string, string> = {
  queued: "queued",
  pulling: "pulling…",
  done: "pulled",
  conflicts: "conflicts",
  failed: "failed",
};

export default function Welcome() {
  const showToast = useAppStore((s) => s.showToast);
  const addRepo = useAppStore((s) => s.addRepo);
  const selectRepo = useAppStore((s) => s.selectRepo);
  const setCloneDialogOpen = useAppStore((s) => s.setCloneDialogOpen);
  const pullQueue = useAppStore((s) => s.pullQueue);
  const setPullQueue = useAppStore((s) => s.setPullQueue);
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

        {pullQueue.length > 0 && (
          <div className="pull-queue">
            <div className="pull-queue-head">
              <span>
                Pulling{" "}
                {pullQueue.filter(
                  (i) => i.status === "pulling" || i.status === "queued"
                ).length}{" "}
                of {pullQueue.length}
              </span>
              <button
                className="pull-queue-dismiss"
                title="Dismiss"
                onClick={() => setPullQueue([])}
              >
                ×
              </button>
            </div>
            <div className="pull-queue-list">
              {pullQueue.map((it) => (
                <div key={it.id} className="pull-queue-row">
                  <span className={`pq-icon ${it.status}`}>
                    {it.status === "pulling" ? (
                      <span className="pq-spin" />
                    ) : it.status === "queued" ? (
                      <span className="pq-dot" />
                    ) : (
                      {
                        done: "✓",
                        conflicts: "!",
                        failed: "✕",
                      }[it.status]
                    )}
                  </span>
                  <span className="pull-queue-name">{it.name}</span>
                  <span className="pull-queue-status">
                    {PULL_STATUS_LABEL[it.status]}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {info && (
          <div className="welcome-meta">
            {info.name} v{info.version} · IPC connected
          </div>
        )}
      </div>
    </div>
  );
}
