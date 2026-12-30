import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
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
import { isBohemiaFolder } from "../lib/folderMarks";
import { startColResize } from "../lib/resize";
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
// Folder display order: "alpha" = A–Z by name, "free" = manual arrangement.
const LS_SORT = "akira:folderSort";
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

// ---- Privacy (lock icon) background check ------------------------------
// Module-level so it survives effect re-runs (every completed check
// updates `repos`, which would otherwise cancel and restart in-flight
// checks). The pump drains all unknown repos, max 3 in flight, and
// results persist on the repo so launches only check new ones.
const privacyInFlight = new Set<string>();
let privacyPumpRunning = false;

async function checkPrivacy(r: Repo, token: string): Promise<void> {
  if (privacyInFlight.has(r.id)) return;
  privacyInFlight.add(r.id);
  try {
    let result: boolean | null = null;
    try {
      const url = await git.remoteUrl(r.path);
      const m =
        url.match(/^https?:\/\/github\.com\/([^/]+)\/([^/.]+)(?:\.git)?$/) ||
        url.match(/^git@github\.com:([^/]+)\/([^/.]+)(?:\.git)?$/);
      if (m) {
        // GitHub secondary-limits request bursts: retry 403/429 once
        // after a pause.
        for (let attempt = 0; attempt < 2 && result === null; attempt++) {
          try {
            const res = await fetch(
              `https://api.github.com/repos/${m[1]}/${m[2]}`,
              {
                headers: {
                  Authorization: `token ${token}`,
                  Accept: "application/vnd.github+json",
                },
              }
            );
            if (res.status === 404) {
              result = true; // invisible to the token → private
            } else if (res.status === 403 || res.status === 429) {
              if (attempt === 0)
                await new Promise((s) => setTimeout(s, 2000));
            } else if (res.ok) {
              const data = (await res.json()) as { private: boolean };
              result = data.private;
            }
          } catch {
            /* network blip — leave unknown */
          }
        }
      }
    } catch {
      /* can't read the remote — leave unknown */
    }
    if (result !== null) {
      // Write only if still unknown (repo may have been removed or
      // already resolved meanwhile).
      const cur = useAppStore.getState().repos.find((x) => x.id === r.id);
      if (cur && cur.isPrivate === undefined)
        useAppStore.getState().updateRepo(r.id, { isPrivate: result });
    }
  } finally {
    privacyInFlight.delete(r.id);
  }
}

async function privacyPump(token: string): Promise<void> {
  if (privacyPumpRunning) return;
  privacyPumpRunning = true;
  try {
    for (;;) {
      // Re-read the store each pass — always the freshest unknown list.
      const { repos } = useAppStore.getState();
      const next = repos
        .filter(
          (r) =>
            r.kind !== "svn" &&
            r.isPrivate === undefined &&
            !privacyInFlight.has(r.id)
        )
        .slice(0, 3);
      if (next.length === 0) break;
      await Promise.all(next.map((r) => checkPrivacy(r, token)));
    }
  } finally {
    privacyPumpRunning = false;
  }
}

export default function Sidebar() {
  const repos = useAppStore((s) => s.repos);
  const activeRepoId = useAppStore((s) => s.activeRepoId);
  const selectRepo = useAppStore((s) => s.selectRepo);
  const addRepo = useAppStore((s) => s.addRepo);
  const setCloneDialogOpen = useAppStore((s) => s.setCloneDialogOpen);
  const sidebarWidth = useAppStore((s) => s.sidebarWidth);
  const setSidebarWidth = useAppStore((s) => s.setSidebarWidth);
  const showToast = useAppStore((s) => s.showToast);
  const dirtyRepos = useAppStore((s) => s.dirtyRepos);
  const setRepoDirty = useAppStore((s) => s.setRepoDirty);
  const cloningName = useAppStore((s) => s.cloningName);
  const gitProgress = useAppStore((s) => s.gitProgress);
  const pullQueue = useAppStore((s) => s.pullQueue);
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
  const [sortAlpha, setSortAlpha] = useState(
    () => localStorage.getItem(LS_SORT) === "alpha"
  );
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
  // Bohemia / RHS marks per folder path — store-owned, so the commit
  // panel (open on another repo) re-renders the instant a mark changes.
  const folderMarks = useAppStore((s) => s.folderMarks);
  const setMark = useAppStore((s) => s.setMark);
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
      // Dedupe: renaming onto an existing folder (or one that matches a
      // repo category) can produce duplicate entries.
      const next = [
        ...new Set(
          prev.map((f) =>
            f === oldPath || f.startsWith(oldPath + "/") ? refile(f) : f
          )
        ),
      ];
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
  // Reorder (free mode): place folder `path` immediately before/after
  // folder `target`, adopting the target's parent. Operates on the FULL
  // folder list (explicitly created + derived from repo categories), so
  // it works even when a folder was never explicitly created.
  const reorderFolder = (path: string, target: string, before: boolean) => {
    if (path === target || target.startsWith(path + "/")) return;
    const seg = path.slice(path.lastIndexOf("/") + 1);
    const tParent = target.includes("/")
      ? target.slice(0, target.lastIndexOf("/"))
      : "";
    const newPath = tParent ? `${tParent}/${seg}` : seg;
    if (newPath === target) return;
    const refile = (p: string) =>
      p === path ? newPath : newPath + p.slice(path.length);
    setNamedFolders((prev) => {
      // Base = the current visual order: explicit folders first, then
      // folders derived from repo categories (repo order). Rebuilding
      // from a Set would silently shuffle the derived folders.
      const base: string[] = [...prev];
      for (const r of repos)
        if (r.category && !base.includes(r.category))
          base.push(r.category);
      const refilled = base.map((f) =>
        f === path || f.startsWith(path + "/") ? refile(f) : f
      );
      // The dragged folder's whole subtree stays together, in order.
      // If the folder itself isn't an explicit entry (an "implicit"
      // folder, shown only because repos are filed in subfolders), add
      // its own path — without it the folder's display rank stays 0 and
      // the move is invisible.
      const hasSelf = refilled.some((f) => f === newPath);
      const moved = hasSelf
        ? refilled.filter(
            (f) => f === newPath || f.startsWith(newPath + "/")
          )
        : [
            newPath,
            ...refilled.filter((f) => f.startsWith(newPath + "/")),
          ];
      const rest = refilled.filter(
        (f) => f !== newPath && !f.startsWith(newPath + "/")
      );
      // `target` may be an implicit folder (shown in the tree, but no
      // repo is filed directly in it — only in subfolders). Then anchor
      // to its subtree: before its first member / after its last.
      let at: number;
      const tIdx = rest.indexOf(target);
      if (tIdx !== -1) {
        at = before ? tIdx : tIdx + 1;
      } else {
        const members = rest
          .map((f, i) => (f.startsWith(target + "/") ? i : -1))
          .filter((i) => i !== -1);
        if (members.length === 0) return prev;
        at = before ? members[0] : members[members.length - 1] + 1;
      }
      const next = [
        ...rest.slice(0, at),
        ...moved,
        ...rest.slice(at),
      ];
      saveFolders(next);
      return next;
    });
    if (newPath !== path)
      for (const r of repos)
        if (r.category === path || r.category?.startsWith(path + "/"))
          updateRepo(r.id, { category: refile(r.category) });
  };
  // Insertion line while dragging a folder in free mode: the target
  // block's edge in viewport coords (top = "before", bottom = "after").
  // Rendered as a fixed element above the drag ghost, so it's never
  // hidden behind it or clipped by the list's scroll container.
  const [edgeLine, setEdgeLine] = useState<{
    top: number;
    left: number;
    width: number;
  } | null>(null);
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
        // "alpha" mode sorts by folder name at every level; "free" keeps
        // the manual (drag-arranged) order.
        if (sortAlpha) return a.localeCompare(b);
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
  const [pulling, setPulling] = useState(false);
  const [fetching, setFetching] = useState(false);

  // Mass pull: fetch + merge each selected git repo in turn, then
  // summarise. A pull that starts a merge conflict is expected, not an
  // error — the merge status says what actually happened. SVN repos are
  // skipped (they have their own per-folder Update flow).
  const doPullSelected = async (ids: string[]) => {
    if (pulling) return;
    const targets = repos.filter(
      (r) => ids.includes(r.id) && (r.kind ?? "git") === "git"
    );
    if (targets.length === 0) {
      showToast(
        "No git repositories in the selection — SVN repos use their own Update"
      );
      return;
    }
    // Leave the repo screen — the queue plays out on the home view.
    useAppStore.getState().selectRepo(null);
    const setPullQueue = useAppStore.getState().setPullQueue;
    setPullQueue(
      targets.map((r) => ({
        id: r.id,
        name: displayAlias(r),
        status: "queued" as const,
      }))
    );
    const setItem = (id: string, status: "pulling" | "done" | "conflicts" | "failed") => {
      const q = useAppStore.getState().pullQueue;
      setPullQueue(q.map((it) => (it.id === id ? { ...it, status } : it)));
    };
    setPulling(true);
    let ok = 0;
    let conflicted = 0;
    let failed = 0;
    const problems: string[] = [];
    for (const r of targets) {
      setItem(r.id, "pulling");
      try {
        await git.pull(r.path).catch(() => null);
        const ms = await git.mergeStatus(r.path);
        if (ms.inMerge && ms.conflicts.length > 0) {
          conflicted++;
          problems.push(r.name);
          setItem(r.id, "conflicts");
        } else {
          ok++;
          setItem(r.id, "done");
        }
      } catch {
        failed++;
        problems.push(r.name);
        setItem(r.id, "failed");
      }
    }
    setPulling(false);
    // Keep the results on the home view for a while; clear once nothing
    // is queued/pulling (a newer batch may have replaced this one).
    setTimeout(() => {
      const q = useAppStore.getState().pullQueue;
      if (q.every((it) => it.status !== "queued" && it.status !== "pulling"))
        setPullQueue([]);
    }, 8000);
    const parts = [`${ok} pulled`];
    if (conflicted) parts.push(`${conflicted} with conflicts`);
    if (failed) parts.push(`${failed} failed`);
    showToast(
      `Mass pull: ${parts.join(", ")}${
        problems.length ? ` (${problems.join(", ")})` : ""
      }`
    );
  };

  // Fetch (no merge) — same selection rules as pull, lighter result.
  const doFetchSelected = async (ids: string[]) => {
    if (fetching) return;
    const targets = repos.filter(
      (r) => ids.includes(r.id) && (r.kind ?? "git") === "git"
    );
    if (targets.length === 0) {
      showToast("No git repositories in the selection");
      return;
    }
    setFetching(true);
    let failed = 0;
    for (const r of targets) {
      try {
        await git.fetch(r.path);
      } catch {
        failed++;
      }
    }
    setFetching(false);
    showToast(
      failed === 0
        ? `Fetched ${targets.length} repo${targets.length === 1 ? "" : "s"}`
        : `Fetched — ${failed} failed`
    );
  };

  useEffect(() => {
    if (selected.size === 0) return;
    const onKey = (e: KeyboardEvent) =>
      e.key === "Escape" && setSelected(new Set());
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected.size]);

  // Classify where a drop lands. "edge" = a folder drag over a folder
  // header (insert before/after); "nest" = over a folder body (repos move
  // in, folders nest); "loose" = the loose area; "none" = outside the
  // sidebar (cancel). Reordering only applies in free mode.
  const classifyDrop = (
    x: number,
    y: number,
    canReorder: boolean,
    dragPath?: string
  ) => {
    const el = document.elementFromPoint(x, y);
    if (!el) return { kind: "none" as const };
    if (canReorder) {
      // Folder drag in free mode: the WHOLE target folder block is the
      // drop zone. Top part = insert before, middle (its contents) =
      // nest inside, bottom part = insert after. A collapsed/short
      // block has no room for a nest zone — just top half / bottom half.
      const g = el.closest("[data-sb-group]") as HTMLElement | null;
      if (g) {
        const path = g.dataset.sbGroup;
        // The dragged folder's own block is not a valid target.
        if (path && path !== dragPath) {
          const r = g.getBoundingClientRect();
          if (r.height < 56) {
            const h = g.querySelector<HTMLElement>(":scope > .repo-group-header");
            const hr = h ? h.getBoundingClientRect() : r;
            return {
              kind: "edge" as const,
              path,
              before: y < hr.top + hr.height / 2,
            };
          }
          if (y < r.top + r.height * 0.35)
            return { kind: "edge" as const, path, before: true };
          if (y > r.bottom - r.height * 0.35)
            return { kind: "edge" as const, path, before: false };
          return { kind: "nest" as const, path };
        }
      }
      // Anywhere else in the sidebar (logo row, label row, gaps, the
      // loose area, below the list): insert at top level by vertical
      // position relative to the top-level folder headers — above the
      // first header means "to the very top".
      if (el.closest(".sidebar")) {
        const tops = Array.from(
          document.querySelectorAll<HTMLElement>(
            ".repo-list > [data-sb-group] > .repo-group-header"
          )
        ).map((h) => {
          const hr = h.getBoundingClientRect();
          return {
            path: (h.closest("[data-sb-group]") as HTMLElement).dataset
              .sbGroup as string,
            mid: hr.top + hr.height / 2,
          };
        });
        if (tops.length > 0) {
          const hit = tops.find((t) => y < t.mid);
          return {
            kind: "edge" as const,
            path: (hit ?? tops[tops.length - 1]).path,
            before: hit ? true : false,
          };
        }
        return { kind: "loose" as const };
      }
      return { kind: "none" as const };
    }
    // Repo drag (or a folder drag locked by A–Z mode): drop zones only.
    const g = el.closest("[data-sb-group]");
    if (g)
      return {
        kind: "nest" as const,
        path: (g as HTMLElement).dataset.sbGroup ?? "",
      };
    if (el.closest(".sidebar")) return { kind: "loose" as const };
    return { kind: "none" as const };
  };

  // Shared by repo rows and folder headers. `id` is the repo id, or
  // "folder:<path>" when dragging a folder.
  const startDrag = (e: React.PointerEvent, id: string, label: string) => {
    if (e.button !== 0) return;
    // Dragging a repo that's part of a multi-selection moves the whole
    // selection, not just the grabbed row.
    const multi =
      !id.startsWith("folder:") && selected.size > 1 && selected.has(id);
    const ghostLabel = multi ? `${selected.size} selected` : label;
    const startX = e.clientX;
    const startY = e.clientY;
    const rowWidth = (e.currentTarget as HTMLElement).clientWidth;
    const sbWidth =
      (e.currentTarget as HTMLElement).closest(".sidebar")?.clientWidth ?? 240;
    let started = false;
    let lastTarget: string | null = null;
    let lastEdge: string | null = null;
    const dragPath = id.startsWith("folder:")
      ? id.slice("folder:".length)
      : undefined;
    const canReorder = !!dragPath && !sortAlpha;
    // In A–Z mode a folder drag does not rearrange anything (the sort
    // owns the order), so no drop zones light up for it.
    const folderLocked = !!dragPath && sortAlpha;
    // Capturing on pointer-DOWN would retarget the click to the sidebar
    // and kill row selection, so the capture is taken only here, once
    // the drag has genuinely started — a plain click never captures.
    const host =
      (e.currentTarget as HTMLElement).closest(".sidebar") ??
      (e.currentTarget as HTMLElement);
    const onMove = (ev: PointerEvent) => {
      if (!started) {
        if (
          Math.abs(ev.clientX - startX) + Math.abs(ev.clientY - startY) < 5
        )
          return;
        started = true;
        suppressClick.current = true;
        try {
          host.setPointerCapture(e.pointerId);
        } catch {
          /* capture unsupported — window listeners cover most cases */
        }
      }
      const d = classifyDrop(
        ev.clientX,
        ev.clientY,
        canReorder,
        dragPath
      );
      const t = folderLocked
        ? null
        : d.kind === "nest"
        ? d.path
        : d.kind === "loose"
        ? ""
        : null;
      if (t !== lastTarget) {
        lastTarget = t;
        setDropTarget(t);
      }
      const edgeKey = d.kind === "edge" ? `${d.path}:${d.before}` : null;
      if (edgeKey !== lastEdge) {
        lastEdge = edgeKey;
        if (d.kind === "edge") {
          const target = Array.from(
            document.querySelectorAll<HTMLElement>("[data-sb-group]")
          ).find((n) => n.dataset.sbGroup === d.path);
          const r = target?.getBoundingClientRect();
          setEdgeLine(
            r
              ? {
                  top: d.before ? r.top : r.bottom,
                  left: r.left,
                  width: r.width,
                }
              : null
          );
        } else {
          setEdgeLine(null);
        }
      }
      setDrag({
        id,
        label: ghostLabel,
        w: rowWidth,
        sbw: sbWidth,
        x: ev.clientX,
        y: ev.clientY,
      });
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onAbort);
      window.removeEventListener("blur", onAbort);
      setDrag(null);
      setDropTarget(null);
      setEdgeLine(null);
    };
    // pointercancel / blur carry no usable cursor position, so the drag
    // is cancelled (no reorder, no refile) rather than dropped.
    const onAbort = () => {
      cleanup();
      suppressClick.current = false;
    };
    const onUp = (ev: PointerEvent) => {
      cleanup();
      if (!started) return;
      const d = classifyDrop(
        ev.clientX,
        ev.clientY,
        canReorder,
        dragPath
      );
      if (d.kind === "edge") {
        reorderFolder(id.slice("folder:".length), d.path, d.before);
      } else if (d.kind !== "none" && !folderLocked) {
        const t = d.kind === "loose" ? "" : d.path;
        if (id.startsWith("folder:")) {
          moveFolder(id.slice("folder:".length), t);
        } else if (multi) {
          for (const sid of selected)
            updateRepo(sid, { category: t === "" ? undefined : t });
        } else {
          updateRepo(id, { category: t === "" ? undefined : t });
        }
      }
      setTimeout(() => (suppressClick.current = false), 0);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    // pointercancel / blur (Alt-Tab mid-drag) abort the drag, so a lost
    // release can't strand the ghost / insertion line on screen.
    window.addEventListener("pointercancel", onAbort);
    window.addEventListener("blur", onAbort);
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
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="M3 10.5a4.5 4.5 0 0 1 9 0" />
            <path d="M5.5 10.5v2M9.5 10.5v2" />
            <circle cx="13.9" cy="8.6" r="1.4" />
            <path d="M3 10.5 1.8 9.5" />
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

  const renderRepo = (repo: Repo, nested: boolean) => {
    // Same spinner the repo header uses — shown on the row while this
    // repo is being pulled (mass pull via the queue, single pull via
    // the header button).
    const pullingNow =
      pullQueue.some((q) => q.id === repo.id && q.status === "pulling") ||
      (gitProgress?.phase === "pull" && repo.id === activeRepoId);
    return (
    <div
      key={repo.id}
      onPointerDown={(e) => startDrag(e, repo.id, displayAlias(repo))}
      className={`repo-item${nested ? " nested" : ""} ${
        repo.id === activeRepoId ? "active" : ""
      }${selected.has(repo.id) ? " selected" : ""}${
        drag &&
        !drag.id.startsWith("folder:") &&
        (drag.id === repo.id ||
          (selected.size > 1 &&
            selected.has(drag.id) &&
            selected.has(repo.id)))
          ? " lifting"
          : ""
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
      {pullingNow ? (
        <span className="repo-item-spin" title="Pulling…">
          <span className="pq-spin" />
        </span>
      ) : (
        dirtyRepos[repo.id] && (
          <span className="repo-item-dot" title="Pending changes" />
        )
      )}
      <button
        className="repo-item-more"
        title="Repo options"
        onClick={(e) => openRepoCtxMenu(e, repo)}
      >
        <svg
          className="more-dots"
          width="14"
          height="14"
          viewBox="0 0 14 14"
          fill="currentColor"
          aria-hidden
        >
          <circle cx="2.5" cy="7" r="1.5" />
          <circle cx="7" cy="7" r="1.5" />
          <circle cx="11.5" cy="7" r="1.5" />
        </svg>
      </button>
    </div>
    );
  };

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
        title="Collapse / expand · drag to reorder (top = before, bottom = after, middle = nest inside)"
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
          setCtxGroup({ x: e.clientX, y: e.clientY, name: node.path });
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

  // A context menu can only be open at a time; if it would spill past the
  // viewport edge (e.g. right-clicking near the bottom), nudge it back
  // into view so no option is hidden.
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!ctxRepo && !ctxEmpty && !ctxGroup) return;
    const menu = ctxMenuRef.current;
    if (!menu) return;
    const r = menu.getBoundingClientRect();
    const shiftY = Math.max(0, r.bottom - (window.innerHeight - 8));
    const shiftX = Math.max(0, r.right - (window.innerWidth - 8));
    if (shiftY === 0 && shiftX === 0) return;
    menu.style.top = `${r.top - shiftY}px`;
    menu.style.left = `${r.left - shiftX}px`;
  }, [ctxRepo, ctxEmpty, ctxGroup]);

  // Lazy privacy check for the lock icon (see privacyPump below): the
  // pump drains every unknown repo, max 3 at a time, and its results
  // persist on the repo so launches only check genuinely new ones.
  useEffect(() => {
    const { accounts, activeAccountId, repos } = useAppStore.getState();
    const account = accounts.find((a) => a.id === activeAccountId);
    if (!account?.token) return;
    const anyPending = repos.some(
      (r) => r.kind !== "svn" && r.isPrivate === undefined
    );
    if (anyPending) void privacyPump(account.token);
  }, [repos]);

  const openRepoCtxMenu = (e: React.MouseEvent, repo: Repo) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxRepo({ x: e.clientX, y: e.clientY, repo });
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
        onPointerDown={(e) =>
          startColResize(e, {
            min: 180,
            max: 480,
            get: () => sidebarWidth,
            set: setSidebarWidth,
          })
        }
      />
      <div
        className="sidebar-brand"
        title="Go to home"
        onClick={() => selectRepo(null)}
      >
        <img src={wordmark} alt="AKIRA" className="brand-wordmark" />
        <span className="brand-tag">GITHUB DESKTOP</span>
      </div>

      <div className="sidebar-section">
        <div className="sidebar-section-label">
          <span>Repositories</span>
          <button
            className={`sort-toggle${sortAlpha ? " active" : ""}`}
            title={
              sortAlpha
                ? "Sorted by name — click for free arrangement"
                : "Free arrangement — click to sort by name"
            }
            onClick={() => {
              const next = !sortAlpha;
              setSortAlpha(next);
              localStorage.setItem(LS_SORT, next ? "alpha" : "free");
            }}
          >
            A–Z
          </button>
        </div>
        <div
          className={`repo-list${dropTarget === "" ? " dropping" : ""}`}
          onContextMenu={(e) => {
            // Empty sidebar space → "New folder…" (rows stopPropagation).
            e.preventDefault();
            setCtxRepo(null);
            setCtxEmpty({ x: e.clientX, y: e.clientY });
          }}
        >
          {selected.size > 1 && (
            <div className="selection-bar">
              <span className="selection-count">
                {selected.size} selected
              </span>
              <button
                className="selection-pull"
                title="Fetch + merge every selected repository"
                disabled={pulling}
                onClick={() => void doPullSelected([...selected])}
              >
                {pulling ? "Pulling…" : "Pull all"}
              </button>
              <button
                className="selection-pull"
                title="Fetch (no merge) every selected repository"
                disabled={fetching}
                onClick={() => void doFetchSelected([...selected])}
              >
                {fetching ? "Fetching…" : "Fetch all"}
              </button>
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
          ref={ctxMenuRef}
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
            disabled={pulling}
            onClick={() => {
              // If this repo is part of a multi-selection, pull the whole
              // selection; otherwise just this repo.
              const targets =
                selected.size > 1 && selected.has(ctxRepo.repo.id)
                  ? [...selected]
                  : [ctxRepo.repo.id];
              setCtxRepo(null);
              void doPullSelected(targets);
            }}
          >
            {pulling
              ? "Pulling…"
              : selected.size > 1 && selected.has(ctxRepo.repo.id)
                ? `Pull ${selected.size} selected`
                : "Pull"}
          </button>
          <button
            className="ctx-menu-item"
            onClick={() => {
              // Same selection rules as Pull: a multi-selection fetches
              // every git repo in it, otherwise just this repo.
              const targets =
                selected.size > 1 && selected.has(ctxRepo.repo.id)
                  ? [...selected]
                  : [ctxRepo.repo.id];
              setCtxRepo(null);
              void doFetchSelected(targets);
            }}
          >
            {fetching ? "Fetching…" : "Fetch"}
          </button>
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
          {ctxRepo.repo.kind === "svn" && (
            <>
              <div className="ctx-menu-sep" />
              {[
                ["log", "Show log"],
                // Bohemia content commits go through the app's commit flow
                // (Engine sync / [Forced] tagging) — never TortoiseSVN.
                ...(isBohemiaFolder(ctxRepo.repo.category, folderMarks)
                  ? []
                  : ([["commit", "Commit…"]] as [string, string][])),
                ["update", "Update…"],
                ["repostatus", "Check for modifications"],
                ["cleanup", "Cleanup…"],
                ["repobrowser", "Repo browser"],
                ["revisiongraph", "Revision graph"],
              ].map(([cmd, label]) => (
                <button
                  key={cmd}
                  className="ctx-menu-item"
                  onClick={() => {
                    const r = ctxRepo.repo;
                    setCtxRepo(null);
                    svn
                      .tortoise(cmd, r.path)
                      .then(() => showToast("Opened in TortoiseSVN"))
                      .catch((e) => showToast(`${label}: ${String(e)}`));
                  }}
                >
                  {label}
                </button>
              ))}
            </>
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
          ref={ctxMenuRef}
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
          ref={ctxMenuRef}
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
                setMark(ctxGroup.name, "bohemia");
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
                setMark(ctxGroup.name, "rhs");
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
                setMark(ctxGroup.name, null);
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
      {edgeLine && (
        <div
          className="drop-edge-line"
          style={{
            top: edgeLine.top - 1,
            left: edgeLine.left,
            width: edgeLine.width,
          }}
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
        onClick={() => openSettings("appearance")}
        title="Settings"
      >
        ⚙
      </button>
    </div>
  );
}
