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
    let s = m.index;
    // Fold a directly attached leading hyphen into the token so a sign
    // flip ("-90" -> "90") reads as a changed word, not an identical one.
    if (s > 0 && line[s - 1] === "-") s--;
    const e = m.index + m[0].length;
    out.push({ s, e, w: line.slice(s, e) });
  }
  return out;
}

/** Refuse to DP over monster lines — full-line highlight instead. */
const MAX_CELLS = 60_000;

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
