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
import PromptDialog from "./PromptDialog";

// Collapsed sidebar groups (localStorage, survives restarts).
const LS_COLLAPSED = "akira:sbCollapsed";
function loadCollapsed(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(LS_COLLAPSED);
    const v = raw ? JSON.parse(raw) : {};
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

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
  const updateRepo = useAppStore((s) => s.updateRepo);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(
    loadCollapsed
  );
  // Repo waiting for a new-folder name (context menu → New folder…).
  const [newFolderFor, setNewFolderFor] = useState<Repo | null>(null);

  const toggleGroup = (name: string) =>
    setCollapsed((prev) => {
      const next = { ...prev, [name]: !prev[name] };
      localStorage.setItem(LS_COLLAPSED, JSON.stringify(next));
      return next;
    });

  // Slack-style groups: categories in first-seen order, unfiled repos
  // render on their own.
  const groups: { name: string; repos: Repo[] }[] = [];
  for (const r of repos) {
    if (!r.category) continue;
    let g = groups.find((x) => x.name === r.category);
    if (!g) {
      g = { name: r.category, repos: [] };
      groups.push(g);
    }
    g.repos.push(r);
  }
  const loose = repos.filter((r) => !r.category);

  const renderRepo = (repo: Repo, nested: boolean) => (
    <div
      key={repo.id}
      className={`repo-item${nested ? " nested" : ""} ${
        repo.id === activeRepoId ? "active" : ""
      }`}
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
  );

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
            <>
              {groups.map((g) => (
                <div key={g.name}>
                  <div
                    className="repo-group-header"
                    title="Collapse / expand"
                    onClick={() => toggleGroup(g.name)}
                  >
                    <span className="repo-group-icon">≡</span>
                    <span className="repo-group-name">{g.name}</span>
                    <span
                      className={`repo-group-caret${
                        collapsed[g.name] ? " collapsed" : ""
                      }`}
                    >
                      ▾
                    </span>
                  </div>
                  {!collapsed[g.name] &&
                    g.repos.map((repo) => renderRepo(repo, true))}
                </div>
              ))}
              {loose.map((repo) => renderRepo(repo, false))}
            </>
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
          <div className="ctx-menu-sep" />
          {groups
            .map((g) => g.name)
            .filter((n) => n !== ctxRepo.repo.category)
            .map((n) => (
              <button
                key={n}
                className="ctx-menu-item"
                onClick={() => {
                  updateRepo(ctxRepo.repo.id, { category: n });
                  setCtxRepo(null);
                }}
              >
                Move to {n}
              </button>
            ))}
          <button
            className="ctx-menu-item"
            onClick={() => {
              setNewFolderFor(ctxRepo.repo);
              setCtxRepo(null);
            }}
          >
            New folder…
          </button>
          {ctxRepo.repo.category && (
            <button
              className="ctx-menu-item"
              onClick={() => {
                updateRepo(ctxRepo.repo.id, { category: undefined });
                setCtxRepo(null);
              }}
            >
              Remove from folder
            </button>
          )}
        </div>
      )}

      {newFolderFor && (
        <PromptDialog
          title="New folder"
          message={`Put “${displayAlias(newFolderFor)}” into a new folder`}
          input={{
            placeholder: "Folder name (e.g. Arma4)",
            submitLabel: "Create",
            validate: (v: string) =>
              v.trim() ? null : "Folder name cannot be empty",
          }}
          onResolve={(name) => {
            updateRepo(newFolderFor.id, { category: name.trim() });
            setNewFolderFor(null);
          }}
          onClose={() => setNewFolderFor(null)}
        />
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
