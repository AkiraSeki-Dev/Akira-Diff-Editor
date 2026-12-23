import { useEffect, useState } from "react";
import type { Repo as RepoT } from "../store/useAppStore";
import { useAppStore } from "../store/useAppStore";
import { git } from "../lib/git";
import type { ChangedFile } from "../lib/git";
import { svn } from "../lib/svn";

interface Props {
  repo: RepoT;
  onRefresh: () => void;
}

/**
 * Left pane of the Changes tab: staged / unstaged file lists,
 * per-file stage / unstage / discard, and the commit box.
 */
export default function ChangesView({ repo, onRefresh }: Props) {
  const status = useAppStore((s) => s.status);
  const statusError = useAppStore((s) => s.statusError);
  const setSelectedFile = useAppStore((s) => s.setSelectedFile);
  const dirtyFile = useAppStore((s) => s.dirtyFile);
  const showToast = useAppStore((s) => s.showToast);
  const setBusy = useAppStore((s) => s.setBusy);
  const busy = useAppStore((s) => s.busy);
  const merge = useAppStore((s) => s.merge);

  const [summary, setSummary] = useState("");
  const [description, setDescription] = useState("");
  const [committing, setCommitting] = useState(false);
  const [filter, setFilter] = useState("");
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    file: ChangedFile;
    /** SVN rows have no git actions (discard/stage). */
    hasDiscard: boolean;
    /** Unmerged file — the menu offers "Mark conflict resolved" instead. */
    conflict: boolean;
  } | null>(null);
  // Windows-style multi-select: plain click = single, Ctrl = toggle,
  // Shift = range from the anchor.
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);

  // Fresh repo → no stale selection.
  useEffect(() => {
    setSel(new Set());
    setAnchor(null);
  }, [repo.path]);

  // Close the row context menu on any click / Escape / window blur.
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", close);
    };
  }, [ctxMenu]);

  // Right-click on a file row: suppress the browser menu and show our own.
  const openCtxMenu = (
    e: React.MouseEvent,
    file: ChangedFile,
    hasDiscard: boolean,
    conflict: boolean
  ) => {
    e.preventDefault();
    setCtxMenu({
      x: Math.min(e.clientX, window.innerWidth - 190),
      y: Math.min(e.clientY, window.innerHeight - 46),
      file,
      hasDiscard,
      conflict,
    });
  };

  // Absolute path of a changed file on disk (for open / reveal actions).
  const diskPath = (f: ChangedFile) => `${repo.path}/${f.path}`;
  // Files deleted from the working tree are gone — nothing to open.
  const onDisk = (f: ChangedFile) => f.worktreeStatus !== "D";
  // Double-click / menu "Open file": launch in the Windows default app.
  const openFile = (f: ChangedFile) =>
    git.openWithDefault(diskPath(f)).catch((e) =>
      showToast(`Could not open file: ${String(e)}`)
    );

  const isSvn = repo.kind === "svn";
  const files = status?.files ?? [];
  // Unmerged files (U in either slot) are merge conflicts — they get their
  // own badge and actions, and don't count as "staged".
  const isConflict = (f: ChangedFile) =>
    f.indexStatus === "U" || f.worktreeStatus === "U";
  const staged = isSvn
    ? []
    : files.filter(
        (f) =>
          f.indexStatus !== " " && f.indexStatus !== "?" && !isConflict(f)
      );
  const unstaged = isSvn
    ? files
    : files.filter(
        (f) =>
          f.worktreeStatus !== " " || f.indexStatus === "?" || isConflict(f)
      );

  // Filter box (top of the pane): case-insensitive path substring.
  const q = filter.trim().toLowerCase();
  const matches = (p: string) => q === "" || p.toLowerCase().includes(q);
  const stagedShown = staged.filter((f) => matches(f.path));
  const unstagedShown = unstaged.filter((f) => matches(f.path));

  const act = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    try {
      await fn();
      onRefresh();
    } catch (e) {
      showToast(`${label} failed: ${String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const stage = (p: string) =>
    act("Staging", () => git.stage(repo.path, p));
  const unstage = (p: string) =>
    act("Unstaging", () => git.unstage(repo.path, p));
  const discard = (f: ChangedFile) => {
    const unversioned = isSvn
      ? f.worktreeStatus === "?"
      : f.indexStatus === "?";
    const label = unversioned ? "delete the new file" : "discard changes";
    if (
      !window.confirm(
        `Discard all changes to ${f.path}? This ${label} — cannot be undone.`
      )
    )
      return;
    act("Discarding", () =>
      isSvn ? svn.revert(repo.path, f.path) : git.discard(repo.path, f.path)
    );
  };

  // Row click: plain / Ctrl / Shift, like Windows Explorer.
  const shownOrder = [...stagedShown, ...unstagedShown].map((f) => f.path);
  const onRowClick = (e: React.MouseEvent, f: ChangedFile) => {
    const p = f.path;
    if (e.shiftKey && anchor) {
      const a = shownOrder.indexOf(anchor);
      const b = shownOrder.indexOf(p);
      if (a !== -1 && b !== -1) {
        const [lo, hi] = a < b ? [a, b] : [b, a];
        const range = shownOrder.slice(lo, hi + 1);
        setSel((prev) => {
          const next = new Set(prev);
          range.forEach((x) => next.add(x));
          return next;
        });
      }
      return; // the diff keeps showing its current file
    }
    if (e.ctrlKey || e.metaKey) {
      setSel((prev) => {
        const next = new Set(prev);
        if (next.has(p)) next.delete(p);
        else next.add(p);
        return next;
      });
      setAnchor(p);
      return;
    }
    // Plain click: single select, and show it in the diff (with the
    // unsaved-edits guard).
    if (
      dirtyFile &&
      dirtyFile !== p &&
      !window.confirm(`Discard unsaved changes in ${dirtyFile}?`)
    )
      return;
    setSel(new Set([p]));
    setAnchor(p);
    setSelectedFile(p);
  };

  // Selection targets that still exist (a stage/discard can remove them).
  const selTargets =
    sel.size > 1
      ? [...sel].filter((p) => files.some((f) => f.path === p))
      : [];
  const stagedSet = new Set(staged.map((f) => f.path));

  const stageMany = (paths: string[]) =>
    act(`Staging ${paths.length}`, () =>
      Promise.all(paths.map((p) => git.stage(repo.path, p)))
    );
  const unstageMany = (paths: string[]) =>
    act(`Unstaging ${paths.length}`, () =>
      Promise.all(paths.map((p) => git.unstage(repo.path, p)))
    );
  const discardMany = (fs: ChangedFile[]) => {
    if (
      !window.confirm(
        `Discard changes in ${fs.length} files? This cannot be undone.`
      )
    )
      return;
    act("Discarding", () =>
      Promise.all(
        fs.map((f) =>
          isSvn ? svn.revert(repo.path, f.path) : git.discard(repo.path, f.path)
        )
      )
    );
  };

  const commit = async () => {
    if (!summary.trim()) {
      showToast("Write a commit message first");
      return;
    }
    const desc = description.trim();
    const fullMessage = desc ? `${summary.trim()}\n\n${desc}` : summary.trim();
    setCommitting(true);
    setBusy("Committing…");
    try {
      await git.commit(repo.path, fullMessage);
      setSummary("");
      setDescription("");
      showToast("Committed");
      onRefresh();
    } catch (e) {
      showToast(`Commit failed: ${String(e)}`);
    } finally {
      setCommitting(false);
      setBusy(null);
    }
  };

  // Merge conflict: stage the file as resolved — but only if the markers
  // are gone; otherwise we tell the user how many are left.
  const resolveConflict = async (f: ChangedFile) => {
    setBusy("Checking for conflict markers…");
    try {
      const markers = await git.resolveConflict(repo.path, f.path);
      if (markers > 0) {
        showToast(
          `Still has ${markers} conflict marker line(s) — remove them and try again`
        );
      } else {
        showToast(`Resolved ${f.path}`);
      }
      onRefresh();
    } catch (e) {
      showToast(`Resolve failed: ${String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const finishMerge = () =>
    act("Completing merge", async () => {
      await git.finishMerge(repo.path);
      showToast("Merge committed");
    });

  const abortMerge = () => {
    if (
      !window.confirm(
        "Abort the merge? All merged changes are discarded and your commits stay local."
      )
    )
      return;
    act("Aborting merge", () => git.abortMerge(repo.path));
  };

  return (
    <div className="changes">
      {statusError && (
        <div className="status-error" title={statusError}>
          Could not read repo status: {statusError}
        </div>
      )}
      <div className="changes-filter-bar">
        <div className="filter-input-row">
          <span className="filter-icon" title="Filter files by path">
            ≡ <span className="filter-caret">▾</span>
          </span>
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter"
            spellCheck={false}
          />
        </div>
        <div className="filter-count">
          <span className="filter-count-check">✓</span>
          {files.length} changed file{files.length === 1 ? "" : "s"}
        </div>
      </div>
      <div className="changes-list">
        {stagedShown.length > 0 && (
          <section>
            <div className="changes-section-label">
              Staged changes · {stagedShown.length}
            </div>
            {stagedShown.map((f) => (
              <FileRow
                key={f.path}
                file={f}
                selected={sel.has(f.path)}
                dirty={dirtyFile === f.path}
                onClick={(e) => onRowClick(e, f)}
                onDoubleClick={() => openFile(f)}
                onUnstage={() => unstage(f.path)}
                onDiscard={() => discard(f)}
                onContextMenu={(e) => openCtxMenu(e, f, true, false)}
                unstageLabel="Unstage"
              />
            ))}
          </section>
        )}

        <section>
          <div className="changes-section-label">
            {isSvn
              ? `SVN changes · ${unstagedShown.length}`
              : `Not staged for commit · ${unstagedShown.length}`}
          </div>
          {files.length === 0 ? (
            <div className="changes-empty">
              You have no changes.
              <br />
              Nice and clean.
            </div>
          ) : stagedShown.length === 0 && unstagedShown.length === 0 ? (
            <div className="changes-empty">
              No files match “{filter.trim()}”.
            </div>
          ) : (
            unstagedShown.map((f) => (
              <FileRow
                key={f.path}
                file={f}
                selected={sel.has(f.path)}
                dirty={dirtyFile === f.path}
                onClick={(e) => onRowClick(e, f)}
                onDoubleClick={() => openFile(f)}
                onStage={isSvn || isConflict(f) ? undefined : () => stage(f.path)}
                onDiscard={isSvn || isConflict(f) ? undefined : () => discard(f)}
                onContextMenu={(e) => openCtxMenu(e, f, true, isConflict(f))}
              />
            ))
          )}
        </section>
      </div>

      {isSvn ? (
        <div className="svn-hint">
          SVN working copy — commit through the engine. Update folders from
          the header, and save your file edits here.
        </div>
      ) : merge?.inMerge ? (
        <div className="merge-panel">
          <div className="merge-title">
            Merging origin · {merge.conflicts.length} unresolved conflict
            {merge.conflicts.length === 1 ? "" : "s"}
          </div>
          <div className="merge-hint">
            Open a red-marked file (double-click), remove the &lt;&lt;&lt;&lt;&lt;&lt; /
            ====== / &gt;&gt;&gt;&gt;&gt;&gt; markers, save, then right-click the row →
            “Mark conflict resolved”.
          </div>
          <div className="merge-actions">
            <button className="btn btn-ghost" onClick={abortMerge}>
              Abort merge
            </button>
            <button
              className="btn btn-primary"
              onClick={finishMerge}
              disabled={merge.conflicts.length > 0 || busy !== null}
            >
              Complete merge
            </button>
          </div>
        </div>
      ) : (
        <div className="commit-panel">
          <input
            className="commit-summary"
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && commit()}
            placeholder={`Summary (required) — commit ${staged.length} staged file${staged.length === 1 ? "" : "s"}`}
          />
          <textarea
            className="commit-message"
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Description (optional)"
          />
          <div className="commit-panel-actions">
            <span className="commit-hint">
              {staged.length === 0
                ? "Stage changes to commit"
                : `${staged.length} staged`}
            </span>
            <button
              className="btn btn-primary"
              onClick={commit}
              disabled={committing}
            >
              {committing ? "Committing…" : "Commit"}
            </button>
          </div>
        </div>
      )}

      {ctxMenu && (
        <div
          className="ctx-menu"
          style={{ top: ctxMenu.y, left: ctxMenu.x }}
        >
          {onDisk(ctxMenu.file) && (
            <>
              <button
                className="ctx-menu-item"
                onClick={() => {
                  const f = ctxMenu.file;
                  setCtxMenu(null);
                  git
                    .openWithDefault(diskPath(f))
                    .catch((e) => showToast(`Could not open file: ${String(e)}`));
                }}
              >
                Open file
              </button>
              <button
                className="ctx-menu-item"
                onClick={() => {
                  const f = ctxMenu.file;
                  setCtxMenu(null);
                  git
                    .revealInExplorer(diskPath(f))
                    .catch((e) =>
                      showToast(`Could not open folder: ${String(e)}`)
                    );
                }}
              >
                Open in File Explorer
              </button>
              {ctxMenu.hasDiscard && !ctxMenu.conflict && (
              <div className="ctx-menu-sep" />
            )}
            </>
          )}
          {ctxMenu.conflict ? (
            <button
              className="ctx-menu-item"
              onClick={() => {
                const f = ctxMenu.file;
                setCtxMenu(null);
                resolveConflict(f);
              }}
            >
              Mark conflict resolved
            </button>
          ) : ctxMenu.hasDiscard && selTargets.length > 1 ? (
            <>
              <div className="ctx-menu-sep" />
              {!isSvn && selTargets.every((p) => !stagedSet.has(p)) && (
                <button
                  className="ctx-menu-item"
                  onClick={() => {
                    const t = selTargets;
                    setCtxMenu(null);
                    stageMany(t);
                  }}
                >
                  Stage selected ({selTargets.length})
                </button>
              )}
              {!isSvn && selTargets.every((p) => stagedSet.has(p)) && (
                <button
                  className="ctx-menu-item"
                  onClick={() => {
                    const t = selTargets;
                    setCtxMenu(null);
                    unstageMany(t);
                  }}
                >
                  Unstage selected ({selTargets.length})
                </button>
              )}
              <button
                className="ctx-menu-item"
                onClick={() => {
                  const fs = files.filter(
                    (f) => selTargets.includes(f.path) && !isConflict(f)
                  );
                  setCtxMenu(null);
                  discardMany(fs);
                }}
              >
                Discard changes in {selTargets.length} selected
              </button>
            </>
          ) : (
            ctxMenu.hasDiscard && (
              <button
                className="ctx-menu-item"
                onClick={() => {
                  const f = ctxMenu.file;
                  setCtxMenu(null);
                  discard(f);
                }}
              >
                {ctxMenu.file.indexStatus === "?" ||
                (isSvn && ctxMenu.file.worktreeStatus === "?")
                  ? "Delete file"
                  : "Discard changes"}
              </button>
            )
          )}
        </div>
      )}
    </div>
  );
}

function FileRow({
  file,
  selected,
  dirty = false,
  onClick,
  onDoubleClick,
  onStage,
  onUnstage,
  onDiscard,
  onContextMenu,
  unstageLabel = "Unstage",
}: {
  file: ChangedFile;
  selected: boolean;
  dirty?: boolean;
  onClick: (e: React.MouseEvent) => void;
  onDoubleClick?: () => void;
  onStage?: () => void;
  onUnstage?: () => void;
  onDiscard?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  unstageLabel?: string;
}) {
  // Unmerged slots ('U') mean a merge conflict — red C badge.
  const conflict = file.indexStatus === "U" || file.worktreeStatus === "U";
  const badge = conflict
    ? "C"
    : file.indexStatus === "?"
      ? "U"
      : file.indexStatus !== " "
        ? file.indexStatus
        : file.worktreeStatus === "?"
          ? "U"
          : file.worktreeStatus !== " "
            ? file.worktreeStatus
            : "M";

  return (
    <div
      className={`file-row ${selected ? "selected" : ""}${conflict ? " conflict" : ""}`}
      title={
        conflict
          ? "Merge conflict — double-click to open in its default app"
          : "Double-click to open in its default app"
      }
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
    >
      {dirty && (
        <span className="file-dirty-dot" title="Unsaved changes" />
      )}
      <span className="file-path">{file.path}</span>
      <span className="file-actions" onClick={(e) => e.stopPropagation()}>
        {onStage && (
          <button
            className="icon-btn"
            title="Stage changes"
            onClick={onStage}
          >
            S
          </button>
        )}
        {onUnstage && (
          <button
            className="icon-btn"
            title={unstageLabel}
            onClick={onUnstage}
          >
            U
          </button>
        )}
        {onDiscard && (
          <button
            className="icon-btn"
            title="Discard changes"
            onClick={onDiscard}
          >
            D
          </button>
        )}
        <span className={`file-badge${conflict ? " conflict" : ""}`}>
          {badge}
        </span>
      </span>
    </div>
  );
}
