import { useEffect, useState } from "react";
import type { Repo } from "../store/useAppStore";
import { useAppStore } from "../store/useAppStore";
import { git } from "../lib/git";
import { svn } from "../lib/svn";
import type { Commit } from "../lib/git";

interface Props {
  repo: Repo;
}

/**
 * Left region of the History tab: the commit list, and — once a commit is
 * picked — its changed files in a side column (first file auto-selected),
 * GitHub Desktop style.
 */
export default function HistoryView({ repo }: Props) {
  const showToast = useAppStore((s) => s.showToast);
  const historyCommit = useAppStore((s) => s.historyCommit);
  const setHistoryCommit = useAppStore((s) => s.setHistoryCommit);
  const historyFiles = useAppStore((s) => s.historyFiles);
  const setHistoryFiles = useAppStore((s) => s.setHistoryFiles);
  const historyFile = useAppStore((s) => s.historyFile);
  const setHistoryFile = useAppStore((s) => s.setHistoryFile);
  const [commits, setCommits] = useState<Commit[] | null>(null);
  const isSvn = repo.kind === "svn";
  const [ctxFile, setCtxFile] = useState<{
    x: number;
    y: number;
    path: string;
  } | null>(null);

  useEffect(() => {
    setCommits(null);
    (isSvn
      ? svn.log(repo.path, 200)
      : git.log(repo.path, 200)
    )
      .then(setCommits)
      .catch((e) => showToast(`Could not load history: ${String(e)}`));
  }, [repo.path, isSvn, showToast]);

  // Close the file context menu on any click / Escape / blur.
  useEffect(() => {
    if (!ctxFile) return;
    const close = () => setCtxFile(null);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", close);
    };
  }, [ctxFile]);

  // Open actions target the file in the working copy (current on-disk
  // version). Files deleted since that commit simply can't be opened.
  const openFile = (path: string) =>
    git.openWithDefault(`${repo.path}/${path}`).catch((e) =>
      showToast(`Could not open file: ${String(e)}`)
    );
  const revealFile = (path: string) =>
    git.revealInExplorer(`${repo.path}/${path}`).catch((e) =>
      showToast(`Could not open folder: ${String(e)}`)
    );
  const openCtx = (e: React.MouseEvent, path: string) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxFile({
      x: Math.min(e.clientX, window.innerWidth - 190),
      y: Math.min(e.clientY, window.innerHeight - 46),
      path,
    });
  };

  // When a commit/revision is selected, load its files and auto-select
  // the first.
  useEffect(() => {
    if (!historyCommit) return;
    let cancelled = false;
    (isSvn
      ? svn.revisionFiles(repo.path, historyCommit.hash)
      : git.commitFiles(repo.path, historyCommit.hash)
    )
      .then((files) => {
        if (cancelled) return;
        setHistoryFiles(files);
        setHistoryFile(files.length > 0 ? files[0].path : null);
      })
      .catch((e) => {
        if (cancelled) return;
        setHistoryFiles([]);
        setHistoryFile(null);
        showToast(`Could not load commit files: ${String(e)}`);
      });
    return () => {
      cancelled = true;
    };
  }, [
    historyCommit,
    repo.path,
    isSvn,
    showToast,
    setHistoryFiles,
    setHistoryFile,
  ]);

  if (!commits) {
    return <div className="changes-empty">Loading history…</div>;
  }

  return (
    <div className="history">
      <div className="history-list">
        {commits.length === 0 ? (
          <div className="changes-empty">No commits yet.</div>
        ) : (
          commits.map((c) => (
            <button
              key={c.hash}
              className={`history-item ${
                historyCommit?.hash === c.hash ? "selected" : ""
              }`}
              onClick={() => setHistoryCommit(c)}
            >
              <span className="history-msg">{c.message}</span>
              <span className="history-meta">
                {c.author} · {c.date.slice(0, 10)} · {c.shortHash}
              </span>
            </button>
          ))
        )}
      </div>

      {historyCommit && (
        <div className="history-side">
          <div className="history-side-head">
            <div className="history-detail-msg">
              {historyCommit.message}
            </div>
            <div className="history-detail-meta">
              {historyCommit.author} committed {historyCommit.date}
            </div>
            <code className="history-detail-hash">
              {historyCommit.shortHash}
            </code>
            <div className="history-filecount">
              {historyFiles === null
                ? "Loading files…"
                : `${historyFiles.length} changed file${
                    historyFiles.length === 1 ? "" : "s"
                  }`}
            </div>
          </div>
          <div className="history-files">
            {(historyFiles ?? []).map((f) => (
              <button
                key={f.path}
                className={`hist-file ${
                  historyFile === f.path ? "selected" : ""
                }`}
                title="Double-click to open in its default app"
                onClick={() => setHistoryFile(f.path)}
                onDoubleClick={() => openFile(f.path)}
                onContextMenu={(e) => openCtx(e, f.path)}
              >
                <span className="file-path">{f.path}</span>
                <span className="file-badge">{f.status}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {ctxFile && (
        <div
          className="ctx-menu"
          style={{ top: ctxFile.y, left: ctxFile.x }}
        >
          <button
            className="ctx-menu-item"
            onClick={() => {
              openFile(ctxFile.path);
              setCtxFile(null);
            }}
          >
            Open file
          </button>
          <button
            className="ctx-menu-item"
            onClick={() => {
              revealFile(ctxFile.path);
              setCtxFile(null);
            }}
          >
            Open in File Explorer
          </button>
        </div>
      )}
    </div>
  );
}
