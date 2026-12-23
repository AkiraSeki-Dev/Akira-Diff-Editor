import { useEffect, useState } from "react";
import type { Repo as RepoT } from "../store/useAppStore";
import { useAppStore } from "../store/useAppStore";
import { git } from "../lib/git";
import type { ChangedFile } from "../lib/git";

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
  const selectedFile = useAppStore((s) => s.selectedFile);
  const setSelectedFile = useAppStore((s) => s.setSelectedFile);
  const dirtyFile = useAppStore((s) => s.dirtyFile);
  const showToast = useAppStore((s) => s.showToast);
  const setBusy = useAppStore((s) => s.setBusy);
  const busy = useAppStore((s) => s.busy);

  const [summary, setSummary] = useState("");
  const [description, setDescription] = useState("");
  const [committing, setCommitting] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    file: ChangedFile;
    /** SVN rows have no git actions (discard/stage). */
    hasDiscard: boolean;
  } | null>(null);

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
    hasDiscard: boolean
  ) => {
    e.preventDefault();
    setCtxMenu({
      x: Math.min(e.clientX, window.innerWidth - 190),
      y: Math.min(e.clientY, window.innerHeight - 46),
      file,
      hasDiscard,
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
  const staged = isSvn
    ? []
    : files.filter((f) => f.indexStatus !== " " && f.indexStatus !== "?");
  const unstaged = isSvn
    ? files
    : files.filter((f) => f.worktreeStatus !== " " || f.indexStatus === "?");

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
    const label =
      f.indexStatus === "?" ? "delete the new file" : "discard changes";
    if (!window.confirm(`Discard all changes to ${f.path}? This ${label} — cannot be undone.`))
      return;
    act("Discarding", () => git.discard(repo.path, f.path));
  };

  // Warn before switching away from a file that has unsaved edits.
  const selectFile = (p: string) => {
    if (
      dirtyFile &&
      dirtyFile !== p &&
      !window.confirm(`Discard unsaved changes in ${dirtyFile}?`)
    )
      return;
    setSelectedFile(p);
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

  // Push is separate on purpose — commit several times, then push once
  // so the remote (and Discord) sees one batch, not one ping per commit.
  const push = () =>
    act("Pushing", async () => {
      await git.push(repo.path);
      showToast("Pushed to origin");
    });

  return (
    <div className="changes">
      {statusError && (
        <div className="status-error" title={statusError}>
          Could not read repo status: {statusError}
        </div>
      )}
      <div className="changes-list">
        {staged.length > 0 && (
          <section>
            <div className="changes-section-label">
              Staged changes · {staged.length}
            </div>
            {staged.map((f) => (
              <FileRow
                key={f.path}
                file={f}
                selected={selectedFile === f.path}
                dirty={dirtyFile === f.path}
                onClick={() => selectFile(f.path)}
                onDoubleClick={() => openFile(f)}
                onUnstage={() => unstage(f.path)}
                onDiscard={() => discard(f)}
                onContextMenu={(e) => openCtxMenu(e, f, true)}
                unstageLabel="Unstage"
              />
            ))}
          </section>
        )}

        <section>
          <div className="changes-section-label">
            {isSvn
              ? `SVN changes · ${unstaged.length}`
              : `Not staged for commit · ${unstaged.length}`}
          </div>
          {unstaged.length === 0 && staged.length === 0 ? (
            <div className="changes-empty">
              You have no changes.
              <br />
              Nice and clean.
            </div>
          ) : (
            unstaged.map((f) => (
              <FileRow
                key={f.path}
                file={f}
                selected={selectedFile === f.path}
                dirty={dirtyFile === f.path}
                onClick={() => selectFile(f.path)}
                onDoubleClick={() => openFile(f)}
                onStage={isSvn ? undefined : () => stage(f.path)}
                onDiscard={isSvn ? undefined : () => discard(f)}
                onContextMenu={(e) => openCtxMenu(e, f, !isSvn)}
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
            className="btn btn-ghost"
            onClick={push}
            disabled={(status?.ahead ?? 0) === 0 || busy !== null}
            title="Push local commits to origin"
          >
            Push origin{status && status.ahead > 0 ? ` · ${status.ahead} ahead` : ""}
          </button>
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
              {ctxMenu.hasDiscard && <div className="ctx-menu-sep" />}
            </>
          )}
          {ctxMenu.hasDiscard && (
            <button
              className="ctx-menu-item"
              onClick={() => {
                const f = ctxMenu.file;
                setCtxMenu(null);
                discard(f);
              }}
            >
              {ctxMenu.file.indexStatus === "?"
                ? "Delete file"
                : "Discard changes"}
            </button>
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
  onClick: () => void;
  onDoubleClick?: () => void;
  onStage?: () => void;
  onUnstage?: () => void;
  onDiscard?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  unstageLabel?: string;
}) {
  const badge =
    file.indexStatus === "?"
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
      className={`file-row ${selected ? "selected" : ""}`}
      title="Double-click to open in its default app"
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
        <span className="file-badge">{badge}</span>
      </span>
    </div>
  );
}
