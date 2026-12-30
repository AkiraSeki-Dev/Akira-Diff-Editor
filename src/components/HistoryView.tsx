import { useEffect, useState } from "react";
import type { Repo } from "../store/useAppStore";
import { useAppStore } from "../store/useAppStore";
import { git } from "../lib/git";
import { svn } from "../lib/svn";
import { keysInText } from "../lib/jira";
import { ticketUrl } from "../lib/ai";
import type { Commit, TagInfo } from "../lib/git";
import { startColResize } from "../lib/resize";
import PromptDialog from "./PromptDialog";
import ReleaseDialog from "./ReleaseDialog";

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
  const histListWidth = useAppStore((s) => s.histListWidth);
  const setHistListWidth = useAppStore((s) => s.setHistListWidth);
  const [commits, setCommits] = useState<Commit[] | null>(null);
  // SVN: filter the revision list (revision number, message or author).
  const [histSearch, setHistSearch] = useState("");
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
  // Commit being offered as a release target (Publish GitHub release…).
  const [releaseFor, setReleaseFor] = useState<Commit | null>(null);
  // All local tags — used for the tag pills on commit rows.
  const [tags, setTags] = useState<TagInfo[]>([]);

  useEffect(() => {
    setCommits(null);
    (isSvn
      ? svn.log(repo.path, 200)
      : git.log(repo.path, 200)
    )
      .then(setCommits)
      .catch((e) => showToast(`Could not load history: ${String(e)}`));
    if (!isSvn) git.tags(repo.path).then(setTags).catch(() => {});
  }, [repo.path, isSvn, showToast]);

  // First tag pointing at each commit (tags arrive newest first).
  const tagByCommit = new Map<string, string>();
  for (const t of tags) if (!tagByCommit.has(t.commit)) tagByCommit.set(t.commit, t.name);
  const tagOf = (hash: string) => tagByCommit.get(hash) ?? null;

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

  const reloadCommits = () => {
    const log = (isSvn ? svn.log(repo.path, 200) : git.log(repo.path, 200))
      .then(setCommits)
      .catch(() => {});
    if (!isSvn) {
      git.tags(repo.path).then(setTags).catch(() => {});
    }
    return log;
  };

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
    e.preventDefault();
    e.stopPropagation();
    setCtxFile(null);
    setCtx({
      x: Math.min(e.clientX, window.innerWidth - 240),
      y: Math.min(e.clientY, window.innerHeight - 430),
      commit: c,
      unpushed: !isSvn && idx < ahead,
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
  // SVN: move the whole working copy to that revision.
  const doCheckoutRev = (c: Commit) =>
    act(`Checking out ${c.shortHash}`, async () => {
      const rev = await svn.checkoutRev(repo.path, c.hash);
      showToast(`Working copy at r${rev}`);
    });
  const copyRev = (c: Commit) =>
    navigator.clipboard
      .writeText(c.hash)
      .then(() => showToast("Revision number copied"))
      .catch(() => showToast("Could not copy to clipboard"));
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

  // SVN search: "1234" and "r1234" both find revision 1234; anything
  // else matches message/author.
  const q = histSearch.trim().toLowerCase();
  const revNum = q.replace(/^r/i, "");
  const visibleCommits =
    q === ""
      ? commits
      : commits.filter(
          (c) =>
            `${c.hash} ${c.shortHash} ${c.message} ${c.author}`
              .toLowerCase()
              .includes(q) || (revNum !== q && c.hash.includes(revNum))
        );

  const startHistResize = (e: React.PointerEvent) => {
    // Parent is the .history row; keep at least 160px for the file column.
    const row = e.currentTarget.parentElement;
    startColResize(e, {
      min: 120,
      max: (row?.clientWidth ?? 400) - 160,
      get: () => histListWidth,
      set: setHistListWidth,
    });
  };

  return (
    <div className="history">
      {/* SVN: revision search in the same slot as the Changes filter. */}
      {isSvn && (
        <div className="hist-search-bar">
          <input
            placeholder="Search revisions…"
            value={histSearch}
            onChange={(e) => setHistSearch(e.target.value)}
          />
        </div>
      )}
      <div className="hist-cols">
      {/* Commits / Revisions column */}
      <div className="history-col history-commits-col">
        <div className="hist-col-head">
          {isSvn ? "Revisions" : "Commits"}
        </div>
        <div className="history-list">
          {visibleCommits.length === 0 ? (
            <div className="changes-empty">
              {commits.length === 0
                ? isSvn
                  ? "No revisions yet."
                  : "No commits yet."
                : "Nothing matches your search."}
            </div>
          ) : (
            visibleCommits.map((c, i) => (
              <button
                key={c.hash}
                className={`history-item ${
                  historyCommit?.hash === c.hash ? "selected" : ""
                }`}
                onClick={() => {
                  // Drop the previous revision's files so the columns
                  // show "Loading…" instead of a stale empty state.
                  setHistoryFiles(null);
                  setHistoryCommit(c);
                }}
                onContextMenu={(e) => openCommitCtx(e, c, i)}
              >
                <span className="history-msg">
                  {c.message}
                  {tagOf(c.hash) && (
                    <span className="hist-tag" title={`Tag ${tagOf(c.hash)}`}>
                      {tagOf(c.hash)}
                    </span>
                  )}
                </span>
                <span className="history-meta">
                  {isSvn ? (
                    <>
                      <span className="hist-rev">{c.shortHash}</span>
                      {c.author} · {c.date.slice(0, 10)}
                    </>
                  ) : (
                    <>
                      {c.author} · {c.date.slice(0, 10)} · {c.shortHash}
                    </>
                  )}
                  {keysInText(c.message).map((k) => (
                    <span
                      key={k}
                      className="hist-jira"
                      title={`Open ${k} in Jira`}
                      onClick={(e) => {
                        e.stopPropagation();
                        git.openUrl(ticketUrl(k)).catch(() => {});
                      }}
                    >
                      {k}
                    </span>
                  ))}
                </span>
              </button>
            ))
          )}
        </div>
      </div>

      {/* Changed files of the selected commit */}
      <div className="history-col history-files-col">
        <div className="hist-col-head">Files changed</div>
        <div className="history-files">
          {!historyCommit ? (
            <div className="changes-empty">
              Select a {isSvn ? "revision" : "commit"} to see its files.
            </div>
          ) : historyFiles === null ? (
            <div className="changes-empty">Loading…</div>
          ) : historyFiles.length === 0 ? (
            <div className="changes-empty">No files changed.</div>
          ) : (
            (historyFiles ?? []).map((f) => (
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
            ))
          )}
        </div>
      </div>

      {/* Invisible full-height drag handle centred on the divider line. */}
      <div
        className="pane-resizer edge-resizer hist-edge"
        title="Drag to resize"
        onPointerDown={startHistResize}
      />
      </div>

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

      {ctx && isSvn && (
        <div
          className="ctx-menu"
          style={{ top: ctx.y, left: ctx.x }}
        >
          <button
            className="ctx-menu-item"
            onClick={() => {
              const c = ctx.commit;
              setCtx(null);
              doCheckoutRev(c);
            }}
          >
            Check out {ctx.commit.shortHash}
          </button>
          <button
            className="ctx-menu-item"
            onClick={() => {
              const c = ctx.commit;
              setCtx(null);
              copyRev(c);
            }}
          >
            Copy revision number
          </button>
        </div>
      )}

      {ctx && !isSvn && (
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
              setReleaseFor(c);
            }}
          >
            Publish GitHub release...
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

      {releaseFor && (
        <ReleaseDialog
          repo={repo}
          commit={releaseFor}
          onClose={() => setReleaseFor(null)}
          onDone={() => {
            reloadCommits();
            onRefresh();
          }}
        />
      )}
    </div>
  );
}
