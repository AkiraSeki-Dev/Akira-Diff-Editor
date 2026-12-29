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
import { wordRanges, type CharRange } from "../lib/worddiff";
import { formatNumber } from "../lib/format";

/** GitHub Desktop's row pairing: k-th deleted line against k-th added line
    of the same change run — by position, not by content similarity. */
const positionalPairs = (
  dels: number[],
  adds: number[]
): Array<[number, number]> => {
  const m = Math.min(dels.length, adds.length);
  const out: Array<[number, number]> = [];
  for (let k = 0; k < m; k++) out.push([dels[k], adds[k]]);
  return out;
};
import { textDiff } from "../lib/textdiff";
import ImageDiffView, { isImagePath } from "./ImageDiffView";
import DiffEditor from "./DiffEditor";
import type { EditorView, ViewUpdate } from "@codemirror/view";

interface Props {
  repo: Repo;
  path: string;
  onRefresh: () => void;
  /** When set, show the file as it was at this commit (read-only). */
  commit?: { hash: string };
}

// Must match the line-height of .diff-row / .diff-input in app.css.
const LINE_H = 20;

/**
 * Structure signature of a parsed diff: the ordered (kind, oldLine, newLine)
 * of every line. The aligned row model depends only on this — never on line
 * text (see the aligned useMemo) — so two diffs sharing a signature produce
 * identical rows, spacers and add/del sets. Used to tell whether a re-diff
 * actually changed the structure.
 */
function diffSig(dl: DiffLine[]): string {
  return dl
    .map((l) => `${l.kind}:${l.oldLine ?? -1}:${l.newLine ?? -1}`)
    .join("|");
}

type Side = "add" | "del";

/**
 * Side-by-side diff, GitHub Desktop layout: old content on the left, a
 * center gutter (line numbers + selection boxes), and the editable new
 * content on the right.
 *
 * All three columns render the same aligned row model, so a changed line
 * sits on one row (old left, new right) and a line that only exists on
 * one side shows an empty bar on the other — the panes never drift. In
 * working mode the right pane is a CodeMirror 6 editor (DiffEditor) of the
 * new file, row-locked via spacer bars; it has the single visible
 * scrollbar and drives the left pane and gutter. Commit mode is a plain
 * read-only row render on both sides.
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
  // Unsaved edits are cached in the store per repo+file so switching
  // files or repos (and back) keeps them; Save/Revert clear the cache.
  const draftKey = `${repo.path}::${path}`;
  // New-file line numbers edited in this app's editor (since load) —
  // those gutter rows get a yellow dot.
  const [appEdited, setAppEdited] = useState<Set<number>>(new Set());
  const appEditedRef = useRef<Set<number>>(new Set());
  const setAppEditedBoth = (s: Set<number>) => {
    appEditedRef.current = s;
    setAppEdited(s);
  };
  // Pre-edit text of app-edited lines (line no -> text as it was before
  // the in-app edit) — the "Revert edited line" target. No render depends
  // on it, so a ref is enough.
  const lineOrigRef = useRef<Map<number, string>>(new Map());
  const showToast = useAppStore((s) => s.showToast);
  const merge = useAppStore((s) => s.merge);
  // Bumped after a partial line-level commit — reloads the diff.
  const diffReload = useAppStore((s) => s.diffReloadNonce);

  const isSvn = repo.kind === "svn";
  // Bumped on every successful load so a pending debounced re-diff from a
  // previous state of the file can't clobber the fresh one.
  const genRef = useRef(0);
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
  // Bumped on every successful load so the right pane's CodeMirror editor
  // remounts with the fresh doc (user edits are held inside the editor;
  // resetting it from the outside is a remount, not a doc swap).
  const [loadToken, setLoadToken] = useState(0);
  const [diffLines, setDiffLines] = useState<DiffLine[]>([]);
  // Signature of the diff currently on screen. A re-diff whose structure
  // matches this is a no-op: the rows, spacers and add/del sets are
  // unchanged, so re-applying it would only churn the aligned model and
  // editor decorations (which can desync the rows after a within-line edit).
  const diffSigRef = useRef(diffSig([]));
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
  // Commit line selection (GitHub Desktop style): every changed line is
  // ticked by default; the first click makes the selection explicit and
  // unticks the line it lands on. What is ticked is exactly what goes
  // into the commit; unticked lines stay on disk.
  const [selMode, setSelMode] = useState(false);
  // Gutter hover preview: the changed block under the cursor (per side).
  const [gHov, setGHov] = useState<{
    del: Set<number>;
    add: Set<number>;
  } | null>(null);
  const gHovSig = useRef("");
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
  // The right pane's CodeMirror view — its scroller is the single scrollbar
  // in working mode (row-locked with the left pane and gutter).
  const cmViewRef = useRef<EditorView | null>(null);
  // Right-click context menu on the working-copy pane ("use left …").
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    items: { label: string; run: () => void }[];
    // The word the menu was raised on (lights up in the tick green).
    word: { line: number; range: [number, number] } | null;
  } | null>(null);
  const setCmView = useCallback((v: EditorView | null) => {
    cmViewRef.current = v;
  }, []);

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
      diffLinesRef.current = diff;
      diffSigRef.current = fullSig(diff, adds, dels);
      lastNewTextRef.current = newSide;
      appMarkedRef.current = new Set();
      setNewText(newSide);
      setOldText(oldSide);
      setAddLines(adds);
      setDelLines(dels);
      setDirty(false);
      setDirtyFile(null);
      // Restore an unsaved draft parked in the store (survives file/repo
      // switches); the diff then recomputes against the original side.
      if (!commit) {
        const draft = useAppStore.getState().drafts[draftKey];
        if (draft != null && draft !== newSide) {
          lastNewTextRef.current = draft;
          setNewText(draft);
          setDirty(true);
          setDirtyFile(path);
          // Pass the fresh base — oldText is still the previous render's.
          applyRediff(draft, oldSide);
        }
      }
      setHunkIdx(-1);
      setSelAdd(new Set());
      setSelDel(new Set());
      setSelMode(false);
      // Restore the edited-line dots parked in the store with the draft.
      setAppEditedBoth(
        new Set(useAppStore.getState().draftEdits[draftKey] ?? [])
      );
      lineOrigRef.current = new Map(
        Object.entries(
          useAppStore.getState().draftLineOrig[draftKey] ?? {}
        ).map(([k, v]) => [Number(k), v])
      );
      gHovSig.current = "";
      setGHov(null);
      setHover(null);
      // Remount the right pane's editor with the fresh doc.
      setLoadToken((t) => t + 1);
      genRef.current++;
    } catch (e) {
      showToast(`Could not load diff: ${String(e)}`);
    } finally {
      setLoaded(true);
    }
  }, [commit, repo.path, path, isSvn, isStaged, isUntracked, isImage, isConflict, diffReload, showToast, setDirtyFile]);

  useEffect(() => {
    setLoaded(false);
    load();
  }, [load]);

  // Clear the dirty flag (and line selection) if this file is closed
  // without saving.
  useEffect(
    () => () => {
      useAppStore.getState().setDirtyFile(null);
      useAppStore.getState().setLineSel(null);
    },
    []
  );

  const oldLines = useMemo(() => oldText.split("\n"), [oldText]);
  const newLines = useMemo(() => newText.split("\n"), [newText]);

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
  // style). Runs of dels/adds are paired by position like GitHub Desktop
  // (k-th deleted line opposite k-th added line — the same pairing the
  // word highlighting uses); unpaired lines keep a null on the other side.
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

  const buildAlignedModel = (
    dl: DiffLine[],
    oLen: number,
    nLen: number
  ): AlnRow[] => {
    const out: AlnRow[] = [];
    const hunkIdxs: number[] = [];
    for (let i = 0; i < dl.length; i++)
      if (dl[i].kind === "hunk") hunkIdxs.push(i);
    if (hunkIdxs.length === 0) {
      // No hunks at all — pair the two files up straight (identical, or a
      // synthesized all-adds diff for untracked files).
      const k = Math.max(oLen, nLen);
      for (let i = 0; i < k; i++)
        out.push({
          o: i < oLen ? i + 1 : null,
          n: i < nLen ? i + 1 : null,
        });
      return out;
    }
    let o = 0;
    let n = 0;
    // Unchanged stretch between where we are and where the next hunk starts.
    const gap = (oldCount: number, newCount: number) => {
      const oc = Math.max(0, Math.min(oldCount, oLen - o));
      const nc = Math.max(0, Math.min(newCount, nLen - n));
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
      const pairs = positionalPairs(delRun, addRun);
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
      const hd = dl[h];
      // Hunk headers are stored as (start-1) — the number of lines before
      // the hunk — and we have already consumed o/n of those.
      flush();
      gap((hd.oldLine ?? 0) - o, (hd.newLine ?? 0) - n);
      let i = h + 1;
      while (i < dl.length && dl[i].kind !== "hunk") {
        const l = dl[i];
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
    gap(oLen - o, nLen - n);
    return out;
  };

  // Depends on line COUNTS, not the line text, so typing inside a line
  // never restructures the rows (only Enter/Backspace do). The pairing
  // uses the current text at the moment the structure last changed.
  const aligned = useMemo(
    () => buildAlignedModel(diffLines, oldLen, newLen),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [diffLines, oldLen, newLen]
  );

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

  // Middle-band state per visual changed block, computed by view position
  // (not line numbers) so a block whose sides start on different rows is
  // one block:
  //  - midTickKeys: top row of a block that has changes on BOTH sides and
  //    is fully ticked — the band's tick sits there.
  //  - midOnKeys: every row of a fully-ticked block — the band is solid
  //    blue there; a not-fully-ticked band stays a lighter grey, no tick.
  const { midTickKeys, midOnKeys } = useMemo(() => {
    const tickKeys = new Set<string>();
    const onKeys = new Set<string>();
    const ticked = (side: Side, x: number): boolean =>
      selMode ? (side === "add" ? selAdd : selDel).has(x) : true;
    let block: string[] = [];
    let hasDel = false;
    let hasAdd = false;
    let allOn = true;
    const flush = () => {
      if (block.length > 0) {
        if (allOn) for (const k of block) onKeys.add(k);
        if (hasDel && hasAdd && allOn) tickKeys.add(block[0]);
      }
      block = [];
      hasDel = false;
      hasAdd = false;
      allOn = true;
    };
    for (const it of view.items) {
      if (it.t !== "row") {
        flush();
        continue;
      }
      const d = it.o != null && delLines.has(it.o);
      const a = it.n != null && addLines.has(it.n);
      if (!d && !a) {
        flush();
        continue;
      }
      block.push(it.key);
      if (d) {
        hasDel = true;
        if (!ticked("del", it.o!)) allOn = false;
      }
      if (a) {
        hasAdd = true;
        if (!ticked("add", it.n!)) allOn = false;
      }
    }
    flush();
    return { midTickKeys: tickKeys, midOnKeys: onKeys };
  }, [view, delLines, addLines, selMode, selAdd, selDel]);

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
      for (const [d, a] of positionalPairs(delRun, addRun)) {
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
      const target = rightScroller();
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
  // The scroller that drives the other columns: the CodeMirror editor's
  // scroller in working mode, the plain right pane in commit mode.
  const rightScroller = (): HTMLElement | null => {
    const v = cmViewRef.current;
    return v ? v.scrollDOM : rightRef.current;
  };

  const forwardWheel = (e: React.WheelEvent) => {
    const r = rightScroller();
    if (!r) return;
    e.stopPropagation();
    r.scrollTop += e.deltaY;
    if (e.deltaX) r.scrollLeft += e.deltaX;
  };

  const onLeftScroll = () => {
    const l = leftRef.current;
    if (!l || syncing.current) return;
    syncing.current = true;
    requestAnimationFrame(() => (syncing.current = false));
    const r = rightScroller();
    if (r) {
      r.scrollTop = l.scrollTop;
      r.scrollLeft = l.scrollLeft;
    }
    const gt = gutterRef.current;
    if (gt) {
      gt.scrollTop = l.scrollTop;
      gt.scrollLeft = 0;
    }
  };

  // The editor scrolled (wheel, keys, caret move) — copy to the other two
  // columns. Wired up by DiffEditor's native scroll listener.
  const onCmScroll = useCallback(() => {
    const v = cmViewRef.current;
    if (!v || syncing.current) return;
    syncing.current = true;
    requestAnimationFrame(() => (syncing.current = false));
    const l = leftRef.current;
    if (l) {
      l.scrollTop = v.scrollDOM.scrollTop;
      l.scrollLeft = v.scrollDOM.scrollLeft;
    }
    const gt = gutterRef.current;
    if (gt) {
      gt.scrollTop = v.scrollDOM.scrollTop;
      gt.scrollLeft = 0;
    }
  }, []);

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
      useAppStore.getState().clearDraft(draftKey);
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

  // No confirm popup — the button is only visible while there are unsaved
  // edits, and its tooltip says exactly what it does.
  const revert = async () => {
    useAppStore.getState().clearDraft(draftKey);
    setDirty(false);
    setDirtyFile(null);
    load();
  };

  // ----- line selection / discard -------------------------------------

  // Lines left out of the commit (drives the Discard button).
  const unTicked =
    (selMode ? addLines.size - selAdd.size : 0) +
    (selMode ? delLines.size - selDel.size : 0);

  /** Ticked state of a changed line — everything is ticked until the
      selection becomes explicit. */
  const isTickOn = (side: Side, n: number): boolean =>
    selMode ? (side === "add" ? selAdd : selDel).has(n) : true;

  /** First user interaction: make the (default-all-ticked) selection
      explicit so toggles can un-tick lines. */
  const beginExplicit = () => {
    if (selMode) return;
    setSelMode(true);
    setSelAdd(new Set(addLines));
    setSelDel(new Set(delLines));
  };

  const toggleSel = (side: Side, n: number) => {
    beginExplicit();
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

  const rangeArr = (run: [number, number]): number[] => {
    const r: number[] = [];
    for (let x = run[0]; x <= run[1]; x++) r.push(x);
    return r;
  };

  /** Middle-column click: the whole changed block on BOTH sides is one
      unit — all ticked -> clear it, otherwise tick it. Both sides always
      end up in the same state. */
  const toggleBlockPair = (o: number, n: number) => {
    const hasO = delLines.has(o);
    const hasN = addLines.has(n);
    const ds = hasO ? rangeArr(blockRange(delLines, o)) : [];
    const as = hasN ? rangeArr(blockRange(addLines, n)) : [];
    // Ticked state as it will be after beginExplicit (all on if implicit).
    const curDel = selMode ? selDel : delLines;
    const curAdd = selMode ? selAdd : addLines;
    const allOn =
      ds.every((x) => curDel.has(x)) && as.every((x) => curAdd.has(x));
    beginExplicit();
    setSelDel((prev) => {
      if (!hasO) return prev;
      const s = new Set(prev);
      for (const x of ds) allOn ? s.delete(x) : s.add(x);
      return s;
    });
    setSelAdd((prev) => {
      if (!hasN) return prev;
      const s = new Set(prev);
      for (const x of as) allOn ? s.delete(x) : s.add(x);
      return s;
    });
  };

  const toggleAll = (side: Side) => {
    beginExplicit();
    if (side === "add") {
      const all = addLines.size > 0 && selAdd.size === addLines.size;
      setSelAdd(all ? new Set() : new Set(addLines));
    } else {
      const all = delLines.size > 0 && selDel.size === delLines.size;
      setSelDel(all ? new Set() : new Set(delLines));
    }
  };

  // ----- right-pane editing (CodeMirror) ----------------------------------
  // The editor holds the new file; every user edit flows back here. The
  // aligned model is built from the diff's line numbers, so the diff must
  // be recomputed in-app whenever the user's edit could move lines — the
  // load-time diff goes stale the moment a line is added or removed.
  // Git repos re-diff through git itself (diff --no-index) so the alignment
  // matches the load-time diff; the in-app LCS breaks ties differently.
  // SVN (and any git failure) falls back to the in-app diff.
  // The diff currently on screen, kept in a ref so a debounced re-diff can
  // merge against the exact structure the user is looking at (the state
  // captured in a timer closure is one render stale).
  const diffLinesRef = useRef<DiffLine[]>([]);
  // The editor document as last seen by onEditorDoc — the "before" side of
  // the text comparison the same-count merge keys on.
  const lastNewTextRef = useRef("");
  // New-side line numbers that THIS session turned into changes by editing
  // a previously-unchanged line. Rows git's load-time diff already flagged
  // are never in this set, so unmarking can only revert in-app edits — it
  // can never touch a genuine load-time change that merely has identical
  // text on both sides (a moved line).
  const appMarkedRef = useRef<Set<number>>(new Set());

  /**
   * Update the on-screen diff after a same-line-count edit, keyed on the
   * DOCUMENT TEXT rather than a fresh git diff. A fresh whole-file
   * re-diff re-aligns duplicate or near-duplicate lines (two blank lines
   * are interchangeable) and can express the very same edit with
   * different line numbers — trusting fresh's numbers would tint rows the
   * user never touched (git's re-alignment, not their change). Comparing
   * the document before/after instead finds exactly the lines the user
   * did touch:
   *   - a row the user edited that was unchanged (a context row or a gap
   *     row between hunks) keeps its exact row; its numbers join the
   *     add/del sets so it tints as a changed pair and tick/commit/
   *     discard can reach it;
   *   - a row whose text matches the old side again (the user undid their
   *     in-app edit) is unmarked again;
   *   - everything else is untouched, so the row model cannot move.
   * The diff entries themselves never change for a same-count edit
   * (kinds and numbers are stable), so the aligned model and the gutter
   * stay exactly what was on screen. Returns null only if the line counts
   * disagree (defensive — the caller then falls back to a raw re-diff).
   */
  const mergeSameCount = (
    prevNew: string,
    text: string,
    oldBase: string,
    onScreen: DiffLine[]
  ): {
    dl: DiffLine[];
    adds: Set<number>;
    dels: Set<number>;
    markedN: number[];
    markedO: number[];
  } | null => {
    const prevSegs = prevNew.split("\n");
    const segs = text.split("\n");
    if (prevSegs.length !== segs.length) return null;
    const oldSegs = oldBase.split("\n");
    const adds = new Set<number>();
    const dels = new Set<number>();
    for (const l of onScreen) {
      if (l.kind === "add" && l.newLine != null) adds.add(l.newLine);
      if (l.kind === "del" && l.oldLine != null) dels.add(l.oldLine);
    }
    const markedN: number[] = [];
    const markedO: number[] = [];
    for (const r of buildAlignedModel(onScreen, oldSegs.length, segs.length)) {
      const n = r.n;
      if (n == null) continue;
      const o = r.o;
      if (adds.has(n)) {
        // Already a changed row — typing there changes nothing
        // structural. Unmark only rows THIS session marked, and only
        // once the user's edit is undone (text matches the old side).
        if (
          o != null &&
          appMarkedRef.current.has(n) &&
          oldSegs[o - 1] === segs[n - 1]
        ) {
          dels.delete(o);
          adds.delete(n);
          appMarkedRef.current.delete(n);
        }
        continue;
      }
      if (o == null) continue; // unchanged row with no old counterpart
      if (oldSegs[o - 1] !== segs[n - 1]) {
        // The user edited a line that was unchanged. Keep the row it
        // occupied and flag both numbers so it tints as a changed pair.
        dels.add(o);
        adds.add(n);
        appMarkedRef.current.add(n);
        markedN.push(n);
        markedO.push(o);
      }
    }
    return { dl: onScreen, adds, dels, markedN, markedO };
  };

  /** "Is this a no-op?" signature: structure (kind + line numbers) plus
      the add/del line sets — an edited context line keeps its context
      entry (same structure) but its numbers join the sets, so the sets
      are part of the signature. Line TEXT is deliberately excluded: the
      panes, rebuild and word highlights all read the live text state,
      never dl.text, so a within-line keystroke on an already-changed
      line stays a no-op and the row model is not rebuilt. */
  const fullSig = (
    dl: DiffLine[],
    adds: Set<number>,
    dels: Set<number>
  ) =>
    diffSig(dl) +
    "|" +
    [...adds].sort((a, b) => a - b).join(",") +
    "|" +
    [...dels].sort((a, b) => a - b).join(",");

  // baseText defaults to the current oldText state, but load() must pass
  // the freshly fetched side — the state closure is one render stale there
  // (still the previous file) and would diff the draft against the wrong
  // base, reading the whole file as one giant change.
  // sameCount: the edit kept the line count — merge onto the on-screen
  // structure keyed on the document text (see mergeSameCount). No fresh
  // diff is computed at all, so git's re-alignment of duplicate lines
  // cannot re-pair rows.
  // prevNew: the document text before this edit (the comparison's
  // "before" side).
  const applyRediff = async (
    text: string,
    baseText: string = oldText,
    sameCount = false,
    prevNew: string = ""
  ) => {
    const seq = ++rediffSeq.current;
    const gen = genRef.current;
    let dl: DiffLine[];
    let adds: Set<number>;
    let dels: Set<number>;
    let markedN: number[] = [];
    let markedO: number[] = [];
    const m = sameCount
      ? mergeSameCount(prevNew, text, baseText, diffLinesRef.current)
      : null;
    if (m) {
      dl = m.dl;
      adds = m.adds;
      dels = m.dels;
      markedN = m.markedN;
      markedO = m.markedO;
    } else {
      // The old side comes from disk (svn cat: CRLF on Windows) while the
      // editor normalises to LF — without this the LCS matches no line and
      // the whole file reads as one giant change.
      const norm = (t: string) => t.replace(/\r\n/g, "\n");
      let fresh: ReturnType<typeof textDiff>;
      if (isSvn) {
        fresh = textDiff(norm(baseText), norm(text));
      } else {
        try {
          fresh = await git.diffTexts(baseText, text);
        } catch {
          fresh = textDiff(norm(baseText), norm(text));
        }
      }
      if (seq !== rediffSeq.current || genRef.current !== gen) return;
      // A raw re-diff owns the structure now — the session's in-app marks
      // are either already expressed by git or stale (numbers shifted).
      appMarkedRef.current = new Set();
      dl = fresh;
      adds = new Set<number>();
      dels = new Set<number>();
      for (const l of fresh) {
        if (l.kind === "add" && l.newLine != null) adds.add(l.newLine);
        if (l.kind === "del" && l.oldLine != null) dels.add(l.oldLine);
      }
    }
    // A within-line edit (or any edit that doesn't restructure the diff)
    // yields the same structure plus sets as what's already on screen.
    // Re-applying it forces a fresh aligned model plus an editor
    // decoration rebuild for no visual change, and that churn can desync
    // the row lock. The word-level highlights already refresh from the
    // new text via the wordMap, so skip the state update when the
    // structure is unchanged.
    const sig = fullSig(dl, adds, dels);
    if (sig === diffSigRef.current) return;
    diffSigRef.current = sig;
    diffLinesRef.current = dl;
    setDiffLines(dl);
    setAddLines(adds);
    setDelLines(dels);
    // A row that just became changed because the user edited it is ticked
    // on by default — their edit is clearly meant to be committed — once
    // explicit line selection is active.
    if (selMode) {
      if (markedN.length) setSelAdd((prev) => new Set([...prev, ...markedN]));
      if (markedO.length) setSelDel((prev) => new Set([...prev, ...markedO]));
    }
  };
  const rediffSeq = useRef(0);
  const rediffTimer = useRef<number | null>(null);
  /** Record which doc lines an edit transaction touched, remapping any
      previously recorded marks past the change so the dots keep pointing
      at the same content when lines are inserted or removed. */
  const onEdited = (u: ViewUpdate) => {
    const os = u.startState.doc;
    const st = u.state.doc;
    const rs: { of: number; ot: number; nf: number; nt: number }[] = [];
    u.changes.iterChangedRanges((f, t, oldF, oldT) => {
      rs.push({
        of: os.lineAt(oldF).number,
        ot: os.lineAt(Math.min(oldT, os.length)).number,
        nf: st.lineAt(f).number,
        nt: st.lineAt(Math.min(t, st.length)).number,
      });
    });

    const out = new Set<number>();
    for (const m of appEditedRef.current) {
      let x = m;
      for (const r of rs) {
        if (x >= r.of && x <= r.ot) x = r.nf;
        else if (x > r.ot) x += r.nt - r.nf + 1 - (r.ot - r.of + 1);
      }
      out.add(x);
    }
    for (const r of rs) for (let l = r.nf; l <= r.nt; l++) out.add(l);
    setAppEditedBoth(out);
    // Persist alongside the draft so the dots survive file/repo switches.
    useAppStore.getState().setDraftEdits(draftKey, [...out]);

    // Pre-edit text: shift existing origins with the same remap, and
    // capture the old text the first time a line is touched (positional
    // pairing, same as the gutter rows).
    const orig = new Map<number, string>();
    for (const [ln, txt] of lineOrigRef.current) {
      let x = ln;
      for (const r of rs) {
        if (x >= r.of && x <= r.ot) x = r.nf;
        else if (x > r.ot) x += r.nt - r.nf + 1 - (r.ot - r.of + 1);
      }
      orig.set(x, txt);
    }
    for (const r of rs) {
      const oldCount = r.ot - r.of + 1;
      for (let k = 0; k < r.nt - r.nf + 1; k++) {
        const nl = r.nf + k;
        if (orig.has(nl) || k >= oldCount) continue;
        orig.set(nl, os.line(r.of + k).text);
      }
    }
    lineOrigRef.current = orig;
    useAppStore
      .getState()
      .setDraftLineOrig(draftKey, Object.fromEntries(orig));
  };
  const onEditorDoc = (t: string) => {
    // The document before this edit — the "before" side of the
    // same-count merge's text comparison.
    const prevNew = lastNewTextRef.current;
    lastNewTextRef.current = t;
    const countChanged = t.split("\n").length !== newText.split("\n").length;
    setNewText(t);
    // Park the edit in the store so it survives file/repo switches.
    useAppStore.getState().setDraft(draftKey, t);
    if (!dirty) {
      setDirty(true);
      setDirtyFile(path);
    }
    if (countChanged) {
      // Line numbers shifted — re-diff now or the view desyncs.
      if (rediffTimer.current != null) {
        window.clearTimeout(rediffTimer.current);
        rediffTimer.current = null;
      }
      applyRediff(t);
    } else if (rediffTimer.current == null) {
      // Same line count — line numbers stay valid; let the diff settle and
      // re-check. applyRediff skips the state update when the structure is
      // unchanged (diffSig guard), so a within-line edit on an already
      // changed line produces no churn and cannot desync the row lock. An
      // edit on a context line DOES restructure (context -> add/del pair)
      // and is applied, which updates the gutter tints.
      const gen = genRef.current;
      rediffTimer.current = window.setTimeout(() => {
        rediffTimer.current = null;
        if (genRef.current !== gen) return; // file reloaded in the meantime
        // Same line count — merge onto the on-screen structure keyed on
        // the document text (see mergeSameCount). No fresh git diff, so
        // rows cannot re-pair.
        applyRediff(t, oldText, true, prevNew);
      }, 350);
    }
  };
  useEffect(
    () => () => {
      if (rediffTimer.current != null) window.clearTimeout(rediffTimer.current);
    },
    []
  );

  // ----- right-click "use the other side" ---------------------------------
  // New-file line -> paired old-file line (positional pairing, same as the
  // rows). Only lines that actually have an opposite side can adopt it.
  const newRowToOld = useMemo(() => {
    const m = new Map<number, number>();
    for (const r of aligned) if (r.n != null && r.o != null) m.set(r.n, r.o);
    return m;
  }, [aligned]);

  /** Replace a slice of a working-copy line with the original's
      counterpart. wordIdx null = the whole line; otherwise the i-th
      word-diff range on both sides (they are computed in pair order).
      Dispatching into the editor flows through onEditorDoc -> re-diff. */
  const useLeft = (lineNo: number, o: number, wordIdx: number | null) => {
    const view = cmViewRef.current;
    if (!view) return;
    const line = view.state.doc.line(lineNo);
    const oldLine = oldLines[o - 1] ?? "";
    // Line.to is exclusive of the trailing newline — replacing up to it
    // covers the whole line.
    let from = line.from;
    let to = line.to;
    let insert = oldLine;
    if (wordIdx != null) {
      const nr = wordMap.n.get(lineNo)?.[wordIdx];
      const or = wordMap.o.get(o)?.[wordIdx];
      if (!nr || !or) return;
      from = line.from + nr[0];
      to = line.from + nr[1];
      insert = oldLine.slice(or[0], or[1]);
    }
    view.dispatch({ changes: { from, to, insert } });
    setCtxMenu(null);
  };

  /** Restore a line to the text it had before the in-app edit. */
  const revertEditedLine = (lineNo: number, text: string) => {
    const view = cmViewRef.current;
    if (!view) return;
    const line = view.state.doc.line(lineNo);
    view.dispatch({ changes: { from: line.from, to: line.to, insert: text } });
    setCtxMenu(null);
  };

  const onRightContextMenu = (e: React.MouseEvent) => {
    if (commit) return;
    const view = cmViewRef.current;
    if (!view) return;
    const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
    if (pos == null) return;
    const lineNo = view.state.doc.lineAt(pos).number;
    const line = view.state.doc.line(lineNo);
    const items: { label: string; run: () => void }[] = [];
    // Revert to the pre-edit (on-disk) text, when we know it and the line
    // still differs from it.
    const oText = lineOrigRef.current.get(lineNo);
    if (oText != null && oText !== line.text)
      items.push({
        label: "Revert edited line",
        run: () => revertEditedLine(lineNo, oText),
      });
    // Adopt the base side, when the line has an opposite line to take it
    // from.
    const o = addLines.has(lineNo) ? newRowToOld.get(lineNo) : undefined;
    if (o != null) {
      const off = pos - line.from;
      const ranges = wordMap.n.get(lineNo);
      const wi = ranges
        ? ranges.findIndex(([s, en]) => off >= s && off < en)
        : -1;
      if (wi >= 0)
        items.push({
          label: "Use left words",
          run: () => useLeft(lineNo, o, wi),
        });
      items.push({ label: "Use left line", run: () => useLeft(lineNo, o, null) });
      if (wi >= 0 && ranges)
        setCtxMenu({
          x: e.clientX,
          y: e.clientY,
          items,
          word: { line: lineNo, range: ranges[wi] },
        });
      else
        setCtxMenu({
          x: e.clientX,
          y: e.clientY,
          items,
          word: null,
        });
      e.preventDefault();
      return;
    }
    if (items.length === 0) return;
    e.preventDefault();
    setCtxMenu({ x: e.clientX, y: e.clientY, items, word: null });
  };

  // Close the context menu on any outside interaction or Escape.
  useEffect(() => {
    if (ctxMenu == null) return;
    const close = (e: MouseEvent) => {
      if (!(e.target as HTMLElement)?.closest?.(".ctx-menu")) setCtxMenu(null);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCtxMenu(null);
    };
    const blur = () => setCtxMenu(null);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", key);
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", key);
      window.removeEventListener("blur", blur);
    };
  }, [ctxMenu]);

  /**
   * Rebuild the new-side content walking the diff in order.
   * forCommit: keep the ticked added lines, drop the unticked ones, and
   *   restore the unticked deleted lines (what goes into the commit).
   * discard:   the inverse — the ticked changes are removed from disk.
   */
  const rebuild = (forCommit: boolean) => {
    const out: string[] = [];
    // Walk the aligned model, not the sparse diff: the model covers every
    // line of the new file, including the unchanged stretches BETWEEN
    // hunks that the sparse diff elides (walking the diff alone would
    // silently drop them from the rebuilt file).
    for (const it of aligned) {
      const n = it.n;
      const o = it.o;
      if (n == null) {
        // Pure-delete row: no new-side line. The old line survives only
        // when its change is NOT part of the result.
        if (o != null && (forCommit ? !isTickOn("del", o) : isTickOn("del", o)))
          out.push(oldLines[o - 1] ?? "");
        continue;
      }
      if (!addLines.has(n)) {
        // Unchanged row — new-side text as-is (a line the user edited in
        // the app is in addLines, so it takes the changed-pair path).
        out.push(newLines[n - 1] ?? "");
        continue;
      }
      if (o == null) {
        // Pure-add row: present only when its change is in the result.
        if (forCommit ? isTickOn("add", n) : !isTickOn("add", n))
          out.push(newLines[n - 1] ?? "");
        continue;
      }
      // Changed pair: keep the user's text when the change is in the
      // result, otherwise restore the old text.
      const keepNew = forCommit ? isTickOn("add", n) : !isTickOn("add", n);
      out.push(keepNew ? (newLines[n - 1] ?? "") : (oldLines[o - 1] ?? ""));
    }
    let s = out.join("\n");
    if (out.length > 0 && newText.endsWith("\n")) s += "\n";
    return s;
  };

  // Discard the changes that are NOT ticked for the commit.
  const discardSelected = async () => {
    if (unTicked === 0) return;
    if (dirty) {
      showToast("Save or revert your edits first, then discard lines");
      return;
    }
    try {
      const next = rebuild(false);
      await (isSvn
        ? svn.saveFile(repo.path, path, next)
        : git.saveFile(repo.path, path, next));
      showToast(
        `Discarded ${unTicked} line${unTicked === 1 ? "" : "s"} in ${path}`
      );
      setSelMode(false);
      setSelAdd(new Set());
      setSelDel(new Set());
      onRefresh();
      load();
    } catch (e) {
      showToast(`Discard failed: ${String(e)}`);
    }
  };

  // Mirror the gutter checkboxes to the store so the commit can stage
  // exactly what is ticked (partial line-level commit).
  useEffect(() => {
    if (commit) return; // history view — read-only
    if (!selMode) {
      useAppStore.getState().setLineSel(null);
      return;
    }
    const allOn =
      selAdd.size === addLines.size && selDel.size === delLines.size;
    useAppStore.getState().setLineSel({
      file: path,
      content: allOn ? null : rebuild(true),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    commit,
    selMode,
    selAdd,
    selDel,
    addLines,
    delLines,
    path,
    diffLines,
    aligned,
    newText,
  ]);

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
    // Edge strip and row both toggle just this one line.
    toggleSel("del", h.n);
  };
  // Added-line selection happens in the center gutter (checkboxes) and via
  // the "+ all" button — the right pane's rows are pure editor inputs.
  const onLeftOver = (e: React.MouseEvent) => {
    const h = hitAt(e.target);
    if (!h || !delLines.has(h.n)) {
      setHover(null);
      return;
    }
    setHoverAt("del", h.n, h.n);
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
        onO={oDel && it.o != null && isTickOn("del", it.o)}
        onN={nAdd && it.n != null && isTickOn("add", it.n)}
        midTick={midTickKeys.has(it.key)}
        onMid={midOnKeys.has(it.key)}
        editedN={it.n != null && appEdited.has(it.n)}
        selectable={!commit}
        hovO={gHov != null && oDel && it.o != null && gHov.del.has(it.o)}
        hovN={gHov != null && nAdd && it.n != null && gHov.add.has(it.n)}
      />
    );
  };

  const onGutterClick = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement;
    const mid = t.closest<HTMLElement>("[data-mid]");
    if (mid) {
      // Middle column: toggle the whole block on both sides as one unit.
      const o = Number(mid.getAttribute("data-o"));
      const n = Number(mid.getAttribute("data-n"));
      if ((o && delLines.has(o)) || (n && addLines.has(n)))
        toggleBlockPair(o || n, n || o);
      return;
    }
    // Number box: just this one line.
    const cell = t.closest<HTMLElement>("[data-side]");
    if (!cell) return;
    const side = cell.getAttribute("data-side") as Side;
    const line = Number(cell.getAttribute("data-line"));
    if (!line) return;
    toggleSel(side, line);
  };
  // Gutter hover: the left half previews the old-side changed block, the
  // right half the new-side block, the thin middle strip both — the same
  // blocks a click would toggle.
  const changedBlock = (set: Set<number>, n: number): Set<number> => {
    const [lo, hi] = blockRange(set, n);
    const s = new Set<number>();
    for (let x = lo; x <= hi; x++) s.add(x);
    return s;
  };
  const setGHovAt = (del: Set<number> | null, add: Set<number> | null) => {
    const sig =
      (del ? [...del].join(",") : "") +
      "\u0000" +
      (add ? [...add].join(",") : "");
    if (sig === gHovSig.current) return;
    gHovSig.current = sig;
    setGHov(
      del || add ? { del: del ?? new Set(), add: add ?? new Set() } : null
    );
  };
  const onGutterOver = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement;
    const cell = t.closest<HTMLElement>("[data-side]");
    if (cell) {
      const line = Number(cell.getAttribute("data-line"));
      if (!line) {
        setGHovAt(null, null);
        return;
      }
      if (cell.getAttribute("data-side") === "del")
        setGHovAt(changedBlock(delLines, line), null);
      else setGHovAt(null, changedBlock(addLines, line));
      return;
    }
    const mid = t.closest<HTMLElement>("[data-mid]");
    if (mid) {
      const o = Number(mid.getAttribute("data-o"));
      const n = Number(mid.getAttribute("data-n"));
      setGHovAt(
        o && delLines.has(o) ? changedBlock(delLines, o) : null,
        n && addLines.has(n) ? changedBlock(addLines, n) : null
      );
      return;
    }
    setGHovAt(null, null);
  };
  const onGutterOut = (e: React.MouseEvent) => {
    const to = e.relatedTarget as HTMLElement | null;
    if (!to || !to.closest(".diff-gutter")) setGHovAt(null, null);
  };
  // Which side is which: the left pane shows the original content, the
  // right pane the working copy — the only side you can edit.
  const leftLabel = commit
    ? "Before"
    : isUntracked
      ? "—"
      : isStaged
        ? "HEAD"
        : isSvn
          ? "Base (repository)"
          : "Original";
  const rightLabel = commit
    ? `Commit ${commit.hash.slice(0, 7)}`
    : isStaged
      ? "Staged (index)"
      : "Working copy";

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
        {unTicked > 0 && (
          <button
            className="btn btn-sm diff-discard-btn"
            onClick={discardSelected}
            disabled={dirty}
            title={
              dirty
                ? "Save or revert your edits first"
                : "Remove the changes that aren't ticked for the commit"
            }
          >
            Discard ({unTicked})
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
        <>
          <div className="diff-pane-labels">
            <span className="diff-pane-label">{leftLabel}</span>
            <span className="diff-pane-label-mid" />
            <span className="diff-pane-label">{rightLabel}</span>
          </div>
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
            onMouseOver={onGutterOver}
            onMouseOut={onGutterOut}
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
            /* Working-copy mode: a real CodeMirror editor of the new file,
                row-locked with the left pane and gutter (spacer bars paint
                the positions where the new side has no line). */
            <div
              className="diff-pane diff-pane-edit diff-pane-cm"
              onContextMenu={onRightContextMenu}
            >
              <DiffEditor
                key={`${path}:${loadToken}`}
                text={newText}
                aligned={aligned}
                wordN={wordMap.n}
                wordSel={ctxMenu?.word ?? null}
                addSet={addLines}
                flash={flashLine}
                onDoc={onEditorDoc}
                onEdited={onEdited}
                onView={setCmView}
                onScroll={onCmScroll}
              />
            </div>
          )}
          </div>
        </>
      )}
      {ctxMenu && (
        <div
          className="ctx-menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
        >
          {ctxMenu.items.map((it) => (
            <button key={it.label} className="ctx-menu-item" onClick={it.run}>
              {it.label}
            </button>
          ))}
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
  const numberFormat = useAppStore((s) => s.formatting.number);
  const n = formatNumber(count, numberFormat);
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
        ? `⌃ ${n} unchanged — click to hide`
        : `⋯ ${n} unchanged ⋯`}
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
  hov: boolean;
  flash?: boolean;
  ranges?: CharRange[];
  note?: string;
}) {
  const body: ReactNode =
    ranges && ranges.length > 0 ? renderWithRanges(text, ranges) : text;
  const cls = `diff-row ${change}${interactive ? " clickable" : ""}${
    hov ? " hov" : ""
  }${flash ? " flash" : ""}`;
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
 * One row of the center gutter: old line number on the left half, new line
 * number on the right half, with a tick on every changed side. Clicking a
 * number toggles that line; the middle band toggles the whole block.
 */
const GutterRow = memo(function GutterRow({
  o,
  n,
  oDel,
  nAdd,
  onO,
  onN,
  midTick,
  onMid,
  editedN,
  selectable,
  hovO,
  hovN,
}: {
  o: number | null;
  n: number | null;
  oDel: boolean;
  nAdd: boolean;
  onO: boolean;
  onN: boolean;
  midTick: boolean;
  onMid: boolean;
  editedN: boolean;
  selectable: boolean;
  hovO: boolean;
  hovN: boolean;
}) {
  return (
    <div
      className={`diff-gutter-row${oDel ? " row-del" : ""}${
        nAdd ? " row-add" : ""
      }`}
    >
      <span
        className={`diff-gcell diff-gcell-o${oDel ? " chg" : ""}${
          onO ? " on" : ""
        }${hovO ? " hov" : ""}`}
        data-side={o != null && oDel ? "del" : undefined}
        data-line={o != null && oDel ? o : undefined}
      >
        {o != null && (
          <>
            {selectable && oDel && <span data-cb className="diff-cb" />}
            {o}
          </>
        )}
      </span>
      {/* Middle column: hover previews both blocks, click toggles the
          whole block on both sides; blue while either side is ticked. */}
      <span
        className={`diff-gmid${onMid ? " on" : ""}`}
        data-mid
        data-o={oDel && o != null ? o : undefined}
        data-n={nAdd && n != null ? n : undefined}
      >
        {selectable && midTick && <span className="diff-gmid-tick" />}
      </span>
      <span
        className={`diff-gcell diff-gcell-n${nAdd ? " chg" : ""}${
          onN ? " on" : ""
        }${hovN ? " hov" : ""}`}
        data-side={n != null && nAdd ? "add" : undefined}
        data-line={n != null && nAdd ? n : undefined}
      >
        {n != null && (
          <>
            {selectable && nAdd && <span data-cb className="diff-cb" />}
            {editedN && <span className="diff-edited-dot" />}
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
