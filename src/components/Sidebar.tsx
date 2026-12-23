import { useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import wordmark from "../assets/akira-logo.png";
import {
  useAppStore,
  displayAlias,
  baseName,
  type Repo,
} from "../store/useAppStore";
import { git } from "../lib/git";
import { svn } from "../lib/svn";

export default function Sidebar() {
  const repos = useAppStore((s) => s.repos);
  const activeRepoId = useAppStore((s) => s.activeRepoId);
  const selectRepo = useAppStore((s) => s.selectRepo);
  const addRepo = useAppStore((s) => s.addRepo);
  const openAliasDialog = useAppStore((s) => s.openAliasDialog);
  const setCloneDialogOpen = useAppStore((s) => s.setCloneDialogOpen);
  const showToast = useAppStore((s) => s.showToast);
  const [ctxRepo, setCtxRepo] = useState<{
    x: number;
    y: number;
    repo: Repo;
  } | null>(null);

  // Close the repo context menu on any click / Escape / blur.
  useEffect(() => {
    if (!ctxRepo) return;
    const close = () => setCtxRepo(null);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", close);
    };
  }, [ctxRepo]);

  const openRepoCtxMenu = (e: React.MouseEvent, repo: Repo) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxRepo({
      x: Math.min(e.clientX, window.innerWidth - 190),
      y: Math.min(e.clientY, window.innerHeight - 40),
      repo,
    });
  };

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
    <aside className="sidebar">
      <div className="sidebar-brand">
        <img src={wordmark} alt="AKIRA" className="brand-wordmark" />
        <span className="brand-tag">GITHUB DESKTOP</span>
      </div>

      <div className="sidebar-section">
        <div className="sidebar-section-label">Repositories</div>
        <div className="repo-list">
          {repos.length === 0 ? (
            <div className="repo-empty">
              No repositories yet. Open or clone one to get started.
            </div>
          ) : (
            repos.map((repo) => (
              <div
                key={repo.id}
                className={`repo-item ${repo.id === activeRepoId ? "active" : ""}`}
                onClick={() => selectRepo(repo.id)}
                onContextMenu={(e) => openRepoCtxMenu(e, repo)}
              >
                <span className="repo-item-label">{displayAlias(repo)}</span>
                <button
                  className="repo-item-more"
                  title="Display name / remove"
                  onClick={(e) => {
                    e.stopPropagation();
                    openAliasDialog(repo.id);
                  }}
                >
                  …
                </button>
              </div>
            ))
          )}
        </div>
        <div className="repo-actions">
          <button className="btn btn-ghost" onClick={openRepo}>
            Open repo…
          </button>
          <button
            className="btn btn-ghost"
            onClick={() => setCloneDialogOpen(true)}
          >
            Clone…
          </button>
        </div>
      </div>

      <SidebarFooter />

      {ctxRepo && (
        <div
          className="ctx-menu"
          style={{ top: ctxRepo.y, left: ctxRepo.x }}
        >
          <button
            className="ctx-menu-item"
            onClick={() => {
              const repo = ctxRepo.repo;
              setCtxRepo(null);
              git
                .revealInExplorer(repo.path)
                .catch((e) => showToast(`Could not open folder: ${String(e)}`));
            }}
          >
            Open in File Explorer
          </button>
        </div>
      )}
    </aside>
  );
}

function SidebarFooter() {
  const accounts = useAppStore((s) => s.accounts);
  const activeAccountId = useAppStore((s) => s.activeAccountId);
  const openSettings = useAppStore((s) => s.openSettings);
  const active = accounts.find((a) => a.id === activeAccountId) ?? null;

  return (
    <div className="sidebar-footer">
      <button
        className={`account-chip ${active ? "" : "signed-out"}`}
        onClick={() => openSettings("account")}
        title={active ? `Signed in as @${active.login}` : "Sign in to GitHub"}
      >
        {active ? (
          <>
            <img src={active.avatarUrl} alt="" className="account-avatar-sm" />
            <span className="account-chip-label">@{active.login}</span>
          </>
        ) : (
          <span className="account-chip-label">Sign in to GitHub</span>
        )}
      </button>
      <button
        className="icon-btn settings-gear"
        onClick={() => openSettings("theme")}
        title="Theme settings"
      >
        ⚙
      </button>
    </div>
  );
}
