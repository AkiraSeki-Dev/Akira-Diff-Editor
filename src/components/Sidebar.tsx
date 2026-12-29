import { useEffect, useRef, useState, type CSSProperties } from "react";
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
import { startColResize } from "../lib/resize";
import {
  loadFolderMarks,
  setFolderMark,
  type FolderMarkMap,
} from "../lib/folderMarks";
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
  const sidebarWidth = useAppStore((s) => s.sidebarWidth);
  const setSidebarWidth = useAppStore((s) => s.setSidebarWidth);
  const showToast = useAppStore((s) => s.showToast);
  const dirtyRepos = useAppStore((s) => s.dirtyRepos);
  const setRepoDirty = useAppStore((s) => s.setRepoDirty);
  const cloningName = useAppStore((s) => s.cloningName);
  const gitProgress = useAppStore((s) => s.gitProgress);
  const clonePct =
    gitProgress?.phase === "clone"
      ? (() => {
          const m = gitProgress.line.match(/(\d{1,3})\s*%/);
          return m ? parseInt(m[1], 10) : null;
        })()
      : null;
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
  // Folder path waiting for a new subfolder name.
  const [newSubFolderFor, setNewSubFolderFor] = useState<string | null>(
    null
  );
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
  // Bohemia / RHS marks per folder path.
  const [folderMarks, setFolderMarks] = useState<FolderMarkMap>(
    loadFolderMarks
  );
  const [renameFolder, setRenameFolder] = useState<string | null>(null);
  const [deleteFolder, setDeleteFolder] = useState<string | null>(null);
  // Repos in the folder the delete dialog targets (incl. subfolders).
  const deleteFolderRepoCount = deleteFolder
    ? repos.filter(
        (r) =>
          r.category === deleteFolder ||
          r.category?.startsWith(deleteFolder + "/")
      ).length
    : 0;
  const [newFolderOpen, setNewFolderOpen] = useState(false);

  // Rename a folder (and re-prefix its subtree + repos).
  const renameTo = (oldPath: string, newName: string) => {
    const n = newName.trim();
    if (!n || n.includes("/") || n === oldPath) return;
    const parent = oldPath.includes("/")
      ? oldPath.slice(0, oldPath.lastIndexOf("/"))
      : "";
    const newPath = parent ? `${parent}/${n}` : n;
    const refile = (p: string) =>
      p === oldPath ? newPath : newPath + p.slice(oldPath.length);
    setNamedFolders((prev) => {
      const next = prev.map((f) =>
        f === oldPath || f.startsWith(oldPath + "/") ? refile(f) : f
      );
      saveFolders(next);
      return next;
    });
    for (const r of repos)
      if (r.category === oldPath || r.category?.startsWith(oldPath + "/"))
        updateRepo(r.id, { category: refile(r.category) });
  };

  // Delete a folder and its whole subtree; repos inside get unfiled.
  const deleteNamed = (path: string) => {
    setNamedFolders((prev) => {
      const next = prev.filter((f) => f !== path && !f.startsWith(path + "/"));
      saveFolders(next);
      return next;
    });
    for (const r of repos)
      if (r.category === path || r.category?.startsWith(path + "/"))
        updateRepo(r.id, { category: undefined });
  };

  // Nesting via drag: drop folder `path` on folder `target`
  // ("A" onto "B" → "B/A"), or on the loose area to strip its top
  // segment (back one level).
  const moveFolder = (path: string, target: string) => {
    if (target === path || target.startsWith(path + "/")) return;
    let newPath: string;
    if (target === "") {
      if (!path.includes("/")) return; // already top-level
      newPath = path.slice(path.indexOf("/") + 1);
    } else {
      newPath = `${target}/${path}`;
    }
    if (orderedPaths.includes(newPath)) return; // destination exists
    const refile = (p: string) =>
      p === path ? newPath : newPath + p.slice(path.length);
    setNamedFolders((prev) => {
      const next = prev.map((f) =>
        f === path || f.startsWith(path + "/") ? refile(f) : f
      );
      saveFolders(next);
      return next;
    });
    for (const r of repos)
      if (r.category === path || r.category?.startsWith(path + "/"))
        updateRepo(r.id, { category: refile(r.category) });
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

  // Folders nest: a repo's category is a path ("Arma4" or
  // "Arma4/EXP/Dev"). The tree is derived from named folders (creation
  // order) plus any category a repo references.
  interface FolderNode {
    name: string;
    path: string;
    repos: Repo[];
    children: FolderNode[];
  }
  interface TrieNode {
    children: Map<string, TrieNode>;
  }
  const allPaths = new Set<string>(namedFolders);
  for (const r of repos) if (r.category) allPaths.add(r.category);
  const orderedPaths: string[] = [];
  for (const p of namedFolders)
    if (!orderedPaths.includes(p)) orderedPaths.push(p);
  for (const p of allPaths)
    if (!orderedPaths.includes(p)) orderedPaths.push(p);
  const pathRank = new Map(orderedPaths.map((p, i) => [p, i]));
  const trieRoot: TrieNode = { children: new Map() };
  for (const p of allPaths) {
    let n = trieRoot;
    for (const seg of p.split("/")) {
      let c = n.children.get(seg);
      if (!c) {
        c = { children: new Map() };
        n.children.set(seg, c);
      }
      n = c;
    }
  }
  const buildNodes = (node: TrieNode, prefix: string): FolderNode[] =>
    [...node.children.keys()]
      .sort((a, b) => {
        const pa = prefix ? `${prefix}/${a}` : a;
        const pb = prefix ? `${prefix}/${b}` : b;
        return (pathRank.get(pa) ?? 0) - (pathRank.get(pb) ?? 0);
      })
      .map((name) => {
        const path = prefix ? `${prefix}/${name}` : name;
        return {
          name,
          path,
          repos: repos.filter((r) => r.category === path),
          children: buildNodes(node.children.get(name)!, path),
        };
      });
  const folders = buildNodes(trieRoot, "");
  const loose = repos.filter((r) => !r.category);

  // Custom pointer-based drag: HTML5 DnD misbehaves in WebView2
  // (empty drag → stop sign). Press + move > 5px starts the drag;
  // elementFromPoint finds the folder under the cursor.
  const [drag, setDrag] = useState<{
    id: string;
    label: string;
    w: number;
    sbw: number;
    x: number;
    y: number;
  } | null>(null);
  const suppressClick = useRef(false);
  // Windows-style multi-selection of repo rows.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Last plain-clicked row — the anchor for shift-click ranges.
  const anchorRef = useRef<string | null>(null);
  const openBulkAliasDialog = useAppStore((s) => s.openBulkAliasDialog);

  useEffect(() => {
    if (selected.size === 0) return;
    const onKey = (e: KeyboardEvent) =>
      e.key === "Escape" && setSelected(new Set());
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected.size]);

  const findDropTarget = (x: number, y: number): string | null => {
    // "" = the loose area, null = outside the sidebar (cancel).
    const el = document.elementFromPoint(x, y);
    if (!el) return null;
    const g = el.closest("[data-sb-group]");
    if (g) return (g as HTMLElement).dataset.sbGroup ?? null;
    if (el.closest(".sidebar")) return "";
    return null;
  };

  // Shared by repo rows and folder headers. `id` is the repo id, or
  // "folder:<path>" when dragging a folder.
  const startDrag = (e: React.PointerEvent, id: string, label: string) => {
    if (e.button !== 0) return;
    const startX = e.clientX;
    const startY = e.clientY;
    const rowWidth = (e.currentTarget as HTMLElement).clientWidth;
    const sbWidth =
      (e.currentTarget as HTMLElement).closest(".sidebar")?.clientWidth ?? 240;
    let started = false;
    let lastTarget: string | null = null;
    const onMove = (ev: PointerEvent) => {
      if (!started) {
        if (
          Math.abs(ev.clientX - startX) + Math.abs(ev.clientY - startY) < 5
        )
          return;
        started = true;
        suppressClick.current = true;
      }
      const t = findDropTarget(ev.clientX, ev.clientY);
      if (t !== lastTarget) {
        lastTarget = t;
        setDropTarget(t);
      }
      setDrag({
        id,
        label,
        w: rowWidth,
        sbw: sbWidth,
        x: ev.clientX,
        y: ev.clientY,
      });
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDrag(null);
      setDropTarget(null);
      if (!started) return;
      const t = findDropTarget(ev.clientX, ev.clientY);
      if (t !== null) {
        if (id.startsWith("folder:")) {
          moveFolder(id.slice("folder:".length), t);
        } else {
          updateRepo(id, { category: t === "" ? undefined : t });
        }
      }
      setTimeout(() => (suppressClick.current = false), 0);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const kindIcon = (repo: Repo) => {
    if (repo.kind === "svn")
      return (
        <span className="repo-kind-icon" title="SVN working copy">
          <svg
            width="12"
            height="12"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="M3.5 10.5a3.75 3.75 0 0 1 7.5 0" />
            <path d="M5.5 10.5v2.2M9 10.5v2.2" />
            <circle cx="13.4" cy="9.7" r="1.6" />
            <path d="M3.5 10.5 2 9.2" />
          </svg>
        </span>
      );
    if (repo.isPrivate)
      return (
        <span className="repo-kind-icon" title="Private repository">
          <svg
            width="11"
            height="11"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            aria-hidden
          >
            <rect x="3" y="7" width="10" height="7" rx="1.5" />
            <path
              d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"
              strokeLinecap="round"
            />
          </svg>
        </span>
      );
    return <span className="repo-kind-icon" />;
  };

  // Keep the pending-changes dots fresh on the INACTIVE repos: poll their
  // status in the background (the active repo is covered by RepoView's
  // own refresh, which runs after every operation).
  useEffect(() => {
    const tick = async () => {
      const { repos, activeRepoId } = useAppStore.getState();
      await Promise.all(
        repos
          .filter((r) => r.id !== activeRepoId)
          .map(async (r) => {
            try {
              const st =
                r.kind === "svn" ? await svn.status(r.path) : await git.status(r.path);
              setRepoDirty(r.id, st.files.length > 0);
            } catch {
              // Transient failure — keep the last dot state.
            }
          })
      );
    };
    tick();
    const iv = setInterval(tick, 20000);
    return () => clearInterval(iv);
  }, [setRepoDirty]);

  const renderRepo = (repo: Repo, nested: boolean) => (
    <div
      key={repo.id}
      onPointerDown={(e) => startDrag(e, repo.id, displayAlias(repo))}
      className={`repo-item${nested ? " nested" : ""} ${
        repo.id === activeRepoId ? "active" : ""
      }${selected.has(repo.id) ? " selected" : ""}${
        drag?.id === repo.id ? " lifting" : ""
      }`}
      data-repo-id={repo.id}
      title="Click to select/open · shift-click for a range · ctrl-click to add/remove"
      onClick={(e) => {
        if (suppressClick.current) return;
        if (e.shiftKey) {
          // Range select from the anchor to this row (DOM order).
          e.preventDefault();
          const anchor = anchorRef.current ?? repo.id;
          const ids = [...document.querySelectorAll<HTMLElement>(".repo-item[data-repo-id]")].map(
            (el) => el.dataset.repoId!
          );
          const a = ids.indexOf(anchor);
          const b = ids.indexOf(repo.id);
          if (a === -1 || b === -1) {
            setSelected(new Set([repo.id]));
          } else {
            const [lo, hi] = a < b ? [a, b] : [b, a];
            setSelected(new Set(ids.slice(lo, hi + 1)));
          }
          return;
        }
        if (e.ctrlKey || e.metaKey) {
          // Cherry-pick: toggle this row, keep the rest.
          e.preventDefault();
          anchorRef.current = repo.id;
          setSelected((prev) => {
            const next = new Set(prev);
            if (next.has(repo.id)) next.delete(repo.id);
            else next.add(repo.id);
            return next;
          });
          return;
        }
        anchorRef.current = repo.id;
        setSelected(new Set([repo.id]));
        selectRepo(repo.id);
      }}
      onContextMenu={(e) => openRepoCtxMenu(e, repo)}
    >
      {kindIcon(repo)}
      <span className="repo-item-label">{displayAlias(repo)}</span>
      {dirtyRepos[repo.id] && (
        <span className="repo-item-dot" title="Pending changes" />
      )}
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

  const renderFolder = (node: FolderNode, depth: number) => (
    <div
      key={node.path}
      data-sb-group={node.path}
      className={`repo-group${
        dropTarget === node.path ? " dropping" : ""
      }`}
    >
      <div
        className="repo-group-header"
        style={{ paddingLeft: 10 + depth * 12 }}
        title="Collapse / expand · drag onto another folder to nest it inside"
        onPointerDown={(e) =>
          startDrag(e, "folder:" + node.path, `≡ ${node.name}`)
        }
        onClick={() => {
          if (!suppressClick.current) toggleGroup(node.path);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setCtxRepo(null);
          setCtxEmpty(null);
          setCtxGroup({
            x: Math.min(e.clientX, window.innerWidth - 190),
            y: Math.min(e.clientY, window.innerHeight - 230),
            name: node.path,
          });
        }}
      >
        <span className="repo-group-icon">≡</span>
        <span className="repo-group-name">{node.name}</span>
        {folderMarks[node.path] && (
          <span
            className={`sb-folder-mark sb-folder-mark-${folderMarks[node.path]}`}
          >
            {folderMarks[node.path] === "bohemia" ? "Bohemia" : "RHS"}
          </span>
        )}
        <span
          className={`repo-group-caret${
            collapsed[node.path] ? " collapsed" : ""
          }`}
        >
          ▾
        </span>
      </div>
      {!collapsed[node.path] && (
        <>
          {node.children.map((c) => renderFolder(c, depth + 1))}
          {node.repos.length > 0
            ? node.repos.map((repo) => renderRepo(repo, true))
            : node.children.length === 0 && (
                <div className="repo-group-empty">Drop a repo here</div>
              )}
        </>
      )}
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

  // Lazy privacy check for the lock icon: for git repos whose privacy
  // is unknown, read the origin remote and, if it's a github.com URL,
  // ask the API once (the result is persisted on the repo).
  useEffect(() => {
    const { accounts, activeAccountId } = useAppStore.getState();
    const account = accounts.find((a) => a.id === activeAccountId);
    if (!account?.token) return;
    for (const r of repos) {
      if (r.kind === "svn" || r.isPrivate !== undefined) continue;
      void (async () => {
        try {
          const url = await git.remoteUrl(r.path);
          let m =
            url.match(/^https?:\/\/github\.com\/([^/]+)\/([^/.]+)(?:\.git)?$/) ||
            url.match(/^git@github\.com:([^/]+)\/([^/.]+)(?:\.git)?$/);
          if (!m) return;
          const res = await fetch(
            `https://api.github.com/repos/${m[1]}/${m[2]}`,
            {
              headers: {
                Authorization: `token ${account.token}`,
                Accept: "application/vnd.github+json",
              },
            }
          );
          if (res.status === 404) {
            // Invisible to the token — treat as private.
            useAppStore.getState().updateRepo(r.id, { isPrivate: true });
            return;
          }
          if (!res.ok) return;
          const data = (await res.json()) as { private: boolean };
          useAppStore.getState().updateRepo(r.id, { isPrivate: data.private });
        } catch {
          /* leave unknown — no icon */
        }
      })();
    }
  }, [repos]);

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
      style={{ "--sidebar-w": `${sidebarWidth}px` } as CSSProperties}
    >
      <div
        className="pane-resizer sidebar-resizer"
        title="Drag to resize"
        onMouseDown={(e) =>
          startColResize(e, {
            min: 180,
            max: 480,
            get: () => sidebarWidth,
            set: setSidebarWidth,
          })
        }
      />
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
          {selected.size > 1 && (
            <div className="selection-bar">
              <span className="selection-count">
                {selected.size} selected
              </span>
              <button
                className="selection-clear"
                title="Clear selection (Esc)"
                onClick={() => setSelected(new Set())}
              >
                ×
              </button>
            </div>
          )}
          {cloningName && (
            <div
              className="repo-item cloning"
              title={
                gitProgress?.phase === "clone"
                  ? gitProgress.line
                  : "Cloning…"
              }
            >
              <span className="repo-clone-icon">
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                >
                  <rect x="3" y="4" width="18" height="12" rx="2" />
                  <path d="M9 20h6" />
                  <path d="M12 16v4" />
                  <path d="M12 7v4" />
                  <path d="M10 9.5 12 11.5 14 9.5" />
                </svg>
              </span>
              <span className="repo-item-label">{cloningName}</span>
              {clonePct !== null && (
                <span className="repo-clone-pct">{clonePct}%</span>
              )}
            </div>
          )}
          {repos.length === 0 ? (
            <div className="repo-empty">
              No repositories yet. Open or clone one to get started.
            </div>
          ) : (
            <>
              {folders.map((f) => renderFolder(f, 0))}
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
          <button
            className="ctx-menu-item"
            onClick={() => {
              // If this repo is part of a multi-selection, alias the whole
              // selection; otherwise just this repo.
              const targets =
                selected.size > 1 && selected.has(ctxRepo.repo.id)
                  ? [...selected]
                  : [ctxRepo.repo.id];
              openBulkAliasDialog(targets);
              setCtxRepo(null);
            }}
          >
            Create aliases…
          </button>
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
          <div className="ctx-menu-sep" />
          <button
            className="ctx-menu-item"
            onClick={() => {
              const { id } = ctxRepo.repo;
              setCtxRepo(null);
              useAppStore.getState().removeRepo(id);
            }}
          >
            Remove from list
          </button>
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
              setNewSubFolderFor(ctxGroup.name);
              setCtxGroup(null);
            }}
          >
            New subfolder…
          </button>
          <div className="ctx-menu-sep" />
          {folderMarks[ctxGroup.name] !== "bohemia" && (
            <button
              className="ctx-menu-item"
              onClick={() => {
                setFolderMarks(setFolderMark(ctxGroup.name, "bohemia"));
                setCtxGroup(null);
              }}
            >
              Mark as Bohemia
            </button>
          )}
          {folderMarks[ctxGroup.name] !== "rhs" && (
            <button
              className="ctx-menu-item"
              onClick={() => {
                setFolderMarks(setFolderMark(ctxGroup.name, "rhs"));
                setCtxGroup(null);
              }}
            >
              Mark as RHS
            </button>
          )}
          {folderMarks[ctxGroup.name] && (
            <button
              className="ctx-menu-item"
              onClick={() => {
                setFolderMarks(setFolderMark(ctxGroup.name, null));
                setCtxGroup(null);
              }}
            >
              Clear mark
            </button>
          )}
          <div className="ctx-menu-sep" />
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
              v.trim() && !v.includes("/")
                ? null
                : "Name cannot be empty or contain “/”",
          }}
          onResolve={(name) => {
            renameTo(renameFolder, name);
            setRenameFolder(null);
          }}
          onClose={() => setRenameFolder(null)}
        />
      )}

      {newSubFolderFor && (
        <PromptDialog
          title="New subfolder"
          message={`Create a subfolder inside “${newSubFolderFor}”`}
          input={{
            placeholder: "Subfolder name (e.g. EXP)",
            submitLabel: "Create",
            validate: (v: string) =>
              v.trim() && !v.includes("/")
                ? null
                : "Name cannot be empty or contain “/”",
          }}
          onResolve={(name) => {
            const p = `${newSubFolderFor}/${name.trim()}`;
            if (!namedFolders.includes(p)) {
              const next = [...namedFolders, p];
              setNamedFolders(next);
              saveFolders(next);
            }
            setNewSubFolderFor(null);
          }}
          onClose={() => setNewSubFolderFor(null)}
        />
      )}

      {deleteFolder && (
        <PromptDialog
          title="Delete folder"
          message={`Delete “${deleteFolder}”?`}
          checkbox={
            deleteFolderRepoCount > 0
              ? {
                  label: `Also delete the ${deleteFolderRepoCount} repo${
                    deleteFolderRepoCount === 1 ? "" : "s"
                  } inside from this computer`,
                }
              : undefined
          }
          input={{
            placeholder: `Type “${deleteFolder}” to confirm`,
            submitLabel: "Delete",
            validate: (v: string) =>
              v.trim() === deleteFolder ? null : `Must match “${deleteFolder}”`,
          }}
          onResolve={(_, deleteLocal) => {
            const name = deleteFolder;
            setDeleteFolder(null);
            deleteNamed(name);
            if (!deleteLocal) return;
            const inFolder = repos.filter(
              (r) =>
                r.category === name || r.category?.startsWith(name + "/")
            );
            if (inFolder.length === 0) return;
            void (async () => {
              let failed = 0;
              for (const r of inFolder) {
                try {
                  await git.deleteLocal(r.path);
                  useAppStore.getState().removeRepo(r.id);
                } catch {
                  failed++;
                }
              }
              if (failed > 0)
                showToast(
                  `${failed} folder${failed === 1 ? "" : "s"} couldn't be deleted — close any open files and retry from Explorer`
                );
              else
                showToast(
                  `Removed ${inFolder.length} repo${
                    inFolder.length === 1 ? "" : "s"
                  } from this computer`
                );
            })();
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

      {drag && (
        <div
          className="repo-drag-ghost"
          style={{
            // Centred on the cursor, clamped to the sidebar's width.
            left: Math.min(
              Math.max(drag.x - drag.w / 2, 4),
              drag.sbw - drag.w - 4
            ),
            top: drag.y - 12,
            width: drag.w,
          }}
        >
          <span className="repo-item-label">{drag.label}</span>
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
