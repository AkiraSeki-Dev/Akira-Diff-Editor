import { useEffect, useMemo, useRef, useState } from "react";
import type { Repo as RepoT } from "../store/useAppStore";
import { displayAlias, useAppStore } from "../store/useAppStore";
import { git } from "../lib/git";
import type { ChangedFile } from "../lib/git";
import { svn } from "../lib/svn";
import { isBohemiaFolder, isRhsFolder } from "../lib/folderMarks";
import { ai, extAiProvider, ticketUrl } from "../lib/ai";
import { jira, keysInText, ticketKey, ticketKeys } from "../lib/jira";
import type { JiraIssue, JiraLinkedItem, JiraSearchResult } from "../lib/jira";
import {
  github,
  inlineIssueRefs,
  normalizeIssueRefs,
  type GhIssue,
} from "../lib/github";
import Modal from "./Modal";

/**
 * RHS (StatusQuo) changelog symbols — the character at the start of a
 * commit line is what puts it in the public changelog.
 */
const RHS_KINDS = [
  { sym: "+", label: "Added" },
  { sym: "-", label: "Removed" },
  { sym: "^", label: "Improved" },
  { sym: "@", label: "Fixed" },
] as const;

// The RHS open-issues list belongs to RHSMODS/statusquo, not the local
// checkout — cache it once per session so repo switches don't re-hit the
// GitHub API (unauthenticated rate limit is 60/h).
let ghIssuesCache: GhIssue[] | null = null;

// RHS vehicle names are full of dashes (T-14, BMP-1, 6B45) — strip
// non-alphanumerics from both sides so "T14" finds "T-14" and vice versa.
const normTitle = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const titleMatch = (title: string, q: string) =>
  normTitle(title).includes(normTitle(q));

interface Props {
  repo: RepoT;
  onRefresh: () => void;
}

/** Group a linked ticket by what asset it's about: the first segment of
    its summary ("Config Phase 3: …" → Config, "Vehicle – AH1F – …" →
    Vehicle, "Audio: Vehicles: …" → Audio). */
function linkedCategory(summary: string): string {
  const head = summary.split(/[:–-]/)[0].trim();
  const norm = head.replace(/phase\s*\d+/gi, "").replace(/\s+/g, " ").trim();
  return norm || "Other";
}

/** "Done-ish" statuses — the "Open" filter preset hides these so the
    list isn't a wall of already-finished tickets. */
const DONE_STATUSES = new Set(["closed", "resolved", "done", "passed"]);

// Canonical A4 workflow order for sorting the status chips.
const STATUS_ORDER = [
  "Backlog",
  "To Do",
  "Open",
  "Under Investigation",
  "In Progress",
  "Active",
  "Configuration",
  "PRE-Alpha",
  "Alpha",
  "Alpha Candidate",
  "Beta",
  "Gold",
  "Test Pending",
  "In Test",
  "Waiting for fix",
  "Pending Approval",
  "Blocked",
  "Reopened",
  "Resolved",
  "Passed",
  "Done",
  "Closed",
];

/** "old => new" renames commit under the new name; show just the filename. */
function baseName(p: string): string {
  const target = p.includes(" => ") ? p.split(" => ")[1] : p;
  return target.split("/").pop() ?? target;
}

function verbFor(f: ChangedFile): string {
  const s = f.indexStatus + f.worktreeStatus;
  if (s.includes("?") || s.includes("A")) return "Create";
  if (s.includes("R")) return "Rename";
  if (s.includes("D")) return "Delete";
  return "Update";
}

/**
 * The Jira key (full or partial) ending at the cursor — "fix lods A4-3|".
 * null when the token isn't a plausible key prefix (no dash, glued to a
 * word, or too short to be one).
 */
function ticketTokenAt(
  text: string,
  sel: number
): { start: number; token: string } | null {
  const m = text.slice(0, sel).match(/([A-Za-z][A-Za-z0-9]*-\d*)$/);
  if (!m) return null;
  const start = sel - m[1].length;
  if (start > 0 && /[A-Za-z0-9]/.test(text[start - 1])) return null;
  const token = m[1].toUpperCase();
  if (token.length < 3) return null;
  return { start, token };
}

/**
 * Left pane of the Changes tab: one flat list of changed files with a
 * commit checkbox per row (GitHub Desktop style — everything is checked
 * by default; right-click → Include/Exclude to change that). Commit
 * stages exactly the checked files, so push only carries them.
 */
export default function ChangesView({ repo, onRefresh }: Props) {
  const status = useAppStore((s) => s.status);
  const statusError = useAppStore((s) => s.statusError);
  const selectedFile = useAppStore((s) => s.selectedFile);
  const setSelectedFile = useAppStore((s) => s.setSelectedFile);
  const dirtyFile = useAppStore((s) => s.dirtyFile);
  const lineSel = useAppStore((s) => s.lineSel);
  const setLineSel = useAppStore((s) => s.setLineSel);
  const bumpDiffReload = useAppStore((s) => s.bumpDiffReload);
  const showToast = useAppStore((s) => s.showToast);
  const setBusy = useAppStore((s) => s.setBusy);
  const busy = useAppStore((s) => s.busy);
  const merge = useAppStore((s) => s.merge);

  const [summary, setSummary] = useState("");
  const [description, setDescription] = useState("");
  const [ticket, setTicket] = useState("");
  /** Fetched Jira Cloud tickets for the typed keys (the field accepts
      several — multiple prefabs → multiple tickets). Shown next to the
      input and fed to the LLM as context for Generate. */
  const [ticketIssues, setTicketIssues] = useState<JiraIssue[]>([]);
  // Error text is no longer displayed (no free-text ticket field) — the
  // setter stays so the lookup effect can record failures.
  const [, setTicketIssueErr] = useState<string | null>(null);
  /** Type-ahead hits while the ticket field isn't a full key yet. */
  const [ticketSearch, setTicketSearch] = useState<JiraSearchResult[] | null>(
    null
  );
  /** The ticket's "Linked work items" (Jira's panel) — grouped by the
      asset type each one is about. null = nothing to show yet. */
  const [ticketLinked, setTicketLinked] = useState<JiraLinkedItem[] | null>(null);
  /** Active asset group chip; null = all. */
  const [linkedFilter, setLinkedFilter] = useState<string | null>(null);
  /** Active status chip: "all" | "open" (preset, hides done-ish) | a
      status name. Defaults to "open" so the list isn't a wall of Closed. */
  const [linkedStatus, setLinkedStatus] = useState<string>("open");
  /** Same filter for the search-results list. */
  const [searchStatus, setSearchStatus] = useState<string>("open");
  /** True when a Jira Cloud email + token is stored in Credential Manager. */
  const [jiraCreds, setJiraCreds] = useState(false);
  const [generating, setGenerating] = useState(false);
  /** True once the user accepts a generated summary — releases the
      single-file auto-text lock so the generated message is editable. */
  const [summaryTouched, setSummaryTouched] = useState(false);
  const [committing, setCommitting] = useState(false);
  // Bohemia SVN: must acknowledge the [Forced] bypass before committing.
  const [forceConfirm, setForceConfirm] = useState(false);
  // RHS: open issues of RHSMODS/statusquo — resolves the titles of the
  // issue refs typed into the message text.
  const [ghIssues, setGhIssues] = useState<GhIssue[] | null>(ghIssuesCache);
  const [ghErr, setGhErr] = useState<string | null>(null);
  // RHS: issues resolved by number that weren't in the recent-100 list.
  const [ghExtra, setGhExtra] = useState<GhIssue[] | null>(null);
  // RHS: cursor insertion for the changelog-symbol chips.
  const summaryRef = useRef<HTMLTextAreaElement>(null);
  // RHS: textarea cursor position — drives the issue type-ahead.
  const [taSel, setTaSel] = useState(0);
  // Bohemia: the "Jira tickets" chip's search panel.
  const [jiraPickerOpen, setJiraPickerOpen] = useState(false);
  const [jiraPickerQ, setJiraPickerQ] = useState("");
  const [jiraPickerRes, setJiraPickerRes] = useState<JiraSearchResult[] | null>(null);
  // Bohemia: Excel-style typeahead — a ticket key (full or partial) at the
  // cursor position completes from a search, accepted with Tab.
  const [jiraTaRes, setJiraTaRes] = useState<JiraSearchResult[] | null>(null);
  const [jiraTaIdx, setJiraTaIdx] = useState(0);
  // RHS: the "fixes #" chip's issue search panel.
  const [ghPickerOpen, setGhPickerOpen] = useState(false);
  const [ghPickerQ, setGhPickerQ] = useState("");
  const [filter, setFilter] = useState("");
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    file: ChangedFile;
    /** SVN rows have no git actions (discard/stage). */
    hasDiscard: boolean;
    /** Unmerged file — the menu offers "Mark conflict resolved" instead. */
    conflict: boolean;
  } | null>(null);
  // Windows-style multi-select: plain click = single, Ctrl = toggle,
  // Shift = range from the anchor.
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  // Files the user unticked (excluded from the commit). Empty = all in.
  const [excluded, setExcluded] = useState<Set<string>>(new Set());

  // Fresh repo → no stale selection / checkboxes, and no stale ticket
  // integration (a Bohemia repo's selected Jira tickets / open picker
  // must not leak into the next repo's commit).
  useEffect(() => {
    setSel(new Set());
    setAnchor(null);
    setExcluded(new Set());
    setTicket("");
    setTicketIssues([]);
    setTicketLinked(null);
    setJiraPickerOpen(false);
    setJiraPickerQ("");
    setGhPickerOpen(false);
    setGhPickerQ("");
  }, [repo.path]);

  // Folder marks from the store — re-renders when a Bohemia/RHS mark is
  // set in the sidebar, so the panel switches flavour immediately.
  const folderMarks = useAppStore((s) => s.folderMarks);
  const isSvn = repo.kind === "svn";
  // Bohemia SVN: commits normally go through the Engine; the only in-app
  // path is a Force commit, which tags the message [Forced] to bypass the
  // engine requirement.
  const isBohemiaSvn = isSvn && isBohemiaFolder(repo.category, folderMarks);
  // RHS-marked content: GitHub issues (RHSMODS/statusquo) replace Jira in
  // the ticket field, and the message follows the RHS changelog syntax
  // (+ Added / - Removed / ^ Improved / @ Fixed per line).
  const isRhs = isRhsFolder(repo.category, folderMarks);
  // Jira (chip, picker, ticket chips, URL append) is a Bohemia thing —
  // unmarked git repos get a plain summary, no ticket integration.
  const isBohemia = isBohemiaFolder(repo.category, folderMarks);

  // Is a Jira Cloud email + token stored? (webview sees only the flag.)
  // Only Bohemia-marked repos use Jira — skip the lookup elsewhere.
  useEffect(() => {
    if (!isBohemia) return;
    let live = true;
    jira
      .credStatus()
      .then((ok) => live && setJiraCreds(ok))
      .catch(() => live && setJiraCreds(false));
    return () => {
      live = false;
    };
  }, [isBohemia]);

  // De-bounced Jira lookup as the ticket keys are typed — validates them
  // and grabs the summaries/descriptions so Generate can ground the
  // message in what the tickets actually say. Several keys fetch in
  // parallel; a bad one doesn't sink the good ones. Skipped silently
  // when no creds.
  const ticketReq = useRef(0);
  useEffect(() => {
    const keys = ticketKeys(ticket);
    setTicketIssues([]);
    setTicketIssueErr(null);
    if (!isBohemia || keys.length === 0 || !jiraCreds) return;
    const id = ++ticketReq.current;
    const t = setTimeout(() => {
      void Promise.allSettled(
        keys.slice(0, 5).map((k) => jira.issue(k))
      ).then((res) => {
        if (ticketReq.current !== id) return;
        const ok = res
          .filter(
            (r): r is PromiseFulfilledResult<JiraIssue> =>
              r.status === "fulfilled"
          )
          .map((r) => r.value);
        if (ok.length > 0) {
          setTicketIssues(ok);
        } else {
          const err = res.find((r) => r.status === "rejected");
          setTicketIssueErr(
            err && err.status === "rejected" ? String(err.reason) : "lookup failed"
          );
        }
      });
    }, 450);
    return () => clearTimeout(t);
  }, [ticket, jiraCreds, isBohemia]);

  // While the field holds a partial (not yet a full key), search Jira by
  // summary so the ticket can be found without knowing its key.
  const searchReq = useRef(0);
  useEffect(() => {
    const v = ticket.trim();
    // Type-ahead only for a single, not-yet-a-key token — with several
    // tickets in the field there's nothing to disambiguate.
    if (
      !isBohemia ||
      !jiraCreds ||
      v.length < 2 ||
      v.split(/[\s,]+/).filter(Boolean).length !== 1 ||
      ticketKey(v) !== ""
    ) {
      setTicketSearch(null);
      return;
    }
    const id = ++searchReq.current;
    const t = setTimeout(() => {
      jira
        .search(v)
        .then((res) => {
          if (searchReq.current !== id) return;
          setTicketSearch(res);
        })
        .catch(() => {
          if (searchReq.current === id) setTicketSearch(null);
        });
    }, 350);
    return () => clearTimeout(t);
  }, [ticket, jiraCreds, isBohemia]);

  // "Jira tickets" chip panel: debounced search over the panel's own
  // query (the commit ticket field itself only ever holds keys).
  const jiraPickerReq = useRef(0);
  useEffect(() => {
    if (!jiraPickerOpen) {
      setJiraPickerRes(null);
      return;
    }
    const q = jiraPickerQ.trim();
    if (!jiraCreds || q.length < 2) {
      setJiraPickerRes(null);
      return;
    }
    const id = ++jiraPickerReq.current;
    const t = setTimeout(() => {
      jira
        .search(q)
        .then((res) => {
          if (jiraPickerReq.current === id) setJiraPickerRes(res);
        })
        .catch(() => {
          if (jiraPickerReq.current === id) setJiraPickerRes(null);
        });
    }, 350);
    return () => clearTimeout(t);
  }, [jiraPickerOpen, jiraPickerQ, jiraCreds]);

  // Excel-style typeahead: a key (or prefix) at the textarea cursor
  // searches Jira; Tab accepts the highlighted hit.
  const jiraTaReq = useRef(0);
  useEffect(() => {
    if (!isBohemia || !jiraCreds) {
      setJiraTaRes(null);
      setJiraTaIdx(0);
      return;
    }
    const tok = ticketTokenAt(summary, taSel);
    if (!tok) {
      setJiraTaRes(null);
      setJiraTaIdx(0);
      return;
    }
    const id = ++jiraTaReq.current;
    const t = setTimeout(() => {
      jira
        .search(tok.token)
        .then((res) => {
          if (jiraTaReq.current !== id) return;
          let hits = res.slice(0, 6);
          // A prefix with digits should match the key itself, not just
          // tickets whose title fuzzy-matches.
          if (/\d$/.test(tok.token)) {
            const f = hits.filter((r) =>
              r.key.toLowerCase().startsWith(tok.token.toLowerCase())
            );
            if (f.length) hits = f;
          }
          setJiraTaRes(hits);
        })
        .catch(() => {
          if (jiraTaReq.current === id) setJiraTaRes(null);
        });
    }, 300);
    return () => clearTimeout(t);
  }, [summary, taSel, isBohemia, jiraCreds]);

  /**
   * Accept a typeahead hit: the typed token (partial or full key) is
   * replaced with the ticket's full Jira browse URL.
   */
  const acceptTaKey = (key: string) => {
    const tok = ticketTokenAt(summary, taSel);
    if (!tok) return;
    setJiraTaRes(null);
    setJiraTaIdx(0);
    const url = ticketUrl(key);
    const next = summary.slice(0, tok.start) + url + " " + summary.slice(taSel);
    const pos = tok.start + url.length + 1;
    setSummary(next);
    setSummaryTouched(true);
    // Synchronous (not in the rAF below) so the typeahead effect sees the
    // new cursor and closes instead of re-searching a stale prefix.
    setTaSel(pos);
    requestAnimationFrame(() => {
      const ta = summaryRef.current;
      if (ta) {
        ta.focus();
        ta.setSelectionRange(pos, pos);
      }
    });
  };

  // Once a ticket resolves, pull its linked work items — the sub-assets
  // (Config phases, Audio, Art…) and bugs it's tied to, like Jira's
  // "Linked work items" panel.
  const linkedReq = useRef(0);
  useEffect(() => {
    setTicketLinked(null);
    setLinkedFilter(null);
    setLinkedStatus("open");
    // The first ticket is the "main" one — its linked items are the list.
    const key = ticketIssues[0]?.key;
    if (!key) return;
    const id = ++linkedReq.current;
    jira
      .linked(key)
      .then((items) => {
        if (linkedReq.current !== id) return;
        setTicketLinked(items);
      })
      .catch(() => {
        if (linkedReq.current === id) setTicketLinked([]);
      });
  }, [ticketIssues[0]?.key]);

  // Group chips, biggest group first; status chips in workflow order.
  const linkedCategories = useMemo(() => {
    if (!ticketLinked) return [];
    const counts = new Map<string, number>();
    for (const it of ticketLinked) {
      const c = linkedCategory(it.summary);
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([c]) => c);
  }, [ticketLinked]);
  /** Status chips for a list of (key, summary, status) rows, in A4
      workflow order — shared by the search and linked-work-items lists. */
  const statusChips = (items: { status: string }[]) => {
    const present = new Set(items.map((it) => it.status).filter(Boolean));
    const rank = (s: string) => {
      const i = STATUS_ORDER.indexOf(s);
      return i === -1 ? 999 : i;
    };
    return [...present].sort(
      (a, b) => rank(a) - rank(b) || a.localeCompare(b)
    );
  };
  const passesStatus = (status: string, filter: string) =>
    filter === "all" ||
    (filter === "open"
      ? !DONE_STATUSES.has(status.toLowerCase())
      : status === filter);
  const searchStatuses = useMemo(
    () => (ticketSearch ? statusChips(ticketSearch) : []),
    [ticketSearch]
  );
  // If the picked status isn't among the new results, fall back to Open
  // rather than showing an empty list.
  const searchStatusEff =
    searchStatus === "all" ||
    searchStatus === "open" ||
    ticketSearch?.some((r) => r.status === searchStatus)
      ? searchStatus
      : "open";
  const searchVisible =
    ticketSearch?.filter((r) => passesStatus(r.status, searchStatusEff)) ?? [];
  const linkedStatuses = useMemo(
    () => (ticketLinked ? statusChips(ticketLinked) : []),
    [ticketLinked]
  );
  const linkedVisible =
    ticketLinked?.filter(
      (it) =>
        (linkedFilter === null ||
          linkedCategory(it.summary) === linkedFilter) &&
        passesStatus(it.status, linkedStatus)
    ) ?? [];

  // ── RHS (StatusQuo): GitHub issues instead of Jira ──

  // The open-issue list, once per session (module-level cache above).
  useEffect(() => {
    if (!isRhs) return;
    if (ghIssuesCache) {
      setGhIssues(ghIssuesCache);
      return;
    }
    let live = true;
    setGhIssues(null);
    setGhErr(null);
    github
      .openIssues()
      .then((res) => {
        ghIssuesCache = res;
        if (live) setGhIssues(res);
      })
      .catch((e) => live && setGhErr(String(e)));
    return () => {
      live = false;
    };
  }, [isRhs]);

  // Issue refs typed inline in the message text (`#123`, `fixes #123`…).
  const ghInlineRefs = useMemo(
    () => (isRhs ? inlineIssueRefs(summary) : []),
    [isRhs, summary]
  );

  // Numbers not in the recent-100 list (older issues): debounced
  // single-number resolution so the title still shows.
  const ghExtraReq = useRef(0);
  useEffect(() => {
    if (!isRhs) return;
    setGhExtra(null);
    const missing = ghInlineRefs.map((r) => parseInt(r.slice(1), 10)).filter(
      (n) => !ghIssues?.some((i) => i.number === n)
    );
    if (missing.length === 0) return;
    const id = ++ghExtraReq.current;
    const t = setTimeout(() => {
      void Promise.allSettled(
        missing.slice(0, 5).map((n) => github.issue(n))
      ).then((res) => {
        if (ghExtraReq.current !== id) return;
        setGhExtra(
          res
            .filter(
              (r): r is PromiseFulfilledResult<GhIssue> =>
                r.status === "fulfilled" && r.value !== null
            )
            .map((r) => r.value)
        );
      });
    }, 450);
    return () => clearTimeout(t);
  }, [isRhs, ghInlineRefs, ghIssues]);

  // Every inline issue ref that resolved to a title (list + by number).
  const ghResolved = useMemo(() => {
    if (!isRhs) return [];
    const out: GhIssue[] = [];
    for (const ref of ghInlineRefs) {
      const n = parseInt(ref.slice(1), 10);
      const hit =
        ghIssues?.find((i) => i.number === n) ??
        ghExtra?.find((i) => i.number === n);
      if (hit) out.push(hit);
    }
    return out;
  }, [isRhs, ghInlineRefs, ghIssues, ghExtra]);

  // Type-ahead: the ref being typed right at the cursor — a `#` with an
  // optional partial number or title fragment after it.
  const ghQuery = useMemo(() => {
    if (!isRhs) return null;
    const m = summary.slice(0, taSel).match(/#([0-9a-zA-Z]*)$/);
    return m ? m[1] : null;
  }, [isRhs, summary, taSel]);

  const ghHits = useMemo(() => {
    if (ghQuery === null || !ghIssues) return null;
    const q = ghQuery;
    if (q === "") return ghIssues.slice(0, 8);
    if (/^\d+$/.test(q)) {
      const exact = ghIssues.filter((i) => i.number === parseInt(q, 10));
      if (exact.length > 0) return exact;
      return ghIssues
        .filter((i) => String(i.number).startsWith(q))
        .slice(0, 8);
    }
    return ghIssues
      .filter((i) => titleMatch(i.title, q))
      .slice(0, 8);
  }, [ghQuery, ghIssues]);

  // "fixes #" picker panel: same matching, over the panel's own query.
  const ghPickerHits = useMemo(() => {
    if (!ghPickerOpen || !ghIssues) return null;
    const q = ghPickerQ.trim();
    if (q === "") return ghIssues.slice(0, 10);
    if (/^\d+$/.test(q)) {
      const exact = ghIssues.filter((i) => i.number === parseInt(q, 10));
      if (exact.length > 0) return exact;
      return ghIssues
        .filter((i) => String(i.number).startsWith(q))
        .slice(0, 10);
    }
    return ghIssues
      .filter((i) => titleMatch(i.title, q))
      .slice(0, 10);
  }, [ghPickerOpen, ghPickerQ, ghIssues]);

  // Replace the partial ref at the cursor with the picked issue number.
  const pickGhIssue = (n: number) => {
    const m = summary.slice(0, taSel).match(/#([0-9a-zA-Z]*)$/);
    if (!m) return;
    const hashIdx = taSel - m[1].length - 1;
    setSummary(
      summary.slice(0, hashIdx) + `#${n}` + summary.slice(taSel)
    );
    requestAnimationFrame(() => {
      const ta = summaryRef.current;
      if (!ta) return;
      ta.focus();
      const p = hashIdx + 1 + String(n).length;
      ta.setSelectionRange(p, p);
      setTaSel(p);
    });
  };

  // Close the row context menu on any click / Escape / window blur.
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", close);
    };
  }, [ctxMenu]);

  // Right-click on a file row: suppress the browser menu and show our own.
  const openCtxMenu = (
    e: React.MouseEvent,
    file: ChangedFile,
    hasDiscard: boolean,
    conflict: boolean
  ) => {
    e.preventDefault();
    setCtxMenu({
      x: Math.min(e.clientX, window.innerWidth - 190),
      y: Math.min(e.clientY, window.innerHeight - 46),
      file,
      hasDiscard,
      conflict,
    });
  };

  // Absolute path of a changed file on disk (for open / reveal actions).
  const diskPath = (f: ChangedFile) => `${repo.path}/${f.path}`;
  // Files deleted from the working tree are gone — nothing to open.
  const onDisk = (f: ChangedFile) => f.worktreeStatus !== "D";
  // Double-click / menu "Open file": launch in the Windows default app.
  const openFile = (f: ChangedFile) =>
    git.openWithDefault(diskPath(f)).catch((e) =>
      showToast(`Could not open file: ${String(e)}`)
    );

  const files = status?.files ?? [];
  // Unmerged files (U in either slot) are merge conflicts.
  const isConflict = (f: ChangedFile) =>
    f.indexStatus === "U" || f.worktreeStatus === "U";

  // Opening a repo (or coming back to one): if nothing from this repo is
  // selected — e.g. the selection still points at the previous repo's
  // file — auto-select the first changed file so the diff is populated.
  // A selection that still exists in the list is left alone.
  useEffect(() => {
    if (!status || files.length === 0) return;
    if (selectedFile && files.some((f) => f.path === selectedFile)) return;
    const first = files[0].path;
    setSelectedFile(first);
    setSel(new Set([first]));
    setAnchor(first);
  }, [repo.path, status, selectedFile, files, setSelectedFile]);

  // Filter box (top of the pane): case-insensitive path substring.
  const q = filter.trim().toLowerCase();
  const matches = (p: string) => q === "" || p.toLowerCase().includes(q);
  const shown = files.filter((f) => matches(f.path));
  const checkedFiles = files.filter((f) => !excluded.has(f.path));
  const checkedCount = checkedFiles.length;

  // One file checked: the summary is locked to the auto text
  // ("Create x.js", "Update y.ts"…) and updates with the selection.
  // Several files: the field is free for the user to write.
  const singleFile = checkedFiles.length === 1 ? checkedFiles[0] : null;
  // RHS: no auto-text — the big box is freeform changelog text and the
  // symbol chips type the symbol in. SVN: no prefill at all — the box is
  // the commit log the user writes from scratch.
  const autoText =
    !isRhs && !isSvn && singleFile
      ? `${verbFor(singleFile)} ${baseName(singleFile.path)}`
      : null;

  // RHS symbol chip: insert "sym " at the textarea's cursor (the selection
  // survives the button taking focus) and refocus past it, so the user
  // types the asset right after. Unfocused box → insert at the start.
  // Types the full "symbol word" — "+ Added ", "@ Fixed " … — at the
  // cursor, so the user types the asset right after.
  const insertRhsSym = (k: (typeof RHS_KINDS)[number]) => {
    const ta = summaryRef.current;
    setSummaryTouched(true);
    const text = `${k.sym} ${k.label} `;
    const start = ta?.selectionStart ?? 0;
    const end = ta?.selectionEnd ?? start;
    setSummary((s) => s.slice(0, start) + text + s.slice(end));
    requestAnimationFrame(() => {
      if (!ta) return;
      ta.focus();
      const p = start + text.length;
      ta.setSelectionRange(p, p);
      setTaSel(p);
    });
  };
  // RHS "fixes" picker: drop the chosen issue in at the cursor —
  // replaces a partial ref ("; fixes #1…") or appends "; fixes #N".
  const pickGhFromPicker = (n: number) => {
    const ta = summaryRef.current;
    setSummaryTouched(true);
    const start = ta?.selectionStart ?? summary.length;
    const before = summary.slice(0, start);
    const m = before.match(/#([0-9a-zA-Z]*)$/);
    const idx = m?.index ?? 0;
    const inserted = `; fixes #${n}`;
    const next = m
      ? before.slice(0, idx) + `#${n}` + summary.slice(start)
      : before + inserted + summary.slice(start);
    setSummary(next);
    setGhPickerOpen(false);
    setGhPickerQ("");
    requestAnimationFrame(() => {
      if (!ta) return;
      ta.focus();
      const p = m ? idx + 1 + String(n).length : start + inserted.length;
      ta.setSelectionRange(p, p);
      setTaSel(p);
    });
  };
  // Hover tooltip above the darkened commit button (GitHub style).
  const commitTip =
    checkedCount === 0
      ? "Tick at least one file to commit"
      : autoText === null && summary.trim() === ""
        ? "Write a commit message first"
        : null;
  const lastAuto = useRef<string | null>(null);
  useEffect(() => {
    // A generated (or user-kept) summary wins over the auto text.
    if (summaryTouched) {
      lastAuto.current = autoText;
      return;
    }
    // Capture before mutating — the state updater may run after this body,
    // by which time the ref already holds the NEW autoText.
    const prev = lastAuto.current;
    if (autoText) {
      setSummary(autoText);
    } else if (prev !== null) {
      // Left single-file mode: clear the prefill, keep anything typed.
      setSummary((s) => (s === prev ? "" : s));
    }
    lastAuto.current = autoText;
  }, [autoText, summaryTouched]);

  // The generated-summary lock resets when the selection changes shape.
  useEffect(() => {
    setSummaryTouched(false);
  }, [repo.path, singleFile?.path]);

  const act = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    try {
      await fn();
      onRefresh();
    } catch (e) {
      showToast(`${label} failed: ${String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const discard = (f: ChangedFile) => {
    const unversioned = isSvn
      ? f.worktreeStatus === "?"
      : f.indexStatus === "?";
    const label = unversioned ? "delete the new file" : "discard changes";
    if (
      !window.confirm(
        `Discard all changes to ${f.path}? This ${label} — cannot be undone.`
      )
    )
      return;
    act("Discarding", () =>
      isSvn ? svn.revert(repo.path, f.path) : git.discard(repo.path, f.path)
    );
  };

  // Row click: plain / Ctrl / Shift, like Windows Explorer.
  const shownOrder = shown.map((f) => f.path);
  const onRowClick = (e: React.MouseEvent, f: ChangedFile) => {
    const p = f.path;
    if (e.shiftKey && anchor) {
      const a = shownOrder.indexOf(anchor);
      const b = shownOrder.indexOf(p);
      if (a !== -1 && b !== -1) {
        const [lo, hi] = a < b ? [a, b] : [b, a];
        const range = shownOrder.slice(lo, hi + 1);
        setSel((prev) => {
          const next = new Set(prev);
          range.forEach((x) => next.add(x));
          return next;
        });
      }
      return; // the diff keeps showing its current file
    }
    if (e.ctrlKey || e.metaKey) {
      setSel((prev) => {
        const next = new Set(prev);
        if (next.has(p)) next.delete(p);
        else next.add(p);
        return next;
      });
      setAnchor(p);
      return;
    }
    // Plain click: single select, and show it in the diff. Unsaved edits
    // are kept in the store's draft cache, so switching is safe.
    setSel(new Set([p]));
    setAnchor(p);
    setSelectedFile(p);
  };

  // Selection targets that still exist (a discard can remove them).
  const selTargets =
    sel.size > 1 ? [...sel].filter((p) => files.some((f) => f.path === p)) : [];

  const toggleExcluded = (p: string) =>
    setExcluded((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });
  const setExcludedMany = (paths: string[], on: boolean) =>
    setExcluded((prev) => {
      const next = new Set(prev);
      for (const p of paths) {
        if (on) next.delete(p);
        else next.add(p);
      }
      return next;
    });

  const discardMany = (fs: ChangedFile[]) => {
    if (
      !window.confirm(
        `Discard changes in ${fs.length} files? This cannot be undone.`
      )
    )
      return;
    act("Discarding", () =>
      Promise.all(
        fs.map((f) =>
          isSvn ? svn.revert(repo.path, f.path) : git.discard(repo.path, f.path)
        )
      )
    );
  };

  /**
   * The exact message the commit will carry. RHS: the box text IS the
   * multi-line changelog — symbols typed by the chips, issue refs typed
   * inline at the end — so only the keyword spacing is normalized
   * (`fixes#123` → `fixes #123`). Bohemia/git: the one line with Jira
   * URLs appended, plus the body.
   */
  const assembleMessage = () => {
    if (isRhs) return normalizeIssueRefs(summary.trim());
    // The box text IS the message — Jira links are pasted into it when a
    // ticket is picked, so nothing is appended here.
    const line = summary.trim();
    const desc = description.trim();
    if (isSvn || !desc) return line;
    return `${line}\n\n${desc}`;
  };

  const commit = async () => {
    if (!summary.trim() || checkedCount === 0) {
      // The button is darkened when it can't fire — no toast.
      return;
    }
    const fullMessage = assembleMessage();
    // Line-level selection from the diff gutter: what's ticked is what
    // gets committed. `content` is the exact file text to stage.
    const partial = lineSel && lineSel.content != null ? lineSel : null;
    if (partial && isSvn) {
      showToast("SVN commits whole files — line selection is git only");
      return;
    }
    if (partial && dirtyFile === partial.file) {
      showToast(
        `Save your edits in ${partial.file} before committing selected lines`
      );
      return;
    }
    if (isSvn && checkedFiles.some((f) => f.worktreeStatus === "C")) {
      showToast("Conflicted files can't be committed — untick them first");
      return;
    }
    setCommitting(true);
    setBusy("Committing…");
    try {
      if (!isSvn) {
        // Bring the index in line with the ticks — but only spawn a git
        // process where the index actually disagrees: unstage what's ticked
        // off, stage what's ticked on (including resolved conflicts "U"
        // and unversioned "?"). A file with line selection in the diff
        // stages the exact checked content instead of the whole file.
        const ops: Promise<unknown>[] = [];
        for (const f of files) {
          if (excluded.has(f.path)) {
            if (f.indexStatus !== " " && f.indexStatus !== "U")
              ops.push(git.unstage(repo.path, f.path));
          } else if (
            f.indexStatus === " " ||
            f.indexStatus === "?" ||
            f.indexStatus === "U"
          ) {
            ops.push(
              partial && partial.file === f.path
                ? git.stageContent(repo.path, f.path, partial.content!)
                : git.stage(repo.path, f.path)
            );
          } else if (
            f.worktreeStatus !== " " &&
            partial &&
            partial.file === f.path
          ) {
            // Already-staged file with further worktree changes: stage the
            // checked lines on top of what the index already holds.
            ops.push(git.stageContent(repo.path, f.path, partial.content!));
          }
        }
        await Promise.all(ops);
      } else {
        // SVN has no index: the ticked paths go straight to `svn commit`
        // (unversioned ones are `svn add`ed on the backend first). Bohemia
        // SVN is a Force commit — the [Forced] tag bypasses the engine
        // requirement on the server.
        const rev = await svn.commit(
          repo.path,
          checkedFiles.map((f) => f.path),
          isBohemiaSvn && !fullMessage.startsWith("[Forced]")
            ? `[Forced] ${fullMessage}`
            : fullMessage
        );
        setSummary("");
        setDescription("");
        setTicket("");
        setExcluded(new Set());
        setLineSel(null);
        showToast(rev ? `Committed r${rev}` : "Committed");
        onRefresh();
        return;
      }
      await git.commit(repo.path, fullMessage);
      setSummary("");
      setDescription("");
      setTicket("");
      setExcluded(new Set());
      setLineSel(null);
      // Partial: the file still has changes on disk — reload the open diff
      // so it shows what is left. (Safe: partial commits are blocked while
      // the editor for this file is dirty.)
      if (partial) bumpDiffReload();
      showToast("Committed");
      onRefresh();
    } catch (e) {
      showToast(`Commit failed: ${String(e)}`);
    } finally {
      setCommitting(false);
      setBusy(null);
    }
  };

  // Bohemia SVN force commits ask for explicit acknowledgement first — we
  // don't want [Forced] to become the habit. Everything else commits now.
  const canCommit =
    checkedCount > 0 && (autoText !== null || summary.trim() !== "");
  const commitOrConfirm = () => {
    if (isBohemiaSvn) {
      if (!canCommit) return;
      setForceConfirm(true);
    } else {
      commit();
    }
  };

  // LLM commit-message generation. Bohemia repos use the internal
  // ai.bistudio.com provider; everything else (RHS, unmarked) uses the
  // user's external OpenAI-compatible provider. Fills summary +
  // description for review — never commits anything.
  const generate = async () => {
    if (checkedCount === 0) return;
    setGenerating(true);
    setBusy("Generating message…");
    try {
      const provider: "bi" | "external" = isBohemia ? "bi" : "external";
      const s = useAppStore.getState();
      const hasKey =
        provider === "bi" ? await ai.keyStatus() : await ai.extKeyStatus();
      if (!hasKey) {
        showToast(
          provider === "bi"
            ? "Add your ai.bistudio.com API key in Settings → Integrations"
            : "Add an external AI key in Settings → Integrations"
        );
        return;
      }
      const files = await ai.diffFiles(
        repo.kind ?? "git",
        repo.path,
        checkedFiles.map((f) => f.path)
      );
      const rhsRefs = inlineIssueRefs(summary);
      // Bohemia: the AI writes from the diff only — tickets stay out of
      // the generated text and are appended to the end of the line at
      // commit time (several allowed). RHS: refs + fetched issue titles
      // shape the changelog wording. Unmarked: generic prompt.
      // The external provider preset decides the request shape and the
      // endpoint the diff goes to; BI is always the OpenAI-compatible one.
      const extProv = extAiProvider(s.extAiProvider);
      const text = await ai.generate(
        provider,
        provider === "bi" ? "openai" : extProv.api,
        provider === "bi" ? s.aiBaseUrl : s.extAiBaseUrl,
        provider === "bi" ? "" : s.extAiModel,
        isRhs,
        !isBohemia && !isRhs,
        isRhs ? rhsRefs.join(" ") : "",
        files,
        isRhs ? ghResolved.map((i) => `#${i.number}: ${i.title}`).join("\n") : ""
      );
      if (isRhs) {
        // The RHS output is already changelog-shaped (symbol-led lines,
        // ref at the end) — keep it verbatim in the big box; the chip
        // derives from the leading symbol.
        setSummary(text.trim());
        setDescription("");
      } else {
        // First line = subject (summary), the rest = body (description).
        const nl = text.indexOf("\n");
        if (nl === -1) {
          setSummary(text.trim());
          setDescription("");
        } else {
          setSummary(text.slice(0, nl).trim());
          setDescription(text.slice(nl + 1).trim());
        }
      }
      setSummaryTouched(true);
    } catch (e) {
      showToast(`Generate failed: ${String(e)}`);
    } finally {
      setGenerating(false);
      setBusy(null);
    }
  };

  // Add a ticket: the key goes into the ticket field (drives the linked
  // work items panel) and the browse URL is pasted into the message box
  // itself — the link is part of the message, no separate chip row.
  const addTicket = (key: string) => {
    const url = ticketUrl(key);
    setTicket((t) => {
      const v = t.trim();
      if (ticketKeys(v).includes(key)) return t;
      return v ? `${v.replace(/[\s,]+$/, "")} ${key}` : key;
    });
    setSummary((s) => {
      if (s.includes(url)) return s;
      return s ? `${s.replace(/\s+$/, "")} ${url}` : url;
    });
    // The box content changed on the user's behalf — if it was still
    // locked to the AI auto-text, the paste must count as a touch.
    setSummaryTouched(true);
  };

  // Copy the final message (exactly what the commit will carry) — for
  // pasting into the engine to validate (Bohemia) or the SVN client (RHS).
  const copyMessage = async () => {
    // Same string the commit will carry — one code path.
    const line = assembleMessage().trim();
    if (!line) return;
    try {
      await navigator.clipboard.writeText(line);
      showToast("Message copied");
    } catch {
      showToast("Couldn't copy to clipboard");
    }
  };

  // Merge conflict: stage the file as resolved — but only if the markers
  // are gone; otherwise we tell the user how many are left.
  const resolveConflict = async (f: ChangedFile) => {
    setBusy("Checking for conflict markers…");
    try {
      const markers = await git.resolveConflict(repo.path, f.path);
      if (markers > 0) {
        showToast(
          `Still has ${markers} conflict marker line(s) — remove them and try again`
        );
      } else {
        showToast(`Resolved ${f.path}`);
      }
      onRefresh();
    } catch (e) {
      showToast(`Resolve failed: ${String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  // Finish / abort an in-progress merge from the banner.
  const finishMerge = () =>
    act("Completing merge", async () => {
      await git.finishMerge(repo.path);
      onRefresh();
    });
  const abortMerge = () =>
    act("Aborting merge", async () => {
      await git.abortMerge(repo.path);
      onRefresh();
    });

  return (
    <div className="changes">
      {/* Filter bar right under the Changes/History tabs. */}
      <div className="changes-filter-bar">
        <div className="filter-input-row">
          <span className="filter-icon">
            ≡ <span className="filter-caret">▾</span>
          </span>
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter"
            spellCheck={false}
          />
          <span className="filter-count">
            <span className="filter-count-check">✓</span>
            {checkedCount} selected file{checkedCount === 1 ? "" : "s"}
          </span>
        </div>
      </div>
      <div className="changes-list">
        {isSvn && (
          <div className="changes-section-label">
            SVN changes · {shown.length}
          </div>
        )}
        {statusError ? (
          <div className="changes-empty">Could not read status: {statusError}</div>
        ) : files.length === 0 ? (
          <div className="changes-empty">
            You have no changes.
            <br />
            Nice and clean.
          </div>
        ) : shown.length === 0 ? (
          <div className="changes-empty">No files match “{filter.trim()}”.</div>
        ) : (
          shown.map((f) => (
            <FileRow
              key={f.path}
              file={f}
              selected={sel.has(f.path)}
              dirty={dirtyFile === f.path}
              checked={!excluded.has(f.path)}
              onToggleCheck={() => toggleExcluded(f.path)}
              onClick={(e) => onRowClick(e, f)}
              onDoubleClick={() => openFile(f)}
              onContextMenu={(e) => openCtxMenu(e, f, true, isConflict(f))}
            />
          ))
        )}
      </div>

      {merge && !isSvn && merge.conflicts.length > 0 ? (
        <div className="merge-panel">
          <div className="merge-title">
            Merging origin · {merge.conflicts.length} unresolved conflict
            {merge.conflicts.length === 1 ? "" : "s"}
          </div>
          <div className="merge-hint">
            Open a red-marked file (double-click), remove the &lt;&lt;&lt;&lt;&lt; /
            ====== / &gt;&gt;&gt;&gt;&gt; markers, save, then right-click the row →
            “Mark conflict resolved”.
          </div>
          <div className="merge-actions">
            <button className="btn btn-ghost" onClick={abortMerge}>
              Abort merge
            </button>
            <button
              className="btn btn-primary"
              onClick={finishMerge}
              disabled={merge.conflicts.length > 0 || busy !== null}
            >
              Complete merge
            </button>
          </div>
        </div>
      ) : (
        <div className="commit-panel">
          {/* Chip row: RHS types the changelog symbols; Bohemia opens the
              Jira ticket search; unmarked repos get no chips. */}
          {isRhs ? (
            <div className="rhs-kind-row">
              {RHS_KINDS.map((k) => (
                <button
                  key={k.sym}
                  type="button"
                  className="rhs-kind-chip"
                  title={`Type "${k.sym} ${k.label} " into the box — lines with a symbol go to the public changelog`}
                  onClick={() => insertRhsSym(k)}
                >
                  <span className="rhs-kind-sym">{k.sym}</span> {k.label}
                </button>
              ))}
              <button
                type="button"
                className="rhs-kind-chip rhs-fixes-chip"
                title="Search GitHub issues — picks one and types “; fixes #N” at the cursor"
                onClick={() => setGhPickerOpen((o) => !o)}
              >
                <span className="rhs-kind-sym">fixes</span> #
              </button>
            </div>
          ) : isBohemia ? (
            <div className="rhs-kind-row">
              <button
                type="button"
                className="rhs-kind-chip rhs-fixes-chip"
                title="Search Jira tickets — selected tickets are appended to the end of the line at commit"
                onClick={() => setJiraPickerOpen((o) => !o)}
              >
                <span className="rhs-kind-sym">jira</span> tickets
              </button>
            </div>
          ) : null}
          {/* The message box. No keyboard commit shortcuts anywhere —
              Enter/Shift+Enter are just newlines, committing is a button
              click, so a stray keystroke can never commit. RHS: a big
              freeform changelog — chips type the symbol, issue refs typed
              inline at the end (#1113 / fixes #1113). */}
          <textarea
            className={isRhs ? "commit-summary commit-summary-rhs" : "commit-summary"}
            rows={isRhs ? 6 : 3}
            ref={summaryRef}
            value={summary}
            onChange={(e) => {
              setSummary(e.target.value);
              setSummaryTouched(true);
              setTaSel(e.target.selectionEnd ?? 0);
            }}
            onSelect={(e) =>
              setTaSel(e.currentTarget.selectionEnd ?? 0)
            }
            onKeyDown={(e) => {
              // Excel-style: Tab completes the highlighted ticket key.
              if (isBohemia && jiraTaRes !== null && jiraTaRes.length > 0) {
                if (e.key === "Tab") {
                  e.preventDefault();
                  acceptTaKey(jiraTaRes[jiraTaIdx].key);
                } else if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setJiraTaIdx((i) => Math.min(i + 1, jiraTaRes.length - 1));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setJiraTaIdx((i) => Math.max(i - 1, 0));
                } else if (e.key === "Escape") {
                  setJiraTaRes(null);
                  setJiraTaIdx(0);
                }
              }
            }}
            disabled={
              // SVN's single line IS the commit log — always editable;
              // git locks to the auto text until the user touches it.
              autoText !== null && !summaryTouched && !isSvn
            }
            placeholder={
              isRhs
                ? "Changelog — click a symbol, type the asset; end the line with #N or fixes #N"
                : "Summary (required)"
            }
          />
          {/* Bohemia: ticket-key typeahead (Tab to complete). */}
          {isBohemia && jiraTaRes !== null && (
            <div className="linked-box jira-typeahead">
              <div className="linked-list">
                {jiraTaRes.length === 0 ? (
                  <div className="linked-hint">no tickets with this key</div>
                ) : (
                  jiraTaRes.map((r, i) => (
                    <div
                      key={r.key}
                      className={`linked-row${
                        i === jiraTaIdx ? " linked-row-sel" : ""
                      }`}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        acceptTaKey(r.key);
                      }}
                    >
                      <span className="linked-key">{r.key}</span>
                      <span className="linked-sum">{r.summary}</span>
                    </div>
                  ))
                )}
              </div>
              <div className="linked-hint">
                Tab to fill in the Jira link · ↑↓ to choose · Esc to
                dismiss
              </div>
            </div>
          )}
          {/* Tickets found in the message text — click to open in Jira. */}
          {keysInText(summary).length > 0 && (
            <div className="jira-chips">
              {keysInText(summary).map((k) => (
                <button
                  key={k}
                  className="jira-chip"
                  onClick={() =>
                    git
                      .openUrl(ticketUrl(k))
                      .catch(() => showToast(`Could not open ${k}`))
                  }
                >
                  {k} ↗
                </button>
              ))}
            </div>
          )}
          {/* Bohemia: Jira ticket search panel (from the chip). */}
          {isBohemia && jiraPickerOpen && (
            <div className="linked-box">
              <input
                className="commit-ticket picker-input"
                autoFocus
                value={jiraPickerQ}
                onChange={(e) => setJiraPickerQ(e.target.value)}
                onKeyDown={(e) => {
                  const k = ticketKey(jiraPickerQ);
                  if (e.key === "Enter" && k) {
                    addTicket(k);
                    setJiraPickerOpen(false);
                    setJiraPickerQ("");
                  }
                }}
                spellCheck={false}
                placeholder="Search tickets (key or title)…"
              />
              {!jiraCreds ? (
                <div className="linked-hint">
                  Add Jira Cloud creds in Settings → AI to search
                </div>
              ) : (
                <>
                  {jiraPickerQ.trim().length < 2 ? (
                    <div className="linked-hint">
                      type at least 2 characters…
                    </div>
                  ) : (
                  <div className="linked-list">
                    {ticketKey(jiraPickerQ) !== "" && (
                      <div
                        className="linked-row"
                        title="Use this ticket key"
                        onClick={() => {
                          addTicket(ticketKey(jiraPickerQ));
                          setJiraPickerOpen(false);
                          setJiraPickerQ("");
                        }}
                      >
                        <span className="linked-key">{ticketKey(jiraPickerQ)}</span>
                        <span className="linked-sum">use key</span>
                      </div>
                    )}
                    {jiraPickerRes === null ? (
                      <div className="linked-hint">searching…</div>
                    ) : jiraPickerRes.length === 0 ? (
                      <div className="linked-hint">no tickets found</div>
                    ) : (
                      jiraPickerRes.map((r) => (
                        <div
                          key={r.key}
                          className="linked-row"
                          title="Add this ticket to the commit"
                          onClick={() => {
                            addTicket(r.key);
                            setJiraPickerOpen(false);
                            setJiraPickerQ("");
                          }}
                        >
                          <span className="linked-key">{r.key}</span>
                          <span className="linked-sum">{r.summary}</span>
                          <span className="linked-status">{r.status}</span>
                        </div>
                      ))
                    )}
                  </div>
                  )}
                </>
              )}
            </div>
          )}
          {/* RHS: GitHub issue search panel (from the fixes chip). */}
          {isRhs && ghPickerOpen && (
            <div className="linked-box">
              <input
                className="commit-ticket picker-input"
                autoFocus
                value={ghPickerQ}
                onChange={(e) => setGhPickerQ(e.target.value)}
                spellCheck={false}
                placeholder="Search issues (number or title)…"
              />
              {ghIssues === null ? (
                <div className="linked-hint">
                  {ghErr ? ghErr : "loading issues…"}
                </div>
              ) : (
                <div className="linked-list">
                  {(ghPickerHits ?? []).length === 0 ? (
                    <div className="linked-hint">no issues found</div>
                  ) : (
                    (ghPickerHits ?? []).map((i) => (
                      <div
                        key={i.number}
                        className="linked-row"
                        title="Type “; fixes #N” at the cursor"
                        onClick={() => pickGhFromPicker(i.number)}
                      >
                        <span className="linked-key">#{i.number}</span>
                        <span className="linked-sum">{i.title}</span>
                        <span className="linked-status">{i.state}</span>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          )}
          {/* RHS: issue type-ahead — a # (or partial number / title) at
              the cursor lists matching open issues; click fills the
              number in. Hidden while the picker panel is open. */}
          {isRhs && !ghPickerOpen && ghHits !== null && ghHits.length > 0 && (
            <div className="linked-box">
              <div className="linked-hint">
                GitHub issues
                {ghQuery ? ` · “${ghQuery}”` : " · open"} — click to use
              </div>
              <div className="linked-list">
                {ghHits.map((i) => (
                  <div
                    key={i.number}
                    className="linked-row"
                    title="Use this issue number"
                    onClick={() => pickGhIssue(i.number)}
                  >
                    <span className="linked-key">#{i.number}</span>
                    <span className="linked-sum">{i.title}</span>
                    <span className="linked-status">{i.state}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {/* SVN's log message is the single line only — no body. RHS has
              no body either — its one box IS the multi-line changelog. */}
          {!isSvn && !isRhs && (
            <textarea
              className="commit-message"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Description (optional)"
            />
          )}
          {/* RHS: the issue refs typed into the box — chips confirm which
              ones GitHub will see (tooltip: resolved title). */}
          {isRhs && ghInlineRefs.length > 0 && (
            <div className="ticket-chips">
              {ghInlineRefs.map((u) => {
                const hit = ghResolved.find((i) => `#${i.number}` === u);
                // A close keyword (fixes/closes/resolves) before the ref is
                // what makes GitHub close the issue when the commit lands.
                const closes = new RegExp(
                  `(?:fixes?|closes?|resolves?)\\s*#${u.slice(1)}\\b`,
                  "i"
                ).test(summary);
                return (
                  <span
                    key={u}
                    className="ticket-chip"
                    title={
                      hit
                        ? `#${hit.number}: ${hit.title} — ${
                            closes
                              ? "GitHub will close this issue on commit"
                              : "plain ref — type “fixes” before it to auto-close"
                          }`
                        : `https://github.com/RHSMODS/statusquo/issues/${u.slice(1)}`
                    }
                  >
                    {hit ? `#${hit.number} · ${hit.title}` : u}
                  </span>
                );
              })}
            </div>
          )}
          {isRhs && ghErr && (
            <div className="commit-ticket-info err" style={{ margin: "4px 0" }}>
              Couldn't load issues to resolve titles: {ghErr}
            </div>
          )}
          {ticketSearch !== null && ticketSearch.length > 0 && (
            <div className="linked-box">
              <div className="linked-hint">
                Jira search · “{ticket.trim()}” — click to use
              </div>
              <div className="linked-chips">
                <span className="linked-chip-label">status</span>
                <button
                  className={
                    "linked-chip" + (searchStatusEff === "all" ? " active" : "")
                  }
                  onClick={() => setSearchStatus("all")}
                >
                  All
                </button>
                <button
                  className={
                    "linked-chip" +
                    (searchStatusEff === "open" ? " active" : "")
                  }
                  onClick={() => setSearchStatus("open")}
                  title="Hides Closed / Resolved / Done / Passed"
                >
                  Open
                </button>
                {searchStatuses.map((s) => (
                  <button
                    key={s}
                    className={
                      "linked-chip" + (searchStatusEff === s ? " active" : "")
                    }
                    onClick={() => setSearchStatus(s)}
                  >
                    {s}
                  </button>
                ))}
              </div>
              <div className="linked-list">
                {searchVisible.map((r) => (
                  <div
                    key={r.key}
                    className="linked-row"
                    title="Add this ticket to the commit"
                    onClick={() => addTicket(r.key)}
                  >
                    <span className="linked-key">{r.key}</span>
                    <span className="linked-sum">{r.summary}</span>
                    <span className="linked-status">{r.status}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {ticketLinked !== null && ticketLinked.length > 0 && (
            <div className="linked-box">
              <div className="linked-chips">
                <button
                  className={
                    "linked-chip" + (linkedFilter === null ? " active" : "")
                  }
                  onClick={() => setLinkedFilter(null)}
                >
                  All · {ticketLinked.length}
                </button>
                {linkedCategories.map((c) => (
                  <button
                    key={c}
                    className={"linked-chip" + (linkedFilter === c ? " active" : "")}
                    onClick={() => setLinkedFilter(c)}
                  >
                    {c}
                  </button>
                ))}
              </div>
              <div className="linked-chips">
                <span className="linked-chip-label">status</span>
                <button
                  className={"linked-chip" + (linkedStatus === "all" ? " active" : "")}
                  onClick={() => setLinkedStatus("all")}
                >
                  All
                </button>
                <button
                  className={
                    "linked-chip" + (linkedStatus === "open" ? " active" : "")
                  }
                  onClick={() => setLinkedStatus("open")}
                  title="Hides Closed / Resolved / Done / Passed"
                >
                  Open
                </button>
                {linkedStatuses.map((s) => (
                  <button
                    key={s}
                    className={"linked-chip" + (linkedStatus === s ? " active" : "")}
                    onClick={() => setLinkedStatus(s)}
                  >
                    {s}
                  </button>
                ))}
              </div>
              <div className="linked-list">
                {linkedVisible.map((it) => (
                  <div
                    key={it.key}
                    className="linked-row"
                    title="Add this ticket to the commit"
                    onClick={() => addTicket(it.key)}
                  >
                    <span className="linked-rel">{it.relationship}</span>
                    <span className="linked-key">{it.key}</span>
                    <span className="linked-sum">{it.summary}</span>
                    <span className="linked-status">{it.status}</span>
                    <button
                      className="linked-open"
                      title="Open in browser"
                      onClick={(e) => {
                        e.stopPropagation();
                        void git.openUrl(
                          `https://jiracloud-bistudio.atlassian.net/browse/${it.key}`
                        );
                      }}
                    >
                      ↗
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
          {isBohemiaSvn && (
            <div className="commit-force-warn">
              Bohemia content — normal commits go through the Engine. This
              force-commits directly and tags the message <code>[Forced]</code>
              to bypass that requirement.
            </div>
          )}
          <div className="commit-panel-actions">
            <button
              className="btn btn-ghost btn-sm commit-generate"
              onClick={() => void generate()}
              disabled={generating || committing || checkedCount === 0}
              title="Generate a message from the ticked files (ai.bistudio.com)"
            >
              {generating ? "Generating…" : "✧ Generate"}
            </button>
            <button
              className="btn btn-ghost btn-sm commit-generate"
              onClick={() => void copyMessage()}
              disabled={committing || generating || !summary.trim()}
              title="Copy the final message (exactly what the commit will carry)"
            >
              ⧉ Copy
            </button>
            <span
              className={
                "commit-btn-wrap" + (commitTip ? " blocked" : "")
              }
              data-tip={commitTip ?? ""}
            >
              <button
                className={
                  "btn btn-primary" + (isBohemiaSvn ? " commit-force" : "")
                }
                onClick={commitOrConfirm}
                disabled={
                  committing ||
                  generating ||
                  checkedCount === 0 ||
                  // Multi-file: the placeholder is not a message — block
                  // until the user writes a real summary.
                  (autoText === null && summary.trim() === "")
                }
              >
                {committing
                  ? "Committing…"
                  : isBohemiaSvn
                    ? "Force commit"
                    : // SVN's "branch" is a working-copy revision (r210011) —
                      // not a branch, so the button says the repo name.
                      isSvn
                      ? `Commit to ${displayAlias(repo)}`
                      : `Commit to ${status?.branch ?? "…"}`}
              </button>
            </span>
          </div>
        </div>
      )}

      {ctxMenu && (
        <div
          className="ctx-menu"
          style={{ top: ctxMenu.y, left: ctxMenu.x }}
        >
          {onDisk(ctxMenu.file) && (
            <>
              <button
                className="ctx-menu-item"
                onClick={() => {
                  const f = ctxMenu.file;
                  setCtxMenu(null);
                  git
                    .openWithDefault(diskPath(f))
                    .catch((e) => showToast(`Could not open file: ${String(e)}`));
                }}
              >
                Open file
              </button>
              <button
                className="ctx-menu-item"
                onClick={() => {
                  const f = ctxMenu.file;
                  setCtxMenu(null);
                  git
                    .revealInExplorer(diskPath(f))
                    .catch((e) =>
                      showToast(`Could not open folder: ${String(e)}`)
                    );
                }}
              >
                Open in File Explorer
              </button>
              {isSvn &&
                ([
                  ["log", "Show log"],
                  ["diff", "SVN Diff"],
                  ["blame", "Blame"],
                ] as [string, string][]).map(([cmd, label]) => (
                  <button
                    key={cmd}
                    className="ctx-menu-item"
                    onClick={() => {
                      const f = ctxMenu.file;
                      setCtxMenu(null);
                      svn
                        .tortoise(cmd, diskPath(f))
                        .then(() => showToast("Opened in TortoiseSVN"))
                        .catch((e) =>
                          showToast(`${label}: ${String(e)}`)
                        );
                    }}
                  >
                    {label}
                  </button>
                ))}
              <div className="ctx-menu-sep" />
            </>
          )}
          {ctxMenu.conflict ? (
            <button
              className="ctx-menu-item"
              onClick={() => {
                const f = ctxMenu.file;
                setCtxMenu(null);
                resolveConflict(f);
              }}
            >
              Mark conflict resolved
            </button>
          ) : selTargets.length > 1 ? (
            <>
              <button
                className="ctx-menu-item"
                onClick={() => {
                  const t = selTargets;
                  setCtxMenu(null);
                  setExcludedMany(t, true);
                }}
              >
                Include selected files ({selTargets.length})
              </button>
              <button
                className="ctx-menu-item"
                onClick={() => {
                  const t = selTargets;
                  setCtxMenu(null);
                  setExcludedMany(t, false);
                }}
              >
                Exclude selected files ({selTargets.length})
              </button>
              <div className="ctx-menu-sep" />
              <button
                className="ctx-menu-item"
                onClick={() => {
                  const fs = files.filter(
                    (f) => selTargets.includes(f.path) && !isConflict(f)
                  );
                  setCtxMenu(null);
                  discardMany(fs);
                }}
              >
                Discard changes in {selTargets.length} selected
              </button>
            </>
          ) : (
            ctxMenu.hasDiscard && (
              <button
                className="ctx-menu-item"
                onClick={() => {
                  const f = ctxMenu.file;
                  setCtxMenu(null);
                  discard(f);
                }}
              >
                {ctxMenu.file.indexStatus === "?" ||
                (isSvn && ctxMenu.file.worktreeStatus === "?")
                  ? "Discard file"
                  : "Discard changes"}
              </button>
            )
          )}
        </div>
      )}

      {forceConfirm && (
        <Modal
          title="Force commit — Bohemia content"
          onClose={() => setForceConfirm(false)}
        >
          <div className="commit-force-confirm">
            <p>
              This is <b>Bohemia content</b>. Normal commits go through the
              Engine, which keeps content in sync. Force-committing tags the
              message <code>[Forced]</code> and bypasses that requirement.
            </p>
            <p>
              Use this only when you know the Engine must not be involved.
            </p>
          </div>
          <div className="modal-actions">
            <button
              className="btn btn-ghost"
              onClick={() => setForceConfirm(false)}
            >
              Cancel
            </button>
            <button
              className="btn btn-primary commit-force"
              onClick={() => {
                setForceConfirm(false);
                commit();
              }}
            >
              I understand — [Forced] commit
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function FileRow({
  file,
  selected,
  dirty = false,
  checked = null,
  onToggleCheck,
  onClick,
  onDoubleClick,
  onContextMenu,
}: {
  file: ChangedFile;
  selected: boolean;
  dirty?: boolean;
  /** The commit tick state (git and SVN alike — for SVN the ticked
      paths are exactly what `svn commit` receives). */
  checked?: boolean | null;
  onToggleCheck?: () => void;
  onClick: (e: React.MouseEvent) => void;
  onDoubleClick?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}) {
  // Unmerged slots ('U') mean a merge conflict — red C badge.
  const conflict = file.indexStatus === "U" || file.worktreeStatus === "U";
  const badge = conflict
    ? "C"
    : file.indexStatus === "?"
      ? "U"
      : file.indexStatus !== " "
        ? file.indexStatus
        : file.worktreeStatus === "?"
          ? "U"
          : file.worktreeStatus !== " "
            ? file.worktreeStatus
            : "M";

  return (
    <div
      className={`file-row ${selected ? "selected" : ""}${conflict ? " conflict" : ""}`}
      title={
        conflict
          ? "Merge conflict — double-click to open in its default app"
          : "Double-click to open in its default app"
      }
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
    >
      {dirty && (
        <span className="file-dirty-dot" title="Unsaved changes" />
      )}
      {checked !== null && (
        <span
          className={`file-check${checked ? " on" : ""}`}
          title={checked ? "Included in commit" : "Excluded from commit"}
          onClick={(e) => {
            e.stopPropagation();
            onToggleCheck?.();
          }}
        >
          {checked ? "✓" : ""}
        </span>
      )}
      <span className="file-path">{file.path}</span>
      <span className={`file-badge${conflict ? " conflict" : ""}`}>
        {statusIcon(badge)}
      </span>
    </div>
  );
}

/**
 * The status badge for a changed file (git and SVN alike): Modified =
 * yellow square with a dot, Added/new (A, untracked ?) = green +,
 * Deleted = red −, conflict = red C, anything else falls back to the
 * raw letter.
 */
function statusIcon(badge: string) {
  switch (badge) {
    case "M":
      return (
        <svg width="12" height="12" viewBox="0 0 12 12" aria-label="Modified">
          <rect x="1" y="1" width="10" height="10" rx="2" fill="var(--color-warning)" />
          <circle cx="6" cy="6" r="2.3" fill="var(--color-surface)" />
        </svg>
      );
    case "A":
    case "?":
    case "U":
      return (
        <svg width="12" height="12" viewBox="0 0 12 12" aria-label="Added">
          <path
            d="M6 2.5v7M2.5 6h7"
            stroke="var(--color-success)"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      );
    case "D":
      return (
        <svg width="12" height="12" viewBox="0 0 12 12" aria-label="Deleted">
          <path
            d="M2.5 6h7"
            stroke="var(--color-danger)"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      );
    default:
      return badge;
  }
}
