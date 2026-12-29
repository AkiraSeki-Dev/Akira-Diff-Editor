import { invoke } from "@tauri-apps/api/core";

/** One open issue of the RHS (StatusQuo) repo — the commit-issue picker. */
export interface GhIssue {
  number: number;
  title: string;
  state: string;
}

/** The RHS repo whose issues appear in the commit flow. */
export const RHS_REPO = "RHSMODS/statusquo";

/**
 * Issue references typed inline in the RHS message text — `#123`,
 * `fixes#123`, `fixes #123`, `closes #123` (and friends). Returns the
 * refs (`#123` form), deduped in order of appearance.
 */
export function inlineIssueRefs(text: string): string[] {
  const out: string[] = [];
  const re = /(?:\b(?:fixes?|closes?|resolves?)\s*)?#(\d+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const ref = `#${m[1]}`;
    if (!out.includes(ref)) out.push(ref);
  }
  return out;
}

/**
 * Normalize close-keyword spacing for GitHub: `fixes#123` → `fixes #123`
 * (the keyword + space + #N form is what GitHub's closer matches).
 */
export function normalizeIssueRefs(text: string): string {
  return text.replace(
    /\b(fixes?|closes?|resolves?)\s*#(\d+)/gi,
    "$1 #$2"
  );
}

/**
 * GitHub access for the RHS repo (public API, no token). `openIssues`
 * lists recent open issues for the type-ahead; `issue` resolves one
 * number to its title (validation for a hand-typed number).
 */
export const github = {
  openIssues: () => invoke<GhIssue[]>("github_open_issues"),
  issue: (number: number) => invoke<GhIssue | null>("github_issue", { number }),
};
