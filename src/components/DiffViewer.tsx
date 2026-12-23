import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Repo } from "../store/useAppStore";
import { useAppStore } from "../store/useAppStore";
import { git, type DiffLine } from "../lib/git";
import { svn } from "../lib/svn";

interface Props {
  repo: Repo;
  path: string;
  onRefresh: () => void;
}

// Must match the line-height of .diff-row / .diff-textarea in app.css.
const LINE_H = 20;

/**
 * Side-by-side diff: old content on the left, editable new content on the
 * right. The right pane is a transparent textarea sitting on top of a
 * ghost copy of its text, so the line highlights stay pixel-aligned.
 */
export default function DiffViewer({ repo, path, onRefresh }: Props) {
  const status = useAppStore((s) => s.status);
  const setDirtyFile = useAppStore((s) => s.setDirtyFile);
  const showToast = useAppStore((s) => s.showToast);

  const isSvn = repo.kind === "svn";
  const file = status?.files.find((f) => f.path === path);
  const isUntracked = isSvn
    ? file?.worktreeStatus === "?"
    : file?.indexStatus === "?" && file?.worktreeStatus === "?";
  // If a file has both staged and unstaged changes, show the working-tree
  // side (what the user is about to stage next). SVN has no staging.
  const isStaged =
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

  const leftRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const syncing = useRef(false);

  const load = useCallback(async () => {
    try {
      const [diff, newSide, oldSide] = await Promise.all([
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
      // svn produces no diff for unversioned files — highlight them all.
      if (isSvn && isUntracked && diff.length === 0) {
        for (let i = 1; i <= newSide.split("\n").length; i++) adds.add(i);
      }
      setDiffLines(diff);
      setNewText(newSide);
      setOldText(oldSide);
      setAddLines(adds);
      setDelLines(dels);
      setDirty(false);
      setDirtyFile(null);
      setHunkIdx(-1);
    } catch (e) {
      showToast(`Could not load diff: ${String(e)}`);
    } finally {
      setLoaded(true);
    }
  }, [repo.path, path, isSvn, isStaged, isUntracked, showToast, setDirtyFile]);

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
      const ta = taRef.current;
      if (ta) ta.scrollTop = Math.max(0, (line - 4) * LINE_H);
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

  const onLeftScroll = () => {
    const l = leftRef.current;
    if (l && taRef.current && !syncing.current) {
      syncing.current = true;
      taRef.current.scrollTop = l.scrollTop;
      taRef.current.scrollLeft = l.scrollLeft;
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

  const oldLines = oldText.split("\n");
  const newLines = newText.split("\n");

  return (
    <div className="diff-view" onKeyDown={onRootKeyDown}>
      <div className="diff-view-header">
        <span className="diff-view-path">{path}</span>
        <span className="diff-view-mode">
          {isUntracked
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
            {hunkIdx >= 0 ? `${hunkIdx + 1}/${hunkAnchors.length}` : `${hunkAnchors.length} hunks`}
          </span>
          <button
            className="icon-btn"
            title="Next hunk (Ctrl+Alt+↓)"
            onClick={() => jumpHunk(1)}
          >
            ▼
          </button>
        </span>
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
              {oldLines.map((t, i) => (
                <div
                  key={i}
                  className={`diff-row ${delLines.has(i + 1) ? "del" : ""}`}
                >
                  <span className="diff-ln">
                    {delLines.has(i + 1) && <span className="diff-mark">−</span>}
                    {i + 1}
                  </span>
                  <span className="diff-text">{t || " "}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Right pane: new content, editable */}
          <div className="diff-pane diff-pane-edit">
            <div
              className="diff-rows diff-rows-ghost"
              style={{
                transform: `translate(${-scroll.x}px, ${-scroll.y}px)`,
              }}
            >
              {newLines.map((t, i) => (
                <div
                  key={i}
                  className={`diff-row ${addLines.has(i + 1) ? "add" : ""} ${
                    flashLine === i + 1 ? "flash" : ""
                  }`}
                >
                  <span className="diff-ln">
                    {addLines.has(i + 1) && <span className="diff-mark">+</span>}
                    {i + 1}
                  </span>
                  <span className="diff-text" aria-hidden="true">
                    {t || " "}
                  </span>
                </div>
              ))}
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
        </div>
      )}
    </div>
  );
}
