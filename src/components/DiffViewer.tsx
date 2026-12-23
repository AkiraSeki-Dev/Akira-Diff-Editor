import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Repo } from "../store/useAppStore";
import { useAppStore } from "../store/useAppStore";
import { git, type DiffLine } from "../lib/git";
import { svn } from "../lib/svn";
import ImageDiffView, { isImagePath } from "./ImageDiffView";

interface Props {
  repo: Repo;
  path: string;
  onRefresh: () => void;
  /** When set, show the file as it was at this commit (read-only). */
  commit?: { hash: string };
}

// Must match the line-height of .diff-row / .diff-textarea in app.css.
const LINE_H = 20;

/**
 * Side-by-side diff: old content on the left, editable new content on the
 * right. The right pane is a transparent textarea sitting on top of a
 * ghost copy of its text, so the line highlights stay pixel-aligned.
 *
 * Changed lines carry a "- " / "+ " prefix in the text column, and a
 * checkbox in the gutter so individual lines (or a whole side via the
 * "all" buttons) can be discarded, like GitHub Desktop.
 */
export default function DiffViewer({ repo, path, onRefresh, commit }: Props) {
  const status = useAppStore((s) => s.status);
  const setDirtyFile = useAppStore((s) => s.setDirtyFile);
  const showToast = useAppStore((s) => s.showToast);
  const merge = useAppStore((s) => s.merge);

  const isSvn = repo.kind === "svn";
  const file = status?.files.find((f) => f.path === path);
  // Commit mode is read-only history — no working-tree semantics.
  const isUntracked = !commit &&
    (isSvn
      ? file?.worktreeStatus === "?"
      : file?.indexStatus === "?" && file?.worktreeStatus === "?");
  // If a file has both staged and unstaged changes, show the working-tree
  // side (what the user is about to stage next). SVN has no staging.
  const isStaged =
    !commit &&
    !isSvn &&
    !isUntracked &&
    !!file &&
    file.indexStatus !== " " &&
    file.worktreeStatus === " ";

  const [oldText, setOldText] = useState("");
  const [newText, setNewText] = useState("");
  const [diffLines, setDiffLines] = useState<DiffLine[]>([]);
  const [addLines, setAddLines] = useState<Set<number>>(new Set());
  const [delLines, setDelLines] = useState<Set<number>>(new Set());
  const [loaded, setLoaded] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [scroll, setScroll] = useState({ y: 0, x: 0 });
  const [hunkIdx, setHunkIdx] = useState(-1);
  const [flashLine, setFlashLine] = useState<number | null>(null);
  // Line numbers selected for discard.
  const [selAdd, setSelAdd] = useState<Set<number>>(new Set());
  const [selDel, setSelDel] = useState<Set<number>>(new Set());
  // Hover preview: a single line (line-number box) or a whole block
  // (far-left edge strip), GitHub Desktop style.
  const [hover, setHover] = useState<{
    side: "add" | "del";
    lines: Set<number>;
  } | null>(null);

  const leftRef = useRef<HTMLDivElement>(null);
  const rightRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const syncing = useRef(false);

  const isImage = isImagePath(path);
  // A conflicted file gets a guidance pane instead of a (combined) diff.
  const isConflict =
    !commit && (merge?.conflicts.includes(path) ?? false);

  const load = useCallback(async () => {
    // Binary files don't go through the text diff pipeline.
    if (isImage || isConflict) {
      setLoaded(true);
      return;
    }
    try {
      const [diff, newSide, oldSide] = commit
        ? isSvn
          ? await Promise.all([
              svn.revisionFileDiff(repo.path, commit.hash, path),
              svn
                .revisionFileContent(repo.path, commit.hash, path)
                .catch(() => ""),
              Number(commit.hash) > 1
                ? svn
                    .revisionFileContent(
                      repo.path,
                      String(Number(commit.hash) - 1),
                      path
                    )
                    .catch(() => "")
                : Promise.resolve(""),
            ])
          : await Promise.all([
              git.commitFileDiff(repo.path, commit.hash, path),
              git.refFile(repo.path, commit.hash, path).catch(() => ""),
              git.refFile(repo.path, `${commit.hash}^`, path).catch(() => ""),
            ])
        : await Promise.all([
            isSvn
              ? svn.diffFile(repo.path, path)
              : git.diffFile(repo.path, path, isStaged, !!isUntracked),
            isSvn
              ? svn.fileContent(repo.path, path, "worktree").catch(() => "")
              : git.fileContent(repo.path, path, isUntracked ? "worktree" : isStaged ? "index" : "worktree").catch(
                  () => ""
                ),
            isUntracked
              ? Promise.resolve("")
              : isSvn
                ? svn.fileContent(repo.path, path, "base").catch(() => "")
                : git.fileContent(repo.path, path, isStaged ? "head" : "index").catch(
                    () => ""
                  ),
          ]);
      const adds = new Set<number>();
      const dels = new Set<number>();
      for (const l of diff) {
        if (l.kind === "add" && l.newLine != null) adds.add(l.newLine);
        if (l.kind === "del" && l.oldLine != null) dels.add(l.oldLine);
      }
      setDiffLines(diff);
      setNewText(newSide);
      setOldText(oldSide);
      setAddLines(adds);
      setDelLines(dels);
      setDirty(false);
      setDirtyFile(null);
      setHunkIdx(-1);
      setSelAdd(new Set());
      setSelDel(new Set());
      setHover(null);
    } catch (e) {
      showToast(`Could not load diff: ${String(e)}`);
    } finally {
      setLoaded(true);
    }
  }, [commit, repo.path, path, isSvn, isStaged, isUntracked, isImage, isConflict, showToast, setDirtyFile]);

  useEffect(() => {
    setLoaded(false);
    load();
  }, [load]);

  // Clear the dirty flag if this file is closed without saving.
  useEffect(
    () => () => {
      useAppStore.getState().setDirtyFile(null);
    },
    []
  );

  // 1-based new-file line where each hunk begins (prefer the first added
  // line of the hunk so the jump lands on the change itself).
  const hunkAnchors = useMemo(() => {
    const anchors: number[] = [];
    for (let i = 0; i < diffLines.length; i++) {
      if (diffLines[i].kind !== "hunk") continue;
      let a = (diffLines[i].newLine ?? 0) + 1;
      for (let j = i + 1; j < diffLines.length; j++) {
        if (diffLines[j].kind === "hunk") break;
        const nl = diffLines[j].newLine;
        if (diffLines[j].kind === "add" && nl != null) {
          a = nl;
          break;
        }
      }
      anchors.push(a);
    }
    return anchors;
  }, [diffLines]);

  const jumpHunk = useCallback(
    (dir: 1 | -1) => {
      if (hunkAnchors.length === 0) return;
      const next =
        hunkIdx === -1
          ? dir === 1
            ? 0
            : hunkAnchors.length - 1
          : Math.min(hunkAnchors.length - 1, Math.max(0, hunkIdx + dir));
      setHunkIdx(next);
      const line = hunkAnchors[next];
      const target = commit ? rightRef.current : taRef.current;
      if (target) target.scrollTop = Math.max(0, (line - 4) * LINE_H);
      setFlashLine(line);
      window.setTimeout(() => setFlashLine((v) => (v === line ? null : v)), 700);
    },
    [hunkAnchors, hunkIdx]
  );

  const onRootKeyDown = (e: React.KeyboardEvent) => {
    if (!(e.ctrlKey && e.altKey)) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      jumpHunk(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      jumpHunk(-1);
    }
  };

  const onTaScroll = (e: React.UIEvent<HTMLTextAreaElement>) => {
    const t = e.currentTarget;
    setScroll({ y: t.scrollTop, x: t.scrollLeft });
    if (leftRef.current && !syncing.current) {
      syncing.current = true;
      leftRef.current.scrollTop = t.scrollTop;
      leftRef.current.scrollLeft = t.scrollLeft;
      requestAnimationFrame(() => (syncing.current = false));
    }
  };

  // In commit mode the right pane is a plain scroller (rightRef), in
  // working-copy mode it's the textarea (taRef).
  const rightScroller = () =>
    (commit ? rightRef : taRef).current as
      | HTMLDivElement
      | HTMLTextAreaElement
      | null;

  const onLeftScroll = () => {
    const l = leftRef.current;
    const r = rightScroller();
    if (l && r && !syncing.current) {
      syncing.current = true;
      r.scrollTop = l.scrollTop;
      r.scrollLeft = l.scrollLeft;
      requestAnimationFrame(() => (syncing.current = false));
    }
  };

  const onRightScroll = () => {
    const r = rightScroller();
    const l = leftRef.current;
    if (r && l && !syncing.current) {
      syncing.current = true;
      l.scrollTop = r.scrollTop;
      l.scrollLeft = r.scrollLeft;
      requestAnimationFrame(() => (syncing.current = false));
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      await (isSvn
        ? svn.saveFile(repo.path, path, newText)
        : git.saveFile(repo.path, path, newText));
      setDirty(false);
      setDirtyFile(null);
      showToast(`Saved ${path}`);
      onRefresh();
      load();
    } catch (e) {
      showToast(`Save failed: ${String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const revert = async () => {
    if (
      !window.confirm(
        `Discard unsaved changes to ${path}? The file will be reloaded from disk.`
      )
    )
      return;
    setDirty(false);
    setDirtyFile(null);
    load();
  };

  // ----- line selection / discard -------------------------------------

  const selCount = selAdd.size + selDel.size;

  const toggleSel = (side: "add" | "del", n: number) => {
    const up = (prev: Set<number>) => {
      const s = new Set(prev);
      if (s.has(n)) s.delete(n);
      else s.add(n);
      return s;
    };
    if (side === "add") setSelAdd(up);
    else setSelDel(up);
  };

  /** Maximal run of consecutive changed line numbers containing `n`. */
  const blockOf = (set: Set<number>, n: number): Set<number> => {
    const out = new Set<number>([n]);
    for (let x = n + 1; set.has(x); x++) out.add(x);
    for (let x = n - 1; set.has(x); x--) out.add(x);
    return out;
  };

  /** Toggle a whole block: all selected -> clear, otherwise select. */
  const toggleBlock = (side: "add" | "del", block: Set<number>) => {
    const up = (prev: Set<number>) => {
      const all = [...block].every((n) => prev.has(n));
      const s = new Set(prev);
      for (const n of block) {
        if (all) s.delete(n);
        else s.add(n);
      }
      return s;
    };
    if (side === "add") setSelAdd(up);
    else setSelDel(up);
  };

  const toggleAll = (side: "add" | "del") => {
    if (side === "add") {
      const all = addLines.size > 0 && selAdd.size === addLines.size;
      setSelAdd(all ? new Set() : new Set(addLines));
    } else {
      const all = delLines.size > 0 && selDel.size === delLines.size;
      setSelDel(all ? new Set() : new Set(delLines));
    }
  };

  /**
   * Rebuild the new-side content with the selected added lines removed and
   * the selected deleted lines restored, walking the diff in order.
   */
  const rebuild = () => {
    const oldArr = oldText.split("\n");
    const newArr = newText.split("\n");
    const out: string[] = [];
    for (const l of diffLines) {
      if (l.kind === "hunk" || l.kind === "note") continue;
      if (l.kind === "context") {
        const nl = l.newLine;
        const ol = l.oldLine;
        out.push(
          nl != null
            ? newArr[nl - 1] ?? ""
            : ol != null
              ? oldArr[ol - 1] ?? ""
              : l.text
        );
      } else if (l.kind === "add") {
        const nl = l.newLine;
        if (nl != null && !selAdd.has(nl)) out.push(newArr[nl - 1] ?? "");
      } else if (l.kind === "del") {
        const ol = l.oldLine;
        if (ol != null && selDel.has(ol)) out.push(oldArr[ol - 1] ?? "");
      }
    }
    let s = out.join("\n");
    if (out.length > 0 && newText.endsWith("\n")) s += "\n";
    return s;
  };

  const discardSelected = async () => {
    if (selCount === 0) return;
    if (dirty) {
      showToast("Save or revert your edits first, then discard lines");
      return;
    }
    try {
      const next = rebuild();
      await (isSvn
        ? svn.saveFile(repo.path, path, next)
        : git.saveFile(repo.path, path, next));
      showToast(
        `Discarded ${selCount} line${selCount === 1 ? "" : "s"} in ${path}`
      );
      setSelAdd(new Set());
      setSelDel(new Set());
      onRefresh();
      load();
    } catch (e) {
      showToast(`Discard failed: ${String(e)}`);
    }
  };

  // A merge-conflicted file: guide the user through resolving it.
  if (isConflict) {
    return (
      <div className="diff-view">
        <div className="diff-view-header">
          <span className="diff-view-path">{path}</span>
          <span className="diff-view-mode">Merge conflict</span>
        </div>
        <div className="diff-conflict">
          <div className="diff-conflict-title">
            This file has merge conflicts
          </div>
          <p>
            Git couldn&apos;t merge this file automatically. Double-click the
            file row on the left to open it in your editor, remove the{" "}
            <code>&lt;&lt;&lt;&lt;&lt;&lt;&lt; / ======= / &gt;&gt;&gt;&gt;&gt;&gt;&gt;</code>{" "}
            markers (keeping the code you want), save — then right-click the
            row → <b>Mark conflict resolved</b>.
          </p>
          <p>
            The app re-checks the file for leftover markers before it accepts
            the file as resolved.
          </p>
        </div>
      </div>
    );
  }

  // Image files get the 2-up preview instead of the text diff.
  if (isImage) {
    return (
      <div className="diff-view">
        <div className="diff-view-header">
          <span className="diff-view-path">{path}</span>
          <span className="diff-view-mode">
            {commit
              ? `Commit ${commit.hash.slice(0, 7)} (read-only)`
              : isUntracked
                ? "New file"
                : "Image"}
          </span>
        </div>
        <ImageDiffView
          repo={repo}
          path={path}
          commit={commit}
          isSvn={isSvn}
          isStaged={!!isStaged}
          isUntracked={!!isUntracked}
        />
      </div>
    );
  }

  const oldLines = oldText.split("\n");
  const newLines = newText.split("\n");

  return (
    <div className="diff-view" onKeyDown={onRootKeyDown}>
      <div className="diff-view-header">
        <span className="diff-view-path">{path}</span>
        <span className="diff-view-mode">
          {commit
            ? `Commit ${commit.hash.slice(0, 7)} (read-only)`
            : isUntracked
              ? isSvn
                ? "Unversioned file"
                : "New file"
              : isStaged
                ? "Staged changes"
                : isSvn
                  ? "Working copy changes"
                  : "Working changes"}
        </span>
        {dirty && <span className="diff-unsaved">● Unsaved</span>}
        <span className="diff-hunknav">
          <button
            className="icon-btn"
            title="Previous hunk (Ctrl+Alt+↑)"
            onClick={() => jumpHunk(-1)}
          >
            ▲
          </button>
          <span className="diff-hunkcount">
            {hunkIdx >= 0
              ? `${hunkIdx + 1}/${hunkAnchors.length}`
              : `${hunkAnchors.length} hunks`}
          </span>
          <button
            className="icon-btn"
            title="Next hunk (Ctrl+Alt+↓)"
            onClick={() => jumpHunk(1)}
          >
            ▼
          </button>
        </span>
        {!commit && delLines.size > 0 && (
          <button
            className={`btn btn-ghost btn-sm diff-allbtn ${
              selDel.size === delLines.size && delLines.size > 0
                ? "active"
                : ""
            }`}
            onClick={() => toggleAll("del")}
            title="Select (or deselect) all deleted lines"
          >
            − all
          </button>
        )}
        {!commit && addLines.size > 0 && (
          <button
            className={`btn btn-ghost btn-sm diff-allbtn ${
              selAdd.size === addLines.size && addLines.size > 0
                ? "active"
                : ""
            }`}
            onClick={() => toggleAll("add")}
            title="Select (or deselect) all added lines"
          >
            + all
          </button>
        )}
        {selCount > 0 && (
          <button
            className="btn btn-sm diff-discard-btn"
            onClick={discardSelected}
            disabled={dirty}
            title={
              dirty
                ? "Save or revert your edits first"
                : "Remove the selected added lines and restore the selected deleted lines"
            }
          >
            Discard ({selCount})
          </button>
        )}
        {dirty && (
          <button
            className="btn btn-ghost btn-sm"
            onClick={revert}
            title="Reload the file from disk, discarding your edits"
          >
            Revert
          </button>
        )}
        {dirty && (
          <button
            className="btn btn-primary btn-sm"
            onClick={save}
            disabled={saving}
          >
            {saving ? "Saving…" : "Save"}
          </button>
        )}
      </div>

      {!loaded ? (
        <div className="diff-placeholder">Loading…</div>
      ) : (
        <div className="diff-split">
          {/* Left pane: old content, read-only */}
          <div
            className="diff-pane"
            ref={leftRef}
            onScroll={onLeftScroll}
          >
            <div className="diff-rows">
              {oldLines.map((t, i) => {
                const isDel = delLines.has(i + 1);
                const isSel = selDel.has(i + 1);
                const isHov =
                  hover?.side === "del" && hover.lines.has(i + 1);
                return (
                  <div
                    key={i}
                    className={`diff-row ${isDel ? "del clickable" : ""} ${
                      isSel ? "sel" : ""
                    } ${isHov ? "hov" : ""}`}
                    onClick={isDel ? () => toggleSel("del", i + 1) : undefined}
                    title={
                      isDel
                        ? "Click to select — discarding restores this line"
                        : undefined
                    }
                  >
                    {isDel && (
                      <span
                        className="diff-edge"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleBlock("del", blockOf(delLines, i + 1));
                        }}
                        onMouseEnter={() =>
                          setHover({
                            side: "del",
                            lines: blockOf(delLines, i + 1),
                          })
                        }
                        onMouseLeave={() => setHover(null)}
                        title="Click to select the whole block of changed lines"
                      />
                    )}
                    <span
                      className={`diff-ln ${isDel ? "ln-click" : ""}`}
                      onMouseEnter={
                        isDel
                          ? () =>
                              setHover({
                                side: "del",
                                lines: new Set([i + 1]),
                              })
                          : undefined
                      }
                      onMouseLeave={isDel ? () => setHover(null) : undefined}
                    >
                      {i + 1}
                    </span>
                    <span className="diff-text">
                      {isDel ? "- " : "  "}
                      {t}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {commit ? (
            /* Commit mode: plain read-only pane, scrolls with the left. */
            <div
              className="diff-pane diff-pane-edit"
              ref={rightRef}
              onScroll={onRightScroll}
            >
              <div className="diff-rows">
                {newLines.map((t, i) => {
                  const isAdd = addLines.has(i + 1);
                  return (
                    <div
                      key={i}
                      className={`diff-row ${isAdd ? "add" : ""} ${
                        flashLine === i + 1 ? "flash" : ""
                      }`}
                    >
                      <span className="diff-ln">{i + 1}</span>
                      <span className="diff-text">
                        {isAdd ? "+ " : "  "}
                        {t}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
          /* Working-copy mode: editable */
          <div className="diff-pane diff-pane-edit">
            <div
              className="diff-rows diff-rows-ghost"
              style={{
                transform: `translate(${-scroll.x}px, ${-scroll.y}px)`,
              }}
            >
              {newLines.map((t, i) => {
                const isAdd = addLines.has(i + 1);
                const isSel = selAdd.has(i + 1);
                const isHov =
                  hover?.side === "add" && hover.lines.has(i + 1);
                return (
                  <div
                    key={i}
                    className={`diff-row ${isAdd ? "add" : ""} ${
                      flashLine === i + 1 ? "flash" : ""
                    } ${isSel ? "sel" : ""} ${isHov ? "hov" : ""}`}
                  >
                    {isAdd && (
                      <span
                        className="diff-edge"
                        onClick={() =>
                          toggleBlock("add", blockOf(addLines, i + 1))
                        }
                        onMouseEnter={() =>
                          setHover({
                            side: "add",
                            lines: blockOf(addLines, i + 1),
                          })
                        }
                        onMouseLeave={() => setHover(null)}
                        title="Click to select the whole block of changed lines"
                      />
                    )}
                    <span
                      className={`diff-ln ${isAdd ? "ln-click" : ""}`}
                      onClick={
                        isAdd ? () => toggleSel("add", i + 1) : undefined
                      }
                      onMouseEnter={
                        isAdd
                          ? () =>
                              setHover({
                                side: "add",
                                lines: new Set([i + 1]),
                              })
                          : undefined
                      }
                      onMouseLeave={isAdd ? () => setHover(null) : undefined}
                      title={
                        isAdd
                          ? "Click to select — discarding removes this line"
                          : undefined
                      }
                    >
                      {i + 1}
                    </span>
                    <span className="diff-text" aria-hidden="true">
                      {isAdd ? "+ " : "  "}
                      {t}
                    </span>
                  </div>
                );
              })}
            </div>
            <textarea
              ref={taRef}
              className="diff-textarea"
              value={newText}
              onChange={(e) => {
                setNewText(e.target.value);
                if (!dirty) {
                  setDirty(true);
                  setDirtyFile(path);
                }
              }}
              onScroll={onTaScroll}
              wrap="off"
              spellCheck={false}
              placeholder="(empty file)"
            />
          </div>
          )}
        </div>
      )}
    </div>
  );
}
