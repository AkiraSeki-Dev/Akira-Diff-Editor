/**
 * Word-level diff inside a pair of changed lines (the GitHub-Desktop style
 * "highlight the words that actually moved" effect).
 *
 * Lines are tokenised into words, an LCS is run over the word sequences, and
 * the words that don't match are merged into character ranges that the diff
 * viewer can wrap in <mark> elements.
 */

export type CharRange = [start: number, end: number];

interface Tok {
  s: number; // char offset in the source line
  e: number;
  w: string;
}

function wordTokens(line: string): Tok[] {
  const out: Tok[] = [];
  const re = /[A-Za-z0-9_]+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    out.push({ s: m.index, e: m.index + m[0].length, w: m[0] });
  }
  return out;
}

/** Refuse to DP over monster lines — full-line highlight instead. */
const MAX_CELLS = 60_000;

/**
 * Pair a run of deleted lines with a run of added lines by word similarity
 * (order-preserving, no crossings) instead of position. Positional pairing
 * glues unrelated lines together when the run contains reordered lines, and
 * the word diff then "highlights" the difference between lines that were
 * never really changed relative to each other.
 *
 * Lines that stay unpaired after the similarity pass are then glued up
 * positionally (i-th leftover del with i-th leftover add) — GitHub pairs
 * every line of the shorter side, so blank filler rows only appear on the
 * side that actually has excess lines.
 *
 * Returns [oldLine, newLine] pairs sorted by old line number.
 */
export function matchRuns(
  dels: number[],
  adds: number[],
  oldLines: string[],
  newLines: string[]
): Array<[number, number]> {
  const D = dels.length;
  const A = adds.length;
  if (D === 0 || A === 0) return [];

  const positional = (): Array<[number, number]> => {
    const m = Math.min(D, A);
    const out: Array<[number, number]> = [];
    for (let k = 0; k < m; k++) out.push([dels[k], adds[k]]);
    return out;
  };
  // The matching DP is O(D·A) similarity computations; keep it bounded.
  if (D * A > 2500) return positional();

  const dTok = dels.map((n) => wordTokens(oldLines[n - 1] ?? ""));
  const aTok = adds.map((n) => wordTokens(newLines[n - 1] ?? ""));

  // Word-LCS length, normalised by the shorter line (1 = one line's words all
  // occur in the other, in order).
  const sim = (i: number, j: number): number => {
    const a = dTok[i];
    const b = aTok[j];
    if (a.length === 0 || b.length === 0) return 0;
    const n = a.length;
    const m = b.length;
    const w = m + 1;
    const dp = new Int32Array((n + 1) * w);
    for (let x = n - 1; x >= 0; x--) {
      for (let y = m - 1; y >= 0; y--) {
        dp[x * w + y] =
          a[x].w === b[y].w
            ? dp[(x + 1) * w + y + 1] + 1
            : Math.max(dp[(x + 1) * w + y], dp[x * w + y + 1]);
      }
    }
    return dp[0] / Math.min(n, m);
  };

  const THRESHOLD = 0.5;
  const W = A + 1;
  const dp = new Float64Array((D + 1) * W);
  const choice = new Uint8Array((D + 1) * W); // 0 drop del, 1 drop add, 2 pair
  for (let i = 1; i <= D; i++) {
    for (let j = 1; j <= A; j++) {
      let best = dp[(i - 1) * W + j];
      let c = 0;
      if (dp[i * W + j - 1] > best) {
        best = dp[i * W + j - 1];
        c = 1;
      }
      const s = sim(i - 1, j - 1);
      if (s >= THRESHOLD && dp[(i - 1) * W + j - 1] + s > best) {
        best = dp[(i - 1) * W + j - 1] + s;
        c = 2;
      }
      dp[i * W + j] = best;
      choice[i * W + j] = c;
    }
  }

  const out: Array<[number, number]> = [];
  let i = D;
  let j = A;
  while (i > 0 && j > 0) {
    const c = choice[i * W + j];
    if (c === 2) {
      out.push([dels[i - 1], adds[j - 1]]);
      i--;
      j--;
    } else if (c === 1) {
      j--;
    } else {
      i--;
    }
  }
  out.reverse();

  // Leftover gluing: pair each unpaired del with the next unpaired add so the
  // run renders as changed-pair rows (whole-line tint, no blank cells).
  // Glue segment by segment between the similarity pairs so the result stays
  // order-preserving — a glued pair must not cross a similarity pair (that
  // would scramble the new-file line order in the right pane).
  const forced = out;
  const fD = new Set(forced.map((p) => p[0]));
  const fA = new Set(forced.map((p) => p[1]));
  const leftD = dels.filter((d) => !fD.has(d));
  const leftA = adds.filter((a) => !fA.has(a));
  const glued: Array<[number, number]> = [];
  let di = 0;
  let ai = 0;
  for (const [d, a] of forced) {
    let dEnd = di;
    while (dEnd < leftD.length && leftD[dEnd] < d) dEnd++;
    let aEnd = ai;
    while (aEnd < leftA.length && leftA[aEnd] < a) aEnd++;
    const count = Math.min(dEnd - di, aEnd - ai);
    for (let k = 0; k < count; k++)
      glued.push([leftD[di + k], leftA[ai + k]]);
    di = dEnd;
    ai = aEnd;
  }
  const tail = Math.min(leftD.length - di, leftA.length - ai);
  for (let k = 0; k < tail; k++)
    glued.push([leftD[di + k], leftA[ai + k]]);
  out.push(...glued);
  out.sort((x, y) => x[0] - y[0]);
  return out;
}

export function wordRanges(
  oldLine: string,
  newLine: string
): { old: CharRange[]; new: CharRange[] } | null {
  if (oldLine === newLine) return null;
  const a = wordTokens(oldLine);
  const b = wordTokens(newLine);
  if (a.length === 0 || b.length === 0) return null;
  if (a.length * b.length > MAX_CELLS) return null;

  const n = a.length;
  const m = b.length;
  const w = m + 1;
  // LCS suffix table, bottom-up.
  const dp = new Int32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] =
        a[i].w === b[j].w
          ? dp[(i + 1) * w + j + 1] + 1
          : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }

  // Walk the LCS, marking words that have no partner.
  const aBad = new Uint8Array(n);
  const bBad = new Uint8Array(m);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i].w === b[j].w) {
      i++;
      j++;
    } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) {
      aBad[i] = 1;
      i++;
    } else {
      bBad[j] = 1;
      j++;
    }
  }
  while (i < n) aBad[i++] = 1;
  while (j < m) bBad[j++] = 1;

  const merge = (toks: Tok[], bad: Uint8Array): CharRange[] => {
    const out: CharRange[] = [];
    let s = -1;
    for (let k = 0; k < toks.length; k++) {
      if (bad[k]) {
        if (s === -1) s = toks[k].s;
      } else if (s !== -1) {
        out.push([s, toks[k - 1].e]);
        s = -1;
      }
    }
    if (s !== -1) out.push([s, toks[toks.length - 1].e]);
    return out;
  };

  const old = merge(a, aBad);
  const next = merge(b, bBad);
  if (old.length === 0 && next.length === 0) return null;
  return { old, new: next };
}
