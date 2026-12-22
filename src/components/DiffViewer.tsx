import { useCallback, useEffect, useRef, useState } from "react";
import type { Repo } from "../store/useAppStore";
import { useAppStore } from "../store/useAppStore";
import { git } from "../lib/git";

interface Props {
  repo: Repo;
  path: string;
  onRefresh: () => void;
}

/**
 * Side-by-side diff: old content on the left, editable new content on the
 * right. The right pane is a transparent textarea sitting on top of a
 * ghost copy of its text, so the line highlights stay pixel-aligned.
 */
export default function DiffViewer({ repo, path, onRefresh }: Props) {
  const status = useAppStore((s) => s.status);
  const showToast = useAppStore((s) => s.showToast);

  const file = status?.files.find((f) => f.path === path);
  const isUntracked =
    file?.indexStatus === "?" && file?.worktreeStatus === "?";
  // If a file has both staged and unstaged changes, show the working-tree
  // side (what the user is about to stage next).
  const isStaged =
    !isUntracked && !!file && file.indexStatus !== " " && file.worktreeStatus === " ";

  const [oldText, setOldText] = useState("");
  const [newText, setNewText] = useState("");
  const [addLines, setAddLines] = useState<Set<number>>(new Set());
  const [delLines, setDelLines] = useState<Set<number>>(new Set());
  const [loaded, setLoaded] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [scroll, setScroll] = useState({ y: 0, x: 0 });

  const leftRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const syncing = useRef(false);

  const load = useCallback(async () => {
    try {
      const [diff, newSide, oldSide] = await Promise.all([
        git.diffFile(repo.path, path, isStaged, !!isUntracked),
        git.fileContent(repo.path, path, isUntracked ? "worktree" : isStaged ? "index" : "worktree").catch(
          () => ""
        ),
        isUntracked
          ? Promise.resolve("")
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
      setNewText(newSide);
      setOldText(oldSide);
      setAddLines(adds);
      setDelLines(dels);
      setDirty(false);
    } catch (e) {
      showToast(`Could not load diff: ${String(e)}`);
    } finally {
      setLoaded(true);
    }
  }, [repo.path, path, isStaged, isUntracked, showToast]);

  useEffect(() => {
    setLoaded(false);
    load();
  }, [load]);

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
      await git.saveFile(repo.path, path, newText);
      setDirty(false);
      showToast(`Saved ${path}`);
      onRefresh();
      load();
    } catch (e) {
      showToast(`Save failed: ${String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const oldLines = oldText.split("\n");
  const newLines = newText.split("\n");

  return (
    <div className="diff-view">
      <div className="diff-view-header">
        <span className="diff-view-path">{path}</span>
        <span className="diff-view-mode">
          {isUntracked
            ? "New file"
            : isStaged
              ? "Staged changes"
              : "Working changes"}
        </span>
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
                  <span className="diff-ln">{i + 1}</span>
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
                  className={`diff-row ${addLines.has(i + 1) ? "add" : ""}`}
                >
                  <span className="diff-ln">{i + 1}</span>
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
                setDirty(true);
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
