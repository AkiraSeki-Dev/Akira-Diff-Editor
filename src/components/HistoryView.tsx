import { useEffect, useState } from "react";
import type { Repo } from "../store/useAppStore";
import { useAppStore } from "../store/useAppStore";
import { git } from "../lib/git";
import { svn } from "../lib/svn";
import type { Commit } from "../lib/git";
import PromptDialog from "./PromptDialog";

interface Props {
  repo: Repo;
  onRefresh: () => void;
}

type DialogSpec =
  | { kind: "amend"; commit: Commit }
  | { kind: "branch"; commit: Commit }
  | { kind: "tag"; commit: Commit }
  | { kind: "reset"; commit: Commit }
  | { kind: "reorder"; commit: Commit; canUp: boolean; canDown: boolean };

/**
 * Left region of the History tab: the commit list, and — once a commit is
 * picked — its changed files in a side column (first file auto-selected),
 * GitHub Desktop style. Commits get a right-click menu with the usual
 * git actions (amend, undo, reset, checkout, revert, branch, tag,
 * cherry-pick, reorder, copy SHA/tag, view on GitHub).
 */
export default function HistoryView({ repo, onRefresh }: Props) {
  const showToast = useAppStore((s) => s.showToast);
  const setBusy = useAppStore((s) => s.setBusy);
  const status = useAppStore((s) => s.status);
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
  // Right-click menu on a commit row.
  const [ctx, setCtx] = useState<{
    x: number;
    y: number;
    commit: Commit;
    unpushed: boolean;
  } | null>(null);
  const [dialog, setDialog] = useState<DialogSpec | null>(null);
  // Filter box at the top of the commit list.
  const [filter, setFilter] = useState("");

  useEffect(() => {
    setCommits(null);
    (isSvn
      ? svn.log(repo.path, 200)
      : git.log(repo.path, 200)
    )
      .then(setCommits)
      .catch((e) => showToast(`Could not load history: ${String(e)}`));
  }, [repo.path, isSvn, showToast]);

  // Close the context menus on any click / Escape / blur.
  useEffect(() => {
    if (!ctxFile && !ctx) return;
    const close = () => {
      setCtxFile(null);
      setCtx(null);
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
  }, [ctxFile, ctx]);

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
    setCtx(null);
    setCtxFile({
      x: Math.min(e.clientX, window.innerWidth - 190),
      y: Math.min(e.clientY, window.innerHeight - 46),
      path,
    });
  };

  // ---------- commit right-click actions (git only) ----------

  // The first `ahead` commits in the list (newest first) are local-only —
  // those get Amend / Undo on top of the shared menu.
  const ahead = status?.ahead ?? 0;
  const isHead = (c: Commit) => commits?.[0]?.hash === c.hash;

  const reloadCommits = () =>
    (isSvn ? svn.log(repo.path, 200) : git.log(repo.path, 200))
      .then(setCommits)
      .catch(() => {});

  const act = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    try {
      await fn();
      await Promise.all([reloadCommits(), onRefresh()]);
    } catch (e) {
      showToast(`${label} failed: ${String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const openCommitCtx = (e: React.MouseEvent, c: Commit, idx: number) => {
    if (isSvn) return;
    e.preventDefault();
    e.stopPropagation();
    setCtxFile(null);
    setCtx({
      x: Math.min(e.clientX, window.innerWidth - 240),
      y: Math.min(e.clientY, window.innerHeight - 430),
      commit: c,
      unpushed: idx < ahead,
    });
  };

  const doAmend = (c: Commit) => {
    if (!isHead(c)) return showToast("Only the latest commit can be amended");
    setDialog({ kind: "amend", commit: c });
  };
  const doUndo = (c: Commit) => {
    if (!isHead(c)) return showToast("Only the latest commit can be undone");
    act("Undoing commit", () => git.undoCommit(repo.path));
  };
  const doReset = (c: Commit) => setDialog({ kind: "reset", commit: c });
  const doCheckout = (c: Commit) =>
    act("Checking out", async () => {
      await git.checkoutCommit(repo.path, c.hash);
      showToast(`Detached HEAD at ${c.shortHash}`);
    });
  const doReorder = (c: Commit, idx: number) => {
    if (idx >= ahead)
      return showToast(
        "Reordering is only available for commits that haven't been pushed"
      );
    setDialog({
      kind: "reorder",
      commit: c,
      canUp: idx > 0, // HEAD can't move up
      canDown: idx < ahead - 1, // the oldest unpushed can't move down
    });
  };
  const doRevert = (c: Commit) =>
    act("Reverting", () => git.revertCommit(repo.path, c.hash));
  const doBranch = (c: Commit) => setDialog({ kind: "branch", commit: c });
  const doTag = (c: Commit) => setDialog({ kind: "tag", commit: c });
  const doCherryPick = (c: Commit) =>
    act("Cherry-picking", () => git.cherryPick(repo.path, c.hash));
  const copySha = (c: Commit) =>
    navigator.clipboard
      .writeText(c.hash)
      .then(() => showToast("SHA copied"))
      .catch(() => showToast("Could not copy to clipboard"));
  const copyTag = (c: Commit) =>
    git.commitTags(repo.path, c.hash).then((tags) => {
      if (tags.length === 0) {
        showToast("No tags point at this commit");
        return;
      }
      navigator.clipboard
        .writeText(tags[0])
        .then(() =>
          showToast(
            `Copied tag ${tags[0]}${
              tags.length > 1 ? ` (+${tags.length - 1} more)` : ""
            }`
          )
        )
        .catch(() => showToast("Could not copy to clipboard"));
    });
  const viewOnGithub = (c: Commit) => {
    const m = (repo.cloneUrl ?? "")
      .replace(/\/+$/, "")
      .match(/github\.com[:/]([^/]+)\/([^/]+?)(\.git)?$/i);
    if (!m) {
      showToast("No GitHub remote on this repo");
      return;
    }
    git
      .openUrl(`https://github.com/${m[1]}/${m[2]}/commit/${c.hash}`)
      .catch((e) => showToast(`Could not open: ${String(e)}`));
  };

  const onDialogResolve = (value: string) => {
    const spec = dialog;
    setDialog(null);
    if (!spec) return;
    switch (spec.kind) {
      case "amend":
        act("Amending", () => git.amend(repo.path, value));
        break;
      case "branch":
        act("Creating branch", () =>
          git.branchFrom(repo.path, value, spec.commit.hash)
        );
        break;
      case "tag":
        act("Creating tag", () =>
          git.tagCommit(repo.path, value, spec.commit.hash)
        );
        break;
      case "reset":
        act("Resetting", () =>
          git.resetTo(
            repo.path,
            spec.commit.hash,
            value as "soft" | "mixed" | "hard"
          )
        );
        break;
      case "reorder":
        act("Reordering", () =>
          git.reorder(repo.path, spec.commit.hash, value as "up" | "down")
        );
        break;
    }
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

  // Narrowed reorder spec (the union type can't see canUp/canDown).
  const reorderSpec = dialog && dialog.kind === "reorder" ? dialog : null;

  // Case-insensitive match on message, author, or hash.
  const q = filter.trim().toLowerCase();
  const commitsShown = commits.filter(
    (c) =>
      q === "" ||
      c.message.toLowerCase().includes(q) ||
      c.author.toLowerCase().includes(q) ||
      c.shortHash.toLowerCase().includes(q)
  );

  return (
    <div className="history">
      <div className="history-left">
        <div className="changes-filter-bar">
          <div className="filter-input-row">
            <span className="filter-icon" title="Filter commits">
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
            {commits.length} commit{commits.length === 1 ? "" : "s"}
          </div>
        </div>
        <div className="history-list">
          {commits.length === 0 ? (
            <div className="changes-empty">No commits yet.</div>
          ) : commitsShown.length === 0 ? (
            <div className="changes-empty">
              No commits match “{filter.trim()}”.
            </div>
          ) : (
            commitsShown.map((c) => (
              <button
                key={c.hash}
                className={`history-item ${
                  historyCommit?.hash === c.hash ? "selected" : ""
                }`}
                onClick={() => setHistoryCommit(c)}
                onContextMenu={(e) =>
                  openCommitCtx(
                    e,
                    c,
                    commits.findIndex((x) => x.hash === c.hash)
                  )
                }
              >
                <span className="history-msg">{c.message}</span>
                <span className="history-meta">
                  {c.author} · {c.date.slice(0, 10)} · {c.shortHash}
                </span>
              </button>
            ))
          )}
        </div>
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

      {ctx && (
        <div
          className="ctx-menu"
          style={{ top: ctx.y, left: ctx.x }}
        >
          {ctx.unpushed && (
            <>
              <button
                className="ctx-menu-item"
                onClick={() => {
                  const c = ctx.commit;
                  setCtx(null);
                  doAmend(c);
                }}
              >
                Amend commit...
              </button>
              <button
                className="ctx-menu-item"
                onClick={() => {
                  const c = ctx.commit;
                  setCtx(null);
                  doUndo(c);
                }}
              >
                Undo commit...
              </button>
              <div className="ctx-menu-sep" />
            </>
          )}
          <button
            className="ctx-menu-item"
            onClick={() => {
              const c = ctx.commit;
              setCtx(null);
              doReset(c);
            }}
          >
            Reset to commit...
          </button>
          <button
            className="ctx-menu-item"
            onClick={() => {
              const c = ctx.commit;
              setCtx(null);
              doCheckout(c);
            }}
          >
            Checkout commit
          </button>
          <button
            className="ctx-menu-item"
            onClick={() => {
              const idx = commits?.findIndex((x) => x.hash === ctx.commit.hash) ?? 0;
              const c = ctx.commit;
              setCtx(null);
              doReorder(c, idx);
            }}
          >
            Reorder commit
          </button>
          <button
            className="ctx-menu-item"
            onClick={() => {
              const c = ctx.commit;
              setCtx(null);
              doRevert(c);
            }}
          >
            Revert changes in commit
          </button>
          <div className="ctx-menu-sep" />
          <button
            className="ctx-menu-item"
            onClick={() => {
              const c = ctx.commit;
              setCtx(null);
              doBranch(c);
            }}
          >
            Create branch from commit
          </button>
          <button
            className="ctx-menu-item"
            onClick={() => {
              const c = ctx.commit;
              setCtx(null);
              doTag(c);
            }}
          >
            Create Tag...
          </button>
          <button
            className="ctx-menu-item"
            onClick={() => {
              const c = ctx.commit;
              setCtx(null);
              doCherryPick(c);
            }}
          >
            Cherry-pick commit...
          </button>
          <div className="ctx-menu-sep" />
          <button
            className="ctx-menu-item"
            onClick={() => {
              const c = ctx.commit;
              setCtx(null);
              copySha(c);
            }}
          >
            Copy SHA
          </button>
          <button
            className="ctx-menu-item"
            onClick={() => {
              const c = ctx.commit;
              setCtx(null);
              copyTag(c);
            }}
          >
            Copy tag
          </button>
          <button
            className="ctx-menu-item"
            onClick={() => {
              const c = ctx.commit;
              setCtx(null);
              viewOnGithub(c);
            }}
          >
            View on GitHub
          </button>
        </div>
      )}

      {dialog && (
        <PromptDialog
          {...(
            {
              amend: {
                title: "Amend commit",
                message: `Rewrite the message of “${dialog.commit.message}”`,
                input: {
                  initial: dialog.commit.message,
                  submitLabel: "Amend",
                  validate: (v: string) =>
                    v.trim() ? null : "Message cannot be empty",
                },
              },
              branch: {
                title: "Create branch from commit",
                message: `New branch at “${dialog.commit.message}”`,
                input: {
                  placeholder: "Branch name",
                  submitLabel: "Create branch",
                  validate: (v: string) =>
                    v.trim() ? null : "Branch name cannot be empty",
                },
              },
              tag: {
                title: "Create tag",
                message: `Tag pointing at ${dialog.commit.shortHash}`,
                input: {
                  placeholder: "Tag name (e.g. 1.2.0)",
                  submitLabel: "Create tag",
                  validate: (v: string) =>
                    v.trim() ? null : "Tag name cannot be empty",
                },
              },
              reset: {
                title: `Reset to ${dialog.commit.shortHash}`,
                message:
                  "Move the current branch to this commit. Commits after it are no longer on the branch.",
                choices: [
                  {
                    label: "Soft",
                    value: "soft",
                    hint: "Keep all changes staged",
                  },
                  {
                    label: "Mixed",
                    value: "mixed",
                    hint: "Keep changes, unstaged",
                  },
                  {
                    label: "Hard",
                    value: "hard",
                    hint: "Discard all changes after this commit",
                    danger: true,
                  },
                ],
              },
              reorder: {
                title: "Reorder commit",
                message:
                  "Rewrites the SHAs of this commit and the ones above it.",
                choices: [
                  ...(reorderSpec?.canUp
                    ? [
                        {
                          label: "Move up",
                          value: "up",
                          hint: "One step toward the latest commit",
                        },
                      ]
                    : []),
                  ...(reorderSpec?.canDown
                    ? [
                        {
                          label: "Move down",
                          value: "down",
                          hint: "One step toward the older commits",
                        },
                      ]
                    : []),
                ],
              },
            }[dialog.kind]
          )}
          onResolve={onDialogResolve}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
