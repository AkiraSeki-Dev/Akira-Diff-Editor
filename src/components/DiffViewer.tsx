import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Repo } from "../store/useAppStore";
import { useAppStore } from "../store/useAppStore";
import { git, type DiffLine } from "../lib/git";
import { svn } from "../lib/svn";
import { wordRanges, matchRuns, type CharRange } from "../lib/worddiff";
import ImageDiffView, { isImagePath } from "./ImageDiffView";

interface Props {
  repo: Repo;
  path: string;
  onRefresh: () => void;
  /** When set, show the file as it was at this commit (read-only). */
  commit?: { hash: string };
}

// Must match the line-height of .diff-row / .diff-input in app.css.
const LINE_H = 20;

type Side = "add" | "del";

/**
 * Side-by-side diff, GitHub Desktop layout: old content on the left, a
 * center gutter (line numbers + selection boxes), and the editable new
 * content on the right.
 *
 * All three columns render the same aligned row model, so a changed line
 * sits on one row (old left, new right) and a line that only exists on
 * one side shows an empty bar on the other — the panes never drift. The
 * right pane is one input per line (Enter inserts a line below,
 * Backspace at an empty caret deletes the line); only the right pane has
 * a visible scrollbar and it drives the left pane and gutter.
 *
 * Performance: rows are memoized and all click/hover/key interaction is
 * delegated to the pane container (data-* lookups), so an edit or hover
 * only re-renders the rows whose props actually changed. The aligned
 * model depends on the diff + line counts only, so typing inside a line
 * never restructures the view.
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
  // The right side's text as it was at load — word ranges are cached from
  // it; an edited line re-derives its ranges live against the old line.
  const [loadedNewText, setLoadedNewText] = useState("");
  const [diffLines, setDiffLines] = useState<DiffLine[]>([]);
  const [addLines, setAddLines] = useState<Set<number>>(new Set());
  const [delLines, setDelLines] = useState<Set<number>>(new Set());
  const [loaded, setLoaded] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [hunkIdx, setHunkIdx] = useState(-1);
  const [flashLine, setFlashLine] = useState<number | null>(null);
  // Line numbers selected for discard.
  const [selAdd, setSelAdd] = useState<Set<number>>(new Set());
  const [selDel, setSelDel] = useState<Set<number>>(new Set());
  // Hover preview: a range of changed lines (single line or whole block),
  // GitHub Desktop style. Primitives so memoized rows can bail out.
  const [hover, setHover] = useState<{
    side: Side;
    start: number;
    end: number;
  } | null>(null);
  // Collapse long runs of unchanged lines into expandable bars so big files
  // stay navigable (GitHub Desktop style). `expGaps` holds the gap indexes
  // the user has individually expanded.
  const [collapse, setCollapse] = useState(true);
  const [expGaps, setExpGaps] = useState<Set<number>>(new Set());

  const leftRef = useRef<HTMLDivElement>(null);
  const rightRef = useRef<HTMLDivElement>(null);
  // Center gutter (line numbers + checkboxes). 1:1 with the left pane's
  // rows, so it is always a plain pixel copy of the left scroll offset.
  const gutterRef = useRef<HTMLDivElement>(null);
  const syncing = useRef(false);
  // The right pane's line inputs, keyed by new-file line number — used for
  // Enter/Backspace/arrow focus jumps between rows.
  const inputRefs = useRef<Map<number, HTMLInputElement>>(new Map());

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
      setLoadedNewText(newSide);
      setOldText(oldSide);
      setAddLines(adds);
      setDelLines(dels);
      setDirty(false);
      setDirtyFile(null);
      setHunkIdx(-1);
      setSelAdd(new Set());
      setSelDel(new Set());
      setHover(null);
      // The right pane's line inputs remount below — drop stale handles.
      inputRefs.current.clear();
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

  const oldLines = useMemo(() => oldText.split("\n"), [oldText]);
  const newLines = useMemo(() => newText.split("\n"), [newText]);
  const loadedNewLines = useMemo(
    () => loadedNewText.split("\n"),
    [loadedNewText]
  );

  // ----- aligned render model ---------------------------------------------
  // The diff is sparse (-U3), but its hunk headers carry line numbers, so
  // the unchanged stretches between hunks can be reconstructed: the whole
  // file becomes a sequence of aligned rows, each pairing an old line and a
  // new line (either side null where that side has no line there). Both
  // panes render from this shared model, so left and right stay row-aligned
  // (empty filler rows on the shorter side, GitHub Desktop style) and long
  // context runs can collapse into an expandable bar.

  // `g` marks rows synthesized from the inter-hunk gaps (vs. context lines
  // inside a hunk) — only pure gap runs are collapsible, so the few context
  // lines around each change stay visible in focus mode.
  //
  // A row with BOTH o and n is either unchanged context or a changed pair
  // (old line k shown opposite new line m on the same row, GitHub Desktop
  // style). Runs of dels/adds are paired by word similarity (matchRuns —
  // the same pairing the word highlighting uses); unpaired lines keep a
  // null on the other side.
  type AlnRow = {
    o: number | null;
    n: number | null;
    g?: boolean;
    /** "\ No newline at end of file" marker attached to this row. */
    note?: string;
    noteSide?: "l" | "r" | "b";
  };
  type ViewItem =
    | {
        t: "row";
        o: number | null;
        n: number | null;
        note?: string;
        noteSide?: "l" | "r" | "b";
        key: string;
      }
    | {
        t: "gap";
        idx: number;
        start: number; // index into `aligned`
        count: number;
        key: string;
      };
  const GAP_MIN = 8; // context runs longer than this become a collapsible bar

  const oldLen = oldLines.length;
  const newLen = newLines.length;

  const aligned = useMemo<AlnRow[]>(() => {
    const out: AlnRow[] = [];
    const hunkIdxs: number[] = [];
    for (let i = 0; i < diffLines.length; i++)
      if (diffLines[i].kind === "hunk") hunkIdxs.push(i);
    if (hunkIdxs.length === 0) {
      // No hunks at all — pair the two files up straight (identical, or a
      // synthesized all-adds diff for untracked files).
      const k = Math.max(oldLen, newLen);
      for (let i = 0; i < k; i++)
        out.push({
          o: i < oldLen ? i + 1 : null,
          n: i < newLen ? i + 1 : null,
        });
      return out;
    }
    let o = 0;
    let n = 0;
    // Unchanged stretch between where we are and where the next hunk starts.
    const gap = (oldCount: number, newCount: number) => {
      const oc = Math.max(0, Math.min(oldCount, oldLen - o));
      const nc = Math.max(0, Math.min(newCount, newLen - n));
      const k = Math.max(oc, nc);
      for (let i = 0; i < k; i++)
        out.push({
          o: i < oc ? o + 1 + i : null,
          n: i < nc ? n + 1 + i : null,
          g: true,
        });
      o += oc;
      n += nc;
    };
    // Buffered del/add lines of the current change run, paired when it ends.
    let delRun: number[] = [];
    let addRun: number[] = [];
    let pendingNote: { text: string; side: "l" | "r" | "b" } | null = null;
    const flush = () => {
      if (pendingNote) {
        if (delRun.length === 0 && addRun.length === 0 && out.length > 0) {
          // Note after an unchanged line — both sides lack the newline.
          const last = out[out.length - 1];
          if (!last.note) {
            last.note = pendingNote.text;
            last.noteSide = "b";
          }
          pendingNote = null;
        }
        // Otherwise the note is attached inside the pair emission below.
      }
      if (delRun.length === 0 && addRun.length === 0) return;
      const pairs = matchRuns(delRun, addRun, oldLines, newLines);
      const dToA = new Map(pairs);
      const usedAdds = new Set(pairs.map((p) => p[1]));
      const rows: AlnRow[] = [];
      for (const d of delRun) {
        const a = dToA.get(d);
        rows.push(a !== undefined ? { o: d, n: a } : { o: d, n: null });
      }
      // Unpaired adds, slotted in by new-line position so the right side
      // stays in file order next to its neighbours.
      for (const a of addRun) {
        if (usedAdds.has(a)) continue;
        let idx = 0;
        for (const r of rows) if (r.n != null && r.n < a) idx++;
        rows.splice(idx, 0, { o: null, n: a });
      }
      if (pendingNote) {
        if (pendingNote.side === "l" && delRun.length > 0) {
          const r = rows.find((x) => x.o === delRun[delRun.length - 1]);
          if (r && !r.note) {
            r.note = pendingNote.text;
            r.noteSide = "l";
          }
        } else if (pendingNote.side === "r" && addRun.length > 0) {
          const a = addRun[addRun.length - 1];
          const r =
            rows.find((x) => x.n === a && x.o === null) ??
            rows.find((x) => x.n === a);
          if (r && !r.note) {
            r.note = pendingNote.text;
            r.noteSide = "r";
          }
        }
        pendingNote = null;
      }
      out.push(...rows);
      delRun = [];
      addRun = [];
    };
    for (const h of hunkIdxs) {
      const hd = diffLines[h];
      // Hunk headers are stored as (start-1) — the number of lines before
      // the hunk — and we have already consumed o/n of those.
      flush();
      gap((hd.oldLine ?? 0) - o, (hd.newLine ?? 0) - n);
      let i = h + 1;
      while (i < diffLines.length && diffLines[i].kind !== "hunk") {
        const l = diffLines[i];
        if (l.kind === "context") {
          flush();
          o = l.oldLine ?? o + 1;
          n = l.newLine ?? n + 1;
          out.push({ o, n });
        } else if (l.kind === "del") {
          o = l.oldLine ?? o + 1;
          delRun.push(o);
        } else if (l.kind === "add") {
          n = l.newLine ?? n + 1;
          addRun.push(n);
        } else if (l.kind === "note") {
          // "\ No newline at end of file" — belongs to the line before it.
          pendingNote = {
            text: l.text.replace(/^\\ /, ""),
            side:
              delRun.length > 0 && addRun.length === 0
                ? "l"
                : addRun.length > 0
                  ? "r"
                  : "b",
          };
        }
        i++;
      }
    }
    flush();
    gap(oldLen - o, newLen - n);
    return out;
    // Depends on line COUNTS, not the line text, so typing inside a line
    // never restructures the rows (only Enter/Backspace do). The pairing
    // uses the current text at the moment the structure last changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diffLines, oldLen, newLen]);

  const toggleGap = useCallback((idx: number) => {
    setExpGaps((prev) => {
      const s = new Set(prev);
      if (s.has(idx)) s.delete(idx);
      else s.add(idx);
      return s;
    });
  }, []);

  const view = useMemo(() => {
    const items: ViewItem[] = [];
    let gapIdx = 0;
    let anyGap = false;
    let i = 0;
    while (i < aligned.length) {
      const a = aligned[i];
      if (a.o != null && a.n != null) {
        // Runs mix gap-synthesized rows and in-hunk context rows; only an
        // all-gap run is collapsible (hunk context stays visible).
        const pureGap = a.g === true;
        let j = i + 1;
        while (
          j < aligned.length &&
          aligned[j].o != null &&
          aligned[j].n != null &&
          (aligned[j].g === true) === pureGap
        )
          j++;
        const k = j - i;
        const collapsible = pureGap && k > GAP_MIN;
        if (collapsible) anyGap = true;
        // Collapse is commit-view only: in the editable view the gap rows
        // stay expanded so every line of the new file is reachable.
        if (commit && collapse && collapsible) {
          // The bar always marks the run; expanded runs also render their
          // rows below it.
          items.push({
            t: "gap",
            idx: gapIdx,
            start: i,
            count: k,
            key: `g${gapIdx}`,
          });
          if (expGaps.has(gapIdx)) {
            for (let x = i; x < j; x++) {
              items.push({
                t: "row",
                o: aligned[x].o,
                n: aligned[x].n,
                note: aligned[x].note,
                noteSide: aligned[x].noteSide,
                key: `r${x}`,
              });
            }
          }
        } else {
          for (let x = i; x < j; x++) {
            items.push({
              t: "row",
              o: aligned[x].o,
              n: aligned[x].n,
              note: aligned[x].note,
              noteSide: aligned[x].noteSide,
              key: `r${x}`,
            });
          }
        }
        gapIdx++;
        i = j;
      } else {
        items.push({
          t: "row",
          o: a.o,
          n: a.n,
          note: a.note,
          noteSide: a.noteSide,
          key: `r${i}`,
        });
        i++;
      }
    }
    // Rendered-row (right pane) for each new-file line — the right pane
    // renders the items sequence 1:1, so hunk jumps map a line to its row.
    const rightRowOfNew = new Array<number>(newLen + 2).fill(-1);
    let r = 0;
    for (const it of items) {
      if (it.t === "row") {
        if (it.n != null) rightRowOfNew[it.n] = r;
      } else {
        for (let x = it.start; x < it.start + it.count; x++)
          rightRowOfNew[aligned[x].n!] = r;
      }
      r++;
    }
    return { items, rightRowOfNew, anyGap };
    // newLen (not newLines) — typing inside a line must not rebuild the view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aligned, newLen, commit, collapse, expGaps]);

  // ----- word-level highlighting ----------------------------------------
  // Pair deleted/added lines within each hunk (kth del with kth add) and
  // run a word LCS on each pair. Computed once per load and cached.
  const wordMap = useMemo(() => {
    const o = new Map<number, CharRange[]>();
    const n = new Map<number, CharRange[]>();
    const oldArr = oldText.split("\n");
    const newArr = newText.split("\n");
    let delRun: number[] = [];
    let addRun: number[] = [];
    const flush = () => {
      // Pair by similarity, not position — positional pairing highlights the
      // "difference" between unrelated lines when the run reorders lines.
      for (const [d, a] of matchRuns(delRun, addRun, oldArr, newArr)) {
        const r = wordRanges(oldArr[d - 1] ?? "", newArr[a - 1] ?? "");
        if (r) {
          if (r.old.length) o.set(d, r.old);
          if (r.new.length) n.set(a, r.new);
        }
      }
      delRun = [];
      addRun = [];
    };
    for (const l of diffLines) {
      if (l.kind === "del" && l.oldLine != null) delRun.push(l.oldLine);
      else if (l.kind === "add" && l.newLine != null) addRun.push(l.newLine);
      else if (l.kind === "note") {
        // "\ No newline at end of file" — a marker between a del/add and the
        // next line, not a content boundary. Flushing here would split a
        // del/add pair and drop its word highlight.
        continue;
      } else flush();
    }
    flush();
    return { o, n };
  }, [diffLines, oldText, newText]);

  // ----- hunk navigation --------------------------------------------------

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
      // The right pane renders the aligned model in both modes, so a line
      // number is not a rendered-row index — look it up (collapsed gaps
      // land on the bar).
      const row = view.rightRowOfNew[line];
      const target = rightRef.current;
      if (target)
        target.scrollTop = Math.max(0, (row >= 0 ? row : line - 1) - 4) * LINE_H;
      setFlashLine(line);
      window.setTimeout(() => setFlashLine((v) => (v === line ? null : v)), 700);
    },
    [hunkAnchors, hunkIdx, view]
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

  // ----- synced scrolling ---------------------------------------------------
  // All three columns render the same items, so a plain pixel copy of the
  // right pane's scroll offset lands every column on the same row. The
  // offsets are written straight to the DOM — keeping them in state would
  // re-render the whole row tree on every scroll frame.

  // The left pane and gutter have no visible scrollbars; a wheel over them
  // is forwarded to the right-side scroller, which stays the single driver.
  const forwardWheel = (e: React.WheelEvent) => {
    const r = rightRef.current;
    if (!r) return;
    e.stopPropagation();
    r.scrollTop += e.deltaY;
    if (e.deltaX) r.scrollLeft += e.deltaX;
  };

  const onLeftScroll = () => {
    const l = leftRef.current;
    const r = rightRef.current;
    if (!l || !r || syncing.current) return;
    syncing.current = true;
    requestAnimationFrame(() => (syncing.current = false));
    r.scrollTop = l.scrollTop;
    r.scrollLeft = l.scrollLeft;
    const gt = gutterRef.current;
    if (gt) {
      gt.scrollTop = l.scrollTop;
      gt.scrollLeft = 0;
    }
  };

  const onRightScroll = () => {
    const r = rightRef.current;
    if (!r || syncing.current) return;
    syncing.current = true;
    requestAnimationFrame(() => (syncing.current = false));
    const l = leftRef.current;
    if (l) {
      l.scrollTop = r.scrollTop;
      l.scrollLeft = r.scrollLeft;
    }
    const gt = gutterRef.current;
    if (gt) {
      gt.scrollTop = r.scrollTop;
      gt.scrollLeft = 0;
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

  const toggleSel = (side: Side, n: number) => {
    const up = (prev: Set<number>) => {
      const s = new Set(prev);
      if (s.has(n)) s.delete(n);
      else s.add(n);
      return s;
    };
    if (side === "add") setSelAdd(up);
    else setSelDel(up);
  };

  /** [lo, hi] of the maximal run of consecutive changed lines at `n`. */
  const blockRange = (set: Set<number>, n: number): [number, number] => {
    let lo = n;
    let hi = n;
    while (set.has(lo - 1)) lo--;
    while (set.has(hi + 1)) hi++;
    return [lo, hi];
  };

  /** Toggle a whole block: all selected -> clear, otherwise select. */
  const toggleBlock = (side: Side, n: number) => {
    const set = side === "add" ? addLines : delLines;
    const [lo, hi] = blockRange(set, n);
    const block: number[] = [];
    for (let x = lo; x <= hi; x++) block.push(x);
    const up = (prev: Set<number>) => {
      const all = block.every((x) => prev.has(x));
      const s = new Set(prev);
      for (const x of block) {
        if (all) s.delete(x);
        else s.add(x);
      }
      return s;
    };
    if (side === "add") setSelAdd(up);
    else setSelDel(up);
  };

  const toggleAll = (side: Side) => {
    if (side === "add") {
      const all = addLines.size > 0 && selAdd.size === addLines.size;
      setSelAdd(all ? new Set() : new Set(addLines));
    } else {
      const all = delLines.size > 0 && selDel.size === delLines.size;
      setSelDel(all ? new Set() : new Set(delLines));
    }
  };

  // ----- right-pane line editing ------------------------------------------
  // The right pane is one input per new-file line, rendered from the same
  // aligned model as the left, so the columns never drift. Typing patches
  // the line in place; Enter inserts a line below, Backspace at an empty
  // caret deletes the line (the aligned model regrows on the next render,
  // keeping all three columns in step).

  const focusLine = (n: number, caret: "start" | "end") => {
    requestAnimationFrame(() => {
      const el = inputRefs.current.get(n);
      if (!el) return;
      el.focus();
      if (caret === "start") el.setSelectionRange(0, 0);
      else el.setSelectionRange(el.value.length, el.value.length);
    });
  };

  const markDirtyOnce = () => {
    if (!dirty) {
      setDirty(true);
      setDirtyFile(path);
    }
  };

  const editLine = (n: number, value: string) => {
    if (n < 1 || n > newLen) return;
    if (newLines[n - 1] === value) return;
    const lines = newLines.slice();
    lines[n - 1] = value;
    setNewText(lines.join("\n"));
    markDirtyOnce();
  };

  const insertLineAfter = (n: number) => {
    if (n < 1 || n > newLen) return;
    const lines = newLines.slice();
    lines.splice(n, 0, "");
    setNewText(lines.join("\n"));
    markDirtyOnce();
    focusLine(n + 1, "start");
  };

  const deleteLineAt = (n: number) => {
    if (n < 1 || n > newLen || newLen <= 1) return;
    const lines = newLines.slice();
    lines.splice(n - 1, 1);
    setNewText(lines.join("\n"));
    markDirtyOnce();
    focusLine(Math.max(1, n - 1), "end");
  };

  // New-file line numbers in rendered-row order — arrow-key row jumps.
  const editNav = useMemo(() => {
    const order: number[] = [];
    const idx = new Map<number, number>();
    view.items.forEach((it) => {
      if (it.t === "row" && it.n != null) {
        idx.set(it.n, order.length);
        order.push(it.n);
      }
    });
    return { order, idx };
  }, [view]);

  // Stable so memoized rows don't churn (reads the line from data-*).
  const setInputRef = useCallback((el: HTMLInputElement | null) => {
    if (!el) return;
    const row = el.closest<HTMLElement>("[data-line]");
    const n = Number(row?.getAttribute("data-line"));
    if (n) inputRefs.current.set(n, el);
  }, []);

  const editorLineOf = (t: EventTarget | null) => {
    const row = (t as HTMLElement | null)?.closest<HTMLElement>("[data-line]");
    return row ? Number(row.getAttribute("data-line")) : null;
  };

  const onEditorChange = (e: React.SyntheticEvent) => {
    const t = e.target;
    if (!(t instanceof HTMLInputElement)) return;
    const n = editorLineOf(t);
    if (n != null) editLine(n, t.value);
  };

  // A click on the row's empty stretch (past the end of the text) focuses
  // the line's input at its end, like a normal editor.
  const onEditorClick = (e: React.MouseEvent) => {
    const t = e.target;
    if (t instanceof HTMLInputElement) return;
    const n = editorLineOf(t);
    if (n == null) return;
    const el = inputRefs.current.get(n);
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  };

  const onEditorKeyDown = (e: React.KeyboardEvent) => {
    const t = e.target;
    if (!(t instanceof HTMLInputElement)) return;
    const n = editorLineOf(t);
    if (n == null) return;
    const start = t.selectionStart ?? 0;
    const end = t.selectionEnd ?? 0;
    if (e.key === "Enter") {
      e.preventDefault();
      insertLineAfter(n);
    } else if (e.key === "Backspace" && start === 0 && end === 0) {
      e.preventDefault();
      deleteLineAt(n);
    } else if (e.key === "ArrowUp" && start === 0 && end === 0) {
      const i = editNav.idx.get(n);
      const prev = i != null ? editNav.order[i - 1] : undefined;
      if (prev !== undefined) {
        e.preventDefault();
        focusLine(prev, "end");
      }
    } else if (e.key === "ArrowDown" && start === t.value.length) {
      const i = editNav.idx.get(n);
      const next = i != null ? editNav.order[i + 1] : undefined;
      if (next !== undefined) {
        e.preventDefault();
        focusLine(next, "start");
      }
    }
  };

  /**
   * Rebuild the new-side content with the selected added lines removed and
   * the selected deleted lines restored, walking the diff in order.
   */
  const rebuild = () => {
    const out: string[] = [];
    for (const l of diffLines) {
      if (l.kind === "hunk" || l.kind === "note") continue;
      if (l.kind === "context") {
        const nl = l.newLine;
        const ol = l.oldLine;
        out.push(
          nl != null
            ? newLines[nl - 1] ?? ""
            : ol != null
              ? oldLines[ol - 1] ?? ""
              : l.text
        );
      } else if (l.kind === "add") {
        const nl = l.newLine;
        if (nl != null && !selAdd.has(nl)) out.push(newLines[nl - 1] ?? "");
      } else if (l.kind === "del") {
        const ol = l.oldLine;
        if (ol != null && selDel.has(ol)) out.push(oldLines[ol - 1] ?? "");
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

  // ----- delegated row interaction --------------------------------------
  // Rows carry data-line (and the edge/line-number spans carry data-edge /
  // data-ln); the pane container handles click + hover for all of them.
  // No per-row closures — memoized rows keep their props referentially
  // stable and only the affected rows re-render.

  const hitAt = (t: EventTarget | null) => {
    const el = t as HTMLElement | null;
    const row = el?.closest("[data-line]");
    if (!row) return null;
    return {
      n: Number(row.getAttribute("data-line")),
      edge: !!el?.closest("[data-edge]"),
    };
  };

  // Bail out of the state update when the hover didn't actually change —
  // mouseover fires across element boundaries inside a row.
  const setHoverAt = (side: Side, start: number, end: number) =>
    setHover((prev) =>
      prev && prev.side === side && prev.start === start && prev.end === end
        ? prev
        : { side, start, end }
    );

  const onLeftClick = (e: React.MouseEvent) => {
    const h = hitAt(e.target);
    if (!h || !delLines.has(h.n)) return;
    if (h.edge) toggleBlock("del", h.n);
    else toggleSel("del", h.n);
  };
  // Added-line selection happens in the center gutter (checkboxes) and via
  // the "+ all" button — the right pane's rows are pure editor inputs.
  const onLeftOver = (e: React.MouseEvent) => {
    const h = hitAt(e.target);
    if (!h || !delLines.has(h.n)) {
      setHover(null);
      return;
    }
    if (h.edge) {
      const [lo, hi] = blockRange(delLines, h.n);
      setHoverAt("del", lo, hi);
    } else {
      setHoverAt("del", h.n, h.n);
    }
  };
  const onRowsOut = (e: React.MouseEvent) => {
    const to = e.relatedTarget as HTMLElement | null;
    if (!to?.closest("[data-line]")) setHover(null);
  };

  const isHov = (side: Side, n: number) =>
    hover !== null && hover.side === side && n >= hover.start && n <= hover.end;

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

  // One rendered row per aligned row. Filler rows (one side has no line
  // there) keep the panes row-aligned, like GitHub Desktop's empty blocks.
  const renderLeftItem = (it: ViewItem) => {
    if (it.t === "gap")
      return (
        <GapBar
          key={it.key}
          idx={it.idx}
          count={it.count}
          expanded={expGaps.has(it.idx)}
          onToggle={toggleGap}
        />
      );
    if (it.o == null)
      return <div key={it.key} className="diff-row diff-empty" />;
    if (delLines.has(it.o))
      return (
        <DiffRow
          key={it.key}
          line={it.o}
          text={oldLines[it.o - 1] ?? ""}
          pre="- "
          change="del"
          interactive
          sel={selDel.has(it.o)}
          hov={isHov("del", it.o)}
          ranges={wordMap.o.get(it.o)}
          note={it.noteSide === "l" || it.noteSide === "b" ? it.note : undefined}
        />
      );
    return (
      <PlainRow
        key={it.key}
        line={it.o}
        text={oldLines[it.o - 1] ?? ""}
        note={it.noteSide === "l" || it.noteSide === "b" ? it.note : undefined}
      />
    );
  };
  const renderRightItem = (it: ViewItem) => {
    if (it.t === "gap")
      return (
        <GapBar
          key={it.key}
          idx={it.idx}
          count={it.count}
          expanded={expGaps.has(it.idx)}
          onToggle={toggleGap}
        />
      );
    if (it.n == null)
      return <div key={it.key} className="diff-row diff-empty" />;
    if (addLines.has(it.n))
      return (
        <DiffRow
          key={it.key}
          line={it.n}
          text={newLines[it.n - 1] ?? ""}
          pre="+ "
          change="add"
          interactive={false}
          sel={false}
          hov={false}
          flash={flashLine === it.n}
          ranges={wordMap.n.get(it.n)}
          note={it.noteSide === "r" || it.noteSide === "b" ? it.note : undefined}
        />
      );
    return (
      <PlainRow
        key={it.key}
        line={it.n}
        text={newLines[it.n - 1] ?? ""}
        note={it.noteSide === "r" || it.noteSide === "b" ? it.note : undefined}
      />
    );
  };
  // Working-copy right pane: an input per new-file line, an empty bar
  // where the new side has no line (GitHub Desktop's empty blocks).
  // Word marks: the cached ranges are valid while the line is unedited;
  // an edited line re-derives them live against its paired old line.
  const renderEditableItem = (it: ViewItem) => {
    if (it.t !== "row") return null;
    if (it.n == null)
      return <div key={it.key} className="diff-row diff-empty" />;
    const n = it.n;
    const value = newLines[n - 1] ?? "";
    let ranges: CharRange[] | undefined;
    if (it.o != null && (addLines.has(n) || delLines.has(it.o))) {
      ranges =
        loadedNewLines[n - 1] === value
          ? wordMap.n.get(n)
          : wordRanges(oldLines[it.o - 1] ?? "", value)?.new;
    }
    return (
      <EditableRow
        key={it.key}
        n={n}
        value={value}
        added={addLines.has(n)}
        sel={selAdd.has(n)}
        flash={flashLine === n}
        note={it.noteSide === "r" || it.noteSide === "b" ? it.note : undefined}
        ranges={ranges}
        setRef={setInputRef}
      />
    );
  };
  // Center gutter cell pair for a row: old line number (left) and new line
  // number (right), with a checkbox on each changed side. The two halves let
  // you track which old line a new line came from at a glance. Selection is
  // delegated to the gutter container (data-* lookups), like the panes.
  const renderGutterItem = (it: ViewItem) => {
    if (it.t === "gap") return <GutterBar key={it.key} />;
    const oDel = it.o != null && delLines.has(it.o);
    const nAdd = it.n != null && addLines.has(it.n);
    return (
      <GutterRow
        key={it.key}
        o={it.o}
        n={it.n}
        oDel={oDel}
        nAdd={nAdd}
        selO={oDel && it.o != null && selDel.has(it.o)}
        selN={nAdd && it.n != null && selAdd.has(it.n)}
        selectable={!commit}
      />
    );
  };

  const onGutterClick = (e: React.MouseEvent) => {
    const cell = (e.target as HTMLElement).closest<HTMLElement>("[data-side]");
    if (!cell) return;
    const side = cell.getAttribute("data-side") as Side;
    const line = Number(cell.getAttribute("data-line"));
    if (!line) return;
    if (side === "del") toggleBlockSafe("del", line, e);
    else toggleBlockSafe("add", line, e);
  };
  // Checkbox area = single line; the number area = whole block (like the
  // pane edge strips).
  const toggleBlockSafe = (side: Side, line: number, e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("[data-cb]")) toggleSel(side, line);
    else toggleBlock(side, line);
  };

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
        {commit && view.anyGap && (
          <button
            className={`btn btn-ghost btn-sm diff-allbtn ${
              collapse ? "active" : ""
            }`}
            title={
              collapse
                ? "Show every unchanged line"
                : "Collapse long runs of unchanged lines"
            }
            onClick={() => {
              setCollapse(!collapse);
              if (collapse) setExpGaps(new Set());
            }}
          >
            {collapse ? "show all" : "focus"}
          </button>
        )}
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
          {/* Left pane: old content, read-only. No scrollbar — the right
              side's is the single driver (wheel here is forwarded). */}
          <div
            className="diff-pane"
            ref={leftRef}
            onScroll={onLeftScroll}
            onWheel={forwardWheel}
          >
            <div
              className="diff-rows"
              onClick={onLeftClick}
              onMouseOver={onLeftOver}
              onMouseOut={onRowsOut}
            >
              {view.items.map(renderLeftItem)}
            </div>
          </div>

          {/* Center gutter: line numbers + selection checkboxes. */}
          <div
            className="diff-gutter"
            ref={gutterRef}
            onWheel={forwardWheel}
            onClick={onGutterClick}
          >
            <div className="diff-rows">
              {view.items.map(renderGutterItem)}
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
                {view.items.map(renderRightItem)}
              </div>
            </div>
          ) : (
            /* Working-copy mode: editable — one input per line, the same
                items as the left pane, so the columns are row-locked and
                the right side shows empty bars where it has no line. */
            <div
              className="diff-pane diff-pane-edit"
              ref={rightRef}
              onScroll={onRightScroll}
            >
              <div
                className="diff-rows"
                onChange={onEditorChange}
                onClick={onEditorClick}
                onKeyDown={onEditorKeyDown}
              >
                {view.items.map(renderEditableItem)}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * A collapsed run of unchanged lines. Exactly one row tall so both panes
 * stay aligned; click to expand the hidden lines (or hide them again).
 */
const GapBar = memo(function GapBar({
  idx,
  count,
  expanded,
  onToggle,
}: {
  idx: number;
  count: number;
  expanded: boolean;
  onToggle: (idx: number) => void;
}) {
  return (
    <div
      className={`diff-gap${expanded ? " open" : ""}`}
      onClick={() => onToggle(idx)}
      title={
        expanded
          ? "Click to hide the unchanged lines"
          : "Click to show the unchanged lines"
      }
    >
      {expanded
        ? `⌃ ${count.toLocaleString()} unchanged — click to hide`
        : `⋯ ${count.toLocaleString()} unchanged ⋯`}
    </div>
  );
});

/**
 * An unchanged diff row. Memoized — only re-renders if its text changes.
 * Line numbers live in the center gutter, not here.
 */
const PlainRow = memo(function PlainRow({
  line,
  text,
  note,
}: {
  line: number;
  text: string;
  note?: string;
}) {
  return (
    <div data-line={line} className="diff-row">
      <span className="diff-text">
        {"  "}
        {text}
      </span>
      {note && <span className="diff-note">⊘ {note}</span>}
    </div>
  );
});

/**
 * Split a line around the word-diff ranges. Ranges are clamped to the text
 * so a stale range set (edited line) can never throw or paint outside it.
 */
function renderWithRanges(text: string, ranges: CharRange[]): ReactNode {
  const parts: ReactNode[] = [];
  let cur = 0;
  for (const [s, e] of ranges) {
    const ss = Math.min(s, text.length);
    const es = Math.min(e, text.length);
    if (ss > cur) parts.push(text.slice(cur, ss));
    if (es > ss)
      parts.push(
        <mark key={s} className="diff-word">
          {text.slice(ss, es)}
        </mark>
      );
    cur = Math.max(cur, es);
  }
  if (cur < text.length) parts.push(text.slice(cur));
  return parts;
}

/**
 * A changed (add/del) diff row. Memoized on primitives — hover, selection
 * and the cached word ranges all compare by value/reference, so a hover on
 * one line doesn't re-render its thousands of neighbours.
 */
const DiffRow = memo(function DiffRow({
  line,
  text,
  pre,
  change,
  interactive,
  sel,
  hov,
  flash = false,
  ranges,
  note,
}: {
  line: number;
  text: string;
  pre: string; // "- " / "+ "
  change: Side;
  interactive: boolean;
  sel: boolean;
  hov: boolean;
  flash?: boolean;
  ranges?: CharRange[];
  note?: string;
}) {
  const body: ReactNode =
    ranges && ranges.length > 0 ? renderWithRanges(text, ranges) : text;
  const cls = `diff-row ${change}${interactive ? " clickable" : ""}${
    sel ? " sel" : ""
  }${hov ? " hov" : ""}${flash ? " flash" : ""}`;
  return (
    <div data-line={line} className={cls}>
      {interactive && (
        <span
          data-edge
          className="diff-edge"
          title="Click to select the whole block of changed lines"
        />
      )}
      <span
        className="diff-text"
        title={
          interactive
            ? change === "del"
              ? "Click to select — discarding restores this line"
              : "Click to select — discarding removes this line"
            : undefined
        }
      >
        {pre}
        {body}
      </span>
      {note && <span className="diff-note">⊘ {note}</span>}
    </div>
  );
});

/**
 * One editable row of the right pane: a single-line input bound to its
 * new-file line. The input is sized to its text (size attribute, mono
 * font) so a long line stretches the row exactly like the left pane's
 * pre-wrapped text, and horizontal scrolling stays in step.
 *
 * Word-level diff marks can't live inside an input, so when the line has
 * them a transparent ghost copy of the line sits behind the input — same
 * mono metrics, nothing visible but the <mark> backgrounds — painting the
 * marks under the input's text, GitHub Desktop style.
 */
const EditableRow = memo(function EditableRow({
  n,
  value,
  added,
  sel,
  flash,
  note,
  ranges,
  setRef,
}: {
  n: number;
  value: string;
  added: boolean;
  sel: boolean;
  flash: boolean;
  note?: string;
  ranges?: CharRange[];
  setRef: (el: HTMLInputElement | null) => void;
}) {
  const cls = `diff-row${added ? " add" : ""}${sel ? " sel" : ""}${
    flash ? " flash" : ""
  }`;
  return (
    <div data-line={n} className={cls}>
      <span className="diff-text">{added ? "+ " : "  "}</span>
      <span className="diff-edit-cell">
        {ranges && ranges.length > 0 && (
          <span className="diff-edit-ghost">
            {renderWithRanges(value, ranges)}
          </span>
        )}
        <input
          ref={setRef}
          className="diff-input"
          size={Math.max(value.length, 1)}
          value={value}
          onChange={noopChange}
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
        />
      </span>
      {note && <span className="diff-note">⊘ {note}</span>}
    </div>
  );
});

// Change handling is delegated to the rows container (data-* lookup); this
// only silences React's controlled-input warning with a stable identity.
const noopChange = () => {};

/**
 * One row of the center gutter: old line number on the left half, new line
 * number on the right half, with a checkbox on each changed side. Clicking
 * a checkbox toggles that line; clicking the number toggles the whole block.
 */
const GutterRow = memo(function GutterRow({
  o,
  n,
  oDel,
  nAdd,
  selO,
  selN,
  selectable,
}: {
  o: number | null;
  n: number | null;
  oDel: boolean;
  nAdd: boolean;
  selO: boolean;
  selN: boolean;
  selectable: boolean;
}) {
  return (
    <div
      className={`diff-gutter-row${oDel ? " row-del" : ""}${
        nAdd ? " row-add" : ""
      }`}
    >
      <span
        className={`diff-gcell diff-gcell-o${oDel ? " chg-del" : ""}${
          selO ? " sel" : ""
        }`}
        data-side={o != null && oDel ? "del" : undefined}
        data-line={o != null && oDel ? o : undefined}
      >
        {o != null && (
          <>
            {selectable && oDel && (
              <span data-cb className={`diff-cb${selO ? " on" : ""}`} />
            )}
            {o}
          </>
        )}
      </span>
      <span
        className={`diff-gcell diff-gcell-n${nAdd ? " chg-add" : ""}${
          selN ? " sel" : ""
        }`}
        data-side={n != null && nAdd ? "add" : undefined}
        data-line={n != null && nAdd ? n : undefined}
      >
        {n != null && (
          <>
            {selectable && nAdd && (
              <span data-cb className={`diff-cb${selN ? " on" : ""}`} />
            )}
            {n}
          </>
        )}
      </span>
    </div>
  );
});

/** Gutter cell pair for a collapsed gap bar. */
const GutterBar = memo(function GutterBar() {
  return (
    <div className="diff-gutter-row diff-gutter-bar">
      <span className="diff-gcell">⋯</span>
    </div>
  );
});
