/**
 * In-process line diff, used to re-diff the right editor's text against the
 * old side after the user edits (the load-time diff comes from git/svn and
 * goes stale the moment a line is added or removed).
 *
 * Emits the same sparse unified-diff structure as the Rust parser — hunk
 * headers stored as (start-1), then context/add/del lines with 1-based
 * line numbers — so the aligned model, word map and add/del sets all work
 * unchanged. Line numbers count real lines (a file's trailing newline does
 * not create a line here); the app's split-based line arrays carry the
 * trailing phantom row, which the model's final gap() already fills.
 */

import type { DiffLine } from "./git";

export type TextDiffLine = DiffLine;

const CONTEXT = 3;
// LCS table cap for the (trimmed) middle. Real files stay far below this
// after prefix/suffix trimming; beyond it we degrade to a coarse hunk.
const MAX_CELLS = 4_000_000;

type MidOp =
  | { t: "ctx"; o: number; n: number; text: string }
  | { t: "del"; o: number; text: string }
  | { t: "add"; n: number; text: string };

/** Real lines of the text (a trailing newline does not make a line). */
function realLines(text: string): string[] {
  if (text === "") return [];
  const arr = text.split("\n");
  if (text.endsWith("\n")) arr.pop();
  return arr;
}

/**
 * LCS alignment of the (trimmed) middles. Returns the operation list with
 * 1-based line numbers relative to the full sides.
 */
function alignMiddle(
  a: string[],
  b: string[],
  aStart: number,
  bStart: number
): MidOp[] {
  const m = a.length;
  const n = b.length;
  if (m === 0)
    return b.map(
      (text, j): MidOp => ({ t: "add", n: bStart + 1 + j, text })
    );
  if (n === 0)
    return a.map(
      (text, i): MidOp => ({ t: "del", o: aStart + 1 + i, text })
    );
  if (m * n > MAX_CELLS) {
    // Degenerate: treat the whole middle as replaced (structurally valid).
    return [
      ...a.map((text, i): MidOp => ({ t: "del", o: aStart + 1 + i, text })),
      ...b.map((text, j): MidOp => ({ t: "add", n: bStart + 1 + j, text })),
    ];
  }
  const w = n + 1;
  const dp = new Int32Array((m + 1) * w);
  for (let i = m - 1; i >= 0; i--)
    for (let j = n - 1; j >= 0; j--)
      dp[i * w + j] =
        a[i] === b[j]
          ? dp[(i + 1) * w + j + 1] + 1
          : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
  const out: MidOp[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ t: "ctx", o: aStart + 1 + i, n: bStart + 1 + j, text: a[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) {
      // Prefer deleting before adding — changed lines read old-above-new.
      out.push({ t: "del", o: aStart + 1 + i, text: a[i] });
      i++;
    } else {
      out.push({ t: "add", n: bStart + 1 + j, text: b[j] });
      j++;
    }
  }
  while (i < m) {
    out.push({ t: "del", o: aStart + 1 + i, text: a[i] });
    i++;
  }
  while (j < n) {
    out.push({ t: "add", n: bStart + 1 + j, text: b[j] });
    j++;
  }
  return out;
}

export function textDiff(oldText: string, newText: string): TextDiffLine[] {
  const oL = realLines(oldText);
  const nL = realLines(newText);
  if (oldText === newText) return [];

  // Trim the common prefix and suffix — the changed middle is usually tiny.
  let p = 0;
  while (p < oL.length && p < nL.length && oL[p] === nL[p]) p++;
  let s = 0;
  while (
    s < oL.length - p &&
    s < nL.length - p &&
    oL[oL.length - 1 - s] === nL[nL.length - 1 - s]
  )
    s++;

  const ops: MidOp[] = [
    ...oL.slice(0, p).map((text, i) => ({
      t: "ctx" as const,
      o: i + 1,
      n: i + 1,
      text,
    })),
    ...alignMiddle(oL.slice(p, oL.length - s), nL.slice(p, nL.length - s), p, p),
    ...Array.from({ length: s }, (_, k) => ({
      t: "ctx" as const,
      o: oL.length - s + 1 + k,
      n: nL.length - s + 1 + k,
      text: oL[oL.length - s + k],
    })),
  ];

  // Group changed ops into hunks with up to CONTEXT lines around them.
  const out: TextDiffLine[] = [];
  let i = 0;
  while (i < ops.length) {
    if (ops[i].t === "ctx") {
      i++;
      continue;
    }
    // Advance to the end of the change region. An unchanged run closes the
    // hunk only when it is at least 2*CONTEXT long — shorter gaps would
    // make the two hunks' context overlap (unified diff merges them).
    let j = i;
    while (j < ops.length) {
      if (ops[j].t !== "ctx") {
        j++;
        continue;
      }
      let k = j;
      while (k < ops.length && ops[k].t === "ctx") k++;
      if (k - j >= CONTEXT * 2) break;
      j = k;
    }
    // Up to CONTEXT trailing context lines from the closing run.
    let end = j;
    while (end < ops.length && ops[end].t === "ctx" && end - j < CONTEXT) end++;
    // Up to CONTEXT leading context lines.
    let start = i;
    while (start > 0 && ops[start - 1].t === "ctx" && i - start < CONTEXT)
      start--;

    const region = ops.slice(start, end);
    let firstOld: number | null = null;
    let firstNew: number | null = null;
    let oldCount = 0;
    let newCount = 0;
    for (const op of region) {
      if (op.t !== "add" && firstOld == null) firstOld = op.o;
      if (op.t !== "del" && firstNew == null) firstNew = op.n;
      if (op.t !== "add") oldCount++;
      if (op.t !== "del") newCount++;
    }
    out.push({
      kind: "hunk",
      oldLine: (firstOld ?? 1) - 1,
      newLine: (firstNew ?? 1) - 1,
      text: `@@ -${(firstOld ?? 1)},${oldCount} +${(firstNew ?? 1)},${newCount} @@`,
    });
    for (const op of region) {
      if (op.t === "ctx")
        out.push({ kind: "context", oldLine: op.o, newLine: op.n, text: op.text });
      else if (op.t === "del")
        out.push({ kind: "del", oldLine: op.o, newLine: null, text: op.text });
      else
        out.push({ kind: "add", oldLine: null, newLine: op.n, text: op.text });
    }
    // "\ No newline at end of file" for the side whose last line is in
    // this hunk and lacks the trailing newline.
    const last = ops[ops.length - 1];
    if (last && region[region.length - 1] === last) {
      if (
        oldText !== "" &&
        !oldText.endsWith("\n") &&
        last.t !== "add" &&
        last.o === oL.length
      )
        out.push({
          kind: "note",
          oldLine: null,
          newLine: null,
          text: "\\ No newline at end of file",
        });
      if (
        newText !== "" &&
        !newText.endsWith("\n") &&
        last.t !== "del" &&
        last.n === nL.length
      )
        out.push({
          kind: "note",
          oldLine: null,
          newLine: null,
          text: "\\ No newline at end of file",
        });
    }
    i = end;
  }
  return out;
}
