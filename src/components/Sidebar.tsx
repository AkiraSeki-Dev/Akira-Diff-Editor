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

// Explicitly created folders (may be empty).
const LS_FOLDERS = "akira:sbFolders";
function loadFolders(): string[] {
  try {
    const raw = localStorage.getItem(LS_FOLDERS);
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function saveFolders(v: string[]): void {
  localStorage.setItem(LS_FOLDERS, JSON.stringify(v));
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
  const [namedFolders, setNamedFolders] = useState<string[]>(loadFolders);
  // Repo waiting for a new-folder name (context menu → New folder…).
  const [newFolderFor, setNewFolderFor] = useState<Repo | null>(null);
  // Right-click on the empty sidebar area.
  const [ctxEmpty, setCtxEmpty] = useState<{ x: number; y: number } | null>(
    null
  );
  // Right-click on a folder header (rename / delete).
  const [ctxGroup, setCtxGroup] = useState<{
    x: number;
    y: number;
    name: string;
  } | null>(null);
  const [renameFolder, setRenameFolder] = useState<string | null>(null);
  const [deleteFolder, setDeleteFolder] = useState<string | null>(null);
  const [newFolderOpen, setNewFolderOpen] = useState(false);

  const renameTo = (oldName: string, newName: string) => {
    const n = newName.trim();
    if (!n || n === oldName) return;
    setNamedFolders((prev) => {
      const next = prev.map((f) => (f === oldName ? n : f));
      saveFolders(next);
      return next;
    });
    for (const r of repos)
      if (r.category === oldName) updateRepo(r.id, { category: n });
  };

  const deleteNamed = (name: string) => {
    setNamedFolders((prev) => {
      const next = prev.filter((f) => f !== name);
      saveFolders(next);
      return next;
    });
    for (const r of repos)
      if (r.category === name) updateRepo(r.id, { category: undefined });
  };
  // Folder currently under a dragged repo ("" = the loose area).
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const toggleGroup = (name: string) =>
    setCollapsed((prev) => {
      const next = { ...prev, [name]: !prev[name] };
      localStorage.setItem(LS_COLLAPSED, JSON.stringify(next));
      return next;
    });

  const createFolder = (name: string) => {
    const n = name.trim();
    if (!n) return;
    if (!namedFolders.includes(n)) {
      const next = [...namedFolders, n];
      setNamedFolders(next);
      saveFolders(next);
    }
  };

  // Slack-style groups: named folders first (in creation order), then any
  // category only a repo references, then unfiled repos.
  const groupNames: string[] = [...namedFolders];
  for (const r of repos)
    if (r.category && !groupNames.includes(r.category))
      groupNames.push(r.category);
  const groups = groupNames.map((name) => ({
    name,
    repos: repos.filter((r) => r.category === name),
  }));
  const loose = repos.filter((r) => !r.category);

  const renderRepo = (repo: Repo, nested: boolean) => (
    <div
      key={repo.id}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", repo.id);
        e.dataTransfer.effectAllowed = "move";
      }}
      className={`repo-item${nested ? " nested" : ""} ${
        repo.id === activeRepoId ? "active" : ""
      }`}
      title="Click to open · drag onto a folder to file it"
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

  // Close the context menus on any click / Escape / blur.
  useEffect(() => {
    if (!ctxRepo && !ctxEmpty && !ctxGroup) return;
    const close = () => {
      setCtxRepo(null);
      setCtxEmpty(null);
      setCtxGroup(null);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", close);
    };
  }, [ctxRepo, ctxEmpty, ctxGroup]);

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
    <aside
      className="sidebar"
      // Fallback so the stop sign never shows anywhere in the sidebar:
      // group handlers claim specific targets first (stopPropagation).
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        if (dropTarget !== "") setDropTarget("");
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDropTarget(null);
        const id = e.dataTransfer.getData("text/plain");
        const repo = repos.find((r) => r.id === id);
        if (repo) updateRepo(repo.id, { category: undefined });
      }}
    >
      <div className="sidebar-brand">
        <img src={wordmark} alt="AKIRA" className="brand-wordmark" />
        <span className="brand-tag">GITHUB DESKTOP</span>
      </div>

      <div className="sidebar-section">
        <div className="sidebar-section-label">Repositories</div>
        <div
          className={`repo-list${dropTarget === "" ? " dropping" : ""}`}
          onContextMenu={(e) => {
            // Empty sidebar space → "New folder…" (rows stopPropagation).
            e.preventDefault();
            setCtxRepo(null);
            setCtxEmpty({
              x: Math.min(e.clientX, window.innerWidth - 190),
              y: Math.min(e.clientY, window.innerHeight - 60),
            });
          }}
        >
          {repos.length === 0 ? (
            <div className="repo-empty">
              No repositories yet. Open or clone one to get started.
            </div>
          ) : (
            <>
              {groups.map((g) => (
                <div
                  key={g.name}
                  className={`repo-group${
                    dropTarget === g.name ? " dropping" : ""
                  }`}
                  onDragEnter={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    e.dataTransfer.dropEffect = "move";
                    if (dropTarget !== g.name) setDropTarget(g.name);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setDropTarget(null);
                    const id = e.dataTransfer.getData("text/plain");
                    const repo = repos.find((r) => r.id === id);
                    if (repo) updateRepo(repo.id, { category: g.name });
                  }}
                >
                  <div
                    className="repo-group-header"
                    title="Collapse / expand · drop a repo here to file it"
                    onClick={() => toggleGroup(g.name)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setCtxRepo(null);
                      setCtxEmpty(null);
                      setCtxGroup({
                        x: Math.min(e.clientX, window.innerWidth - 190),
                        y: Math.min(e.clientY, window.innerHeight - 100),
                        name: g.name,
                      });
                    }}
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
                    (g.repos.length > 0
                      ? g.repos.map((repo) => renderRepo(repo, true))
                      : (
                        <div className="repo-group-empty">
                          Drop a repo here
                        </div>
                      ))}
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

      {ctxEmpty && (
        <div
          className="ctx-menu"
          style={{ top: ctxEmpty.y, left: ctxEmpty.x }}
        >
          <button
            className="ctx-menu-item"
            onClick={() => {
              setCtxEmpty(null);
              setNewFolderOpen(true);
            }}
          >
            New folder…
          </button>
        </div>
      )}

      {ctxGroup && (
        <div
          className="ctx-menu"
          style={{ top: ctxGroup.y, left: ctxGroup.x }}
        >
          <button
            className="ctx-menu-item"
            onClick={() => {
              setRenameFolder(ctxGroup.name);
              setCtxGroup(null);
            }}
          >
            Rename…
          </button>
          <button
            className="ctx-menu-item"
            onClick={() => {
              setDeleteFolder(ctxGroup.name);
              setCtxGroup(null);
            }}
          >
            Delete folder
          </button>
        </div>
      )}

      {newFolderOpen && (
        <PromptDialog
          title="New folder"
          message="Create a folder to file repos into"
          input={{
            placeholder: "Folder name (e.g. Arma4)",
            submitLabel: "Create",
            validate: (v: string) =>
              v.trim() ? null : "Folder name cannot be empty",
          }}
          onResolve={(name) => {
            createFolder(name);
            setNewFolderOpen(false);
          }}
          onClose={() => setNewFolderOpen(false)}
        />
      )}

      {renameFolder && (
        <PromptDialog
          title="Rename folder"
          message={`Rename “${renameFolder}” (repos move with it)`}
          input={{
            placeholder: "New name",
            submitLabel: "Rename",
            validate: (v: string) =>
              v.trim() ? null : "Folder name cannot be empty",
          }}
          onResolve={(name) => {
            renameTo(renameFolder, name);
            setRenameFolder(null);
          }}
          onClose={() => setRenameFolder(null)}
        />
      )}

      {deleteFolder && (
        <PromptDialog
          title="Delete folder"
          message={`Delete “${deleteFolder}”? Repos inside it stay in the list, just unfiled.`}
          input={{
            placeholder: `Type “${deleteFolder}” to confirm`,
            submitLabel: "Delete",
            validate: (v: string) =>
              v.trim() === deleteFolder ? null : `Must match “${deleteFolder}”`,
          }}
          onResolve={() => {
            deleteNamed(deleteFolder);
            setDeleteFolder(null);
          }}
          onClose={() => setDeleteFolder(null)}
        />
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
