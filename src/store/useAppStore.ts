import { create } from "zustand";
import type {
  RepoStatus,
  Commit,
  CommitFile,
  MergeStatus,
} from "../lib/git";
import { git } from "../lib/git";
import {
  loadFolderMarks,
  setFolderMark,
  type FolderMark,
  type FolderMarkMap,
} from "../lib/folderMarks";
import { setHideToTray } from "../lib/app";
import { checkForUpdate, installPending, type UpdateInfo } from "../lib/updater";
import {
  DEFAULT_FORMATTING,
  type FormattingPrefs,
} from "../lib/format";

/**
 * A repository entry in the sidebar.
 * The display name is derived from `name` plus optional alias prefix/suffix.
 */
export interface Repo {
  id: string;
  /** Folder name of the repo (base of the display name) */
  name: string;
  path: string;
  /** Version control system; defaults to git for older saved lists. */
  kind?: "git" | "svn";
  /** True once privacy is known (GitHub API check / clone list). */
  isPrivate?: boolean;
  cloneUrl?: string;
  aliasPrefix?: string;
  aliasSuffix?: string;
  /** Full display-name override — wins over prefix/suffix when set. */
  displayName?: string;
  /** Sidebar group ("folder") the repo is filed under, if any. */
  category?: string;
}

/** One entry of the mass-pull queue shown on the home view. */
export interface PullQueueItem {
  id: string;
  name: string;
  status: "queued" | "pulling" | "done" | "conflicts" | "failed";
}

/**
 * Display name. A full `displayName` override wins when set; otherwise
 * prefix/suffix are applied around the folder name
 * (e.g. "AS-" + "siki" + "-int").
 */
export function displayAlias(
  repo: Pick<Repo, "name" | "aliasPrefix" | "aliasSuffix" | "displayName">
): string {
  const full = repo.displayName?.trim();
  if (full) return full;
  return `${repo.aliasPrefix ?? ""}${repo.name}${repo.aliasSuffix ?? ""}`;
}

/** Last folder name of a path (handles / and \). */
export function baseName(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

/** Folder name implied by a clone URL (strips trailing .git). */
export function repoNameFromUrl(url: string): string {
  const clean = url.replace(/\.git$/, "").replace(/[/\\]+$/, "");
  const parts = clean.split(/[/:]/).filter(Boolean);
  return parts[parts.length - 1] ?? "repo";
}

type Tab = "changes" | "history";

export interface Account {
  id: string;
  login: string;
  name: string;
  avatarUrl: string;
  token: string;
}

export interface Theme {
  base: string;
  accent: string;
  /** Optional override for the Bohemia folder-mark colour. */
  markBohemia?: string;
  /** Optional override for the RHS folder-mark colour. */
  markRhs?: string;
}

const LS_ACCOUNTS = "akira:accounts";
const LS_ACTIVE_ACCOUNT = "akira:activeAccount";
const LS_THEME = "akira:theme";
const LS_HIDE_TO_TRAY = "akira:hideToTray";
const LS_AI_BASE_URL = "akira:aiBaseUrl";
const LS_EXT_AI_PROVIDER = "akira:extAiProvider";
const LS_EXT_AI_BASE_URL = "akira:extAiBaseUrl";
const LS_EXT_AI_MODEL = "akira:extAiModel";
const LS_UPDATE_SNOOZED = "akira:updateSnoozed";
const LS_FORMATTING = "akira:formatting";

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

interface AppState {
  repos: Repo[];
  activeRepoId: string | null;
  activeTab: Tab;
  /** Sidebar width in px (drag the right edge to resize). */
  sidebarWidth: number;
  /** Left pane width in px (Changes list / History columns). */
  leftWidth: number;
  /** History tab: commit-list column width in px. */
  histListWidth: number;
  status: RepoStatus | null;
  statusError: string | null;
  /**
   * Repo id → has pending changes (sidebar dot). Kept fresh by the
   * active repo's refreshes plus a background poll of the others.
   */
  dirtyRepos: Record<string, boolean>;
  /** In-progress git merge (conflicts to resolve), git repos only. */
  merge: MergeStatus | null;
  /** Bumped on every repo selection so the view re-fetches status. */
  refreshNonce: number;
  /** Mass-pull queue, rendered on the home view while pulls run. */
  pullQueue: PullQueueItem[];
  selectedFile: string | null;
  /** File with unsaved editor changes (null when everything is saved). */
  dirtyFile: string | null;
  /**
   * Unsaved editor drafts, keyed by `${repoPath}::${filePath}`. In-memory
   * only: they survive file/repo switches within the session so an edit
   * can be parked anywhere and finished later; cleared when the text is
   * saved (or reverted).
   */
  drafts: Record<string, string>;
  setDraft: (key: string, text: string) => void;
  /**
   * New-file line numbers edited in-app, keyed by the same
   * `${repoPath}::${filePath}` as `drafts` — the gutter's yellow dots.
   * Cleared with the draft.
   */
  draftEdits: Record<string, number[]>;
  setDraftEdits: (key: string, lines: number[]) => void;
  /**
   * Pre-edit text of app-edited lines, same `${repoPath}::${filePath}`
   * key — the target of "Revert edited line" in the right-click menu.
   * Cleared with the draft.
   */
  draftLineOrig: Record<string, Record<number, string>>;
  setDraftLineOrig: (key: string, orig: Record<number, string>) => void;
  clearDraft: (key: string) => void;
  /**
   * Line-level commit selection for the open working-changes diff. The
   * gutter checkboxes decide what goes into the commit: `content` is the
   * exact file content to stage (null = every line checked, stage the
   * whole file). Absent = user never touched the checkboxes.
   */
  lineSel: { file: string; content: string | null } | null;
  /** Bumped after a partial line-level commit — the open diff reloads. */
  diffReloadNonce: number;
  /** History tab: selected commit and the file shown in the diff. */
  historyCommit: Commit | null;
  historyFiles: CommitFile[] | null;
  historyFile: string | null;
  busy: string | null;
  /** Live git progress from the `git-progress` event (clone/pull). */
  gitProgress: { phase: "clone" | "pull"; line: string } | null;
  /** Name of the repo currently cloning — shown in the sidebar. */
  cloningName: string | null;
  cloneDialogOpen: boolean;
  aliasDialogRepoId: string | null;
  /** Repo ids targeted by the bulk prefix/suffix dialog (multi-select). */
  aliasBulkIds: string[] | null;
  toast: string | null;
  /** An available app update (version + notes), or null when up to date. */
  updateInfo: UpdateInfo | null;
  /** True while an update download/install is in progress. */
  updateInstalling: boolean;

  accounts: Account[];
  activeAccountId: string | null;
  theme: Theme | null;
  /** Date / time / number display formats (Settings → Appearance). */
  formatting: FormattingPrefs;
  setFormatting: (p: FormattingPrefs) => void;
  /** Closing the window (X / Alt-F4) hides to the tray instead of exiting. */
  hideToTray: boolean;
  /** ai.bistudio.com OpenAI-compatible base URL for message generation. */
  aiBaseUrl: string;
  /** External (non-Bohemia) AI provider preset id (openai/anthropic/…). */
  extAiProvider: string;
  /** External (non-Bohemia) AI base URL — any OpenAI-compatible endpoint. */
  extAiBaseUrl: string;
  /** External AI model name (e.g. gpt-4o-mini, gpt-4o, llama3.1). */
  extAiModel: string;
  /**
   * Bohemia / RHS marks on sidebar folders (path → mark). Owns the marks
   * so the commit panel re-renders when a mark changes on the open repo.
   */
  folderMarks: FolderMarkMap;
  setMark: (folder: string, mark: FolderMark | null) => void;
  settingsOpen: boolean;
  /** Which settings tab to show ("theme" is the legacy target → Appearance). */
  settingsTab:
    | "account"
    | "appearance"
    | "integrations"
    | "updates"
    | "advanced";

  signIn: (account: Account) => void;
  switchAccount: (id: string) => void;
  removeAccount: (id: string) => void;
  setTheme: (t: Theme | null) => void;
  setHideToTrayPref: (hide: boolean) => void;
  setAiBaseUrl: (url: string) => void;
  setExtAiProvider: (id: string) => void;
  setExtAiBaseUrl: (url: string) => void;
  setExtAiModel: (model: string) => void;
  openSettings: (
    tab: "account" | "appearance" | "integrations" | "advanced"
  ) => void;
  closeSettings: () => void;

  initRepos: () => Promise<void>;
  selectRepo: (id: string | null) => void;
  /** Re-fetch the open repo's status without switching repos (mass pull). */
  bumpRefresh: () => void;
  setPullQueue: (q: PullQueueItem[]) => void;
  addRepo: (repo: Repo) => void;
  removeRepo: (id: string) => void;
  updateRepo: (
    id: string,
    patch: Partial<
      Pick<
        Repo,
        | "name"
        | "kind"
        | "isPrivate"
        | "aliasPrefix"
        | "aliasSuffix"
        | "displayName"
        | "category"
      >
    >
  ) => void;
  openAliasDialog: (id: string) => void;
  closeAliasDialog: () => void;
  openBulkAliasDialog: (ids: string[]) => void;
  closeBulkAliasDialog: () => void;
  setTab: (tab: Tab) => void;
  setSidebarWidth: (w: number) => void;
  setLeftWidth: (w: number) => void;
  setHistListWidth: (w: number) => void;
  setStatus: (s: RepoStatus | null) => void;
  setStatusError: (e: string | null) => void;
  setRepoDirty: (id: string, dirty: boolean) => void;
  setMerge: (m: MergeStatus | null) => void;
  setSelectedFile: (p: string | null) => void;
  setDirtyFile: (p: string | null) => void;
  setHistoryCommit: (c: Commit | null) => void;
  setHistoryFiles: (f: CommitFile[] | null) => void;
  setHistoryFile: (p: string | null) => void;
  setLineSel: (l: AppState["lineSel"]) => void;
  bumpDiffReload: () => void;
  setBusy: (label: string | null) => void;
  setGitProgress: (
    p: { phase: "clone" | "pull"; line: string } | null
  ) => void;
  setCloningName: (n: string | null) => void;
  setCloneDialogOpen: (b: boolean) => void;
  showToast: (message: string) => void;
  /** Query the update endpoint; sets `updateInfo` when something is newer. */
  checkForUpdates: () => Promise<void>;
  /** Download + install the found update (restarts the app on Windows). */
  installUpdate: () => Promise<void>;
  /** Hide the banner and stop re-nagging about this version. */
  dismissUpdate: () => void;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;

/** Fire-and-forget write of the repo list to the backend JSON file. */
function persistRepos(repos: Repo[]): void {
  git.reposSave(repos).catch((e) => console.warn("reposSave failed", e));
}

export const useAppStore = create<AppState>((set, get) => ({
  repos: [],
  activeRepoId: null,
  activeTab: "changes",
  sidebarWidth: 260,
  leftWidth: 420,
  histListWidth: 200,
  status: null,
  statusError: null,
  dirtyRepos: {},
  merge: null,
  refreshNonce: 0,
  pullQueue: [],
  selectedFile: null,
  dirtyFile: null,
  drafts: {},
  draftEdits: {},
  draftLineOrig: {},
  lineSel: null,
  diffReloadNonce: 0,
  historyCommit: null,
  historyFiles: null,
  historyFile: null,
  busy: null,
  gitProgress: null,
  cloningName: null,
  cloneDialogOpen: false,
  aliasDialogRepoId: null,
  aliasBulkIds: null,
  toast: null,
  updateInfo: null,
  updateInstalling: false,

  accounts: loadJson<Account[]>(LS_ACCOUNTS, []),
  activeAccountId: loadJson<string | null>(LS_ACTIVE_ACCOUNT, null),
  theme: loadJson<Theme | null>(LS_THEME, null),
  formatting: {
    ...DEFAULT_FORMATTING,
    ...loadJson<Partial<FormattingPrefs>>(LS_FORMATTING, {}),
  },
  setFormatting: (p) => {
    localStorage.setItem(LS_FORMATTING, JSON.stringify(p));
    set({ formatting: p });
  },
  hideToTray: loadJson<boolean>(LS_HIDE_TO_TRAY, true),
  aiBaseUrl: loadJson<string>(LS_AI_BASE_URL, "https://ai.bistudio.com/api/v1"),
  extAiProvider: loadJson<string>(LS_EXT_AI_PROVIDER, "openai"),
  extAiBaseUrl: loadJson<string>(
    LS_EXT_AI_BASE_URL,
    "https://api.openai.com/v1"
  ),
  extAiModel: loadJson<string>(LS_EXT_AI_MODEL, "gpt-4o-mini"),
  folderMarks: loadFolderMarks(),
  setMark: (folder, mark) =>
    set(() => ({ folderMarks: setFolderMark(folder, mark) })),
  settingsOpen: false,
  settingsTab: "account",

  signIn: (account) =>
    set((s) => {
      const accounts = [...s.accounts.filter((a) => a.id !== account.id), account];
      localStorage.setItem(LS_ACCOUNTS, JSON.stringify(accounts));
      localStorage.setItem(LS_ACTIVE_ACCOUNT, JSON.stringify(account.id));
      return { accounts, activeAccountId: account.id };
    }),
  switchAccount: (id) =>
    set(() => {
      localStorage.setItem(LS_ACTIVE_ACCOUNT, JSON.stringify(id));
      return { activeAccountId: id, settingsOpen: false };
    }),
  removeAccount: (id) =>
    set((s) => {
      const accounts = s.accounts.filter((a) => a.id !== id);
      localStorage.setItem(LS_ACCOUNTS, JSON.stringify(accounts));
      localStorage.setItem(
        LS_ACTIVE_ACCOUNT,
        JSON.stringify(s.activeAccountId === id ? null : s.activeAccountId)
      );
      return {
        accounts,
        activeAccountId: s.activeAccountId === id ? null : s.activeAccountId,
      };
    }),
  setTheme: (t) =>
    set(() => {
      localStorage.setItem(LS_THEME, JSON.stringify(t));
      return { theme: t };
    }),
  setHideToTrayPref: (hide) => {
    localStorage.setItem(LS_HIDE_TO_TRAY, JSON.stringify(hide));
    set({ hideToTray: hide });
    // Mirror into the backend, which makes the close decision.
    void setHideToTray(hide).catch((e) => console.warn("set_hide_to_tray failed", e));
  },
  setAiBaseUrl: (url) => {
    localStorage.setItem(LS_AI_BASE_URL, JSON.stringify(url));
    set({ aiBaseUrl: url });
  },
  setExtAiProvider: (id) => {
    localStorage.setItem(LS_EXT_AI_PROVIDER, JSON.stringify(id));
    set({ extAiProvider: id });
  },
  setExtAiBaseUrl: (url) => {
    localStorage.setItem(LS_EXT_AI_BASE_URL, JSON.stringify(url));
    set({ extAiBaseUrl: url });
  },
  setExtAiModel: (model) => {
    localStorage.setItem(LS_EXT_AI_MODEL, JSON.stringify(model));
    set({ extAiModel: model });
  },
  openSettings: (tab) => set({ settingsOpen: true, settingsTab: tab }),
  closeSettings: () => set({ settingsOpen: false }),

  initRepos: async () => {
    try {
      const repos = await git.reposLoad();
      set({ repos });
    } catch (e) {
      console.warn("reposLoad failed", e);
    }
  },
  selectRepo: (id) =>
    set((s) => ({
      activeRepoId: id,
      activeTab: "changes",
      status: null,
      statusError: null,
      merge: null,
      refreshNonce: s.refreshNonce + 1,
      selectedFile: null,
      dirtyFile: null,
      lineSel: null,
      historyCommit: null,
      historyFiles: null,
      historyFile: null,
    })),
  bumpRefresh: () => set((s) => ({ refreshNonce: s.refreshNonce + 1 })),
  setPullQueue: (q) => set({ pullQueue: q }),
  addRepo: (repo) =>
    set((s) => {
      if (s.repos.some((r) => r.id === repo.id)) return {};
      const repos = [...s.repos, repo];
      persistRepos(repos);
      return { repos };
    }),
  removeRepo: (id) =>
    set((s) => {
      const repos = s.repos.filter((r) => r.id !== id);
      persistRepos(repos);
      return {
        repos,
        activeRepoId: s.activeRepoId === id ? null : s.activeRepoId,
        status: s.activeRepoId === id ? null : s.status,
      };
    }),
  updateRepo: (id, patch) =>
    set((s) => {
      const repos = s.repos.map((r) => (r.id === id ? { ...r, ...patch } : r));
      persistRepos(repos);
      return { repos };
    }),
  openAliasDialog: (id) => set({ aliasDialogRepoId: id }),
  closeAliasDialog: () => set({ aliasDialogRepoId: null }),
  openBulkAliasDialog: (ids) => set({ aliasBulkIds: ids }),
  closeBulkAliasDialog: () => set({ aliasBulkIds: null }),
  setTab: (tab) => set({ activeTab: tab }),
  setSidebarWidth: (w) => set({ sidebarWidth: w }),
  setLeftWidth: (w) => set({ leftWidth: w }),
  setHistListWidth: (w) => set({ histListWidth: w }),
  setStatus: (s) => set({ status: s }),
  setStatusError: (e) => set({ statusError: e }),
  setRepoDirty: (id, dirty) =>
    set((s) =>
      s.dirtyRepos[id] === dirty ? {} : { dirtyRepos: { ...s.dirtyRepos, [id]: dirty } }
    ),
  setMerge: (m) => set({ merge: m }),
  setSelectedFile: (p) => set({ selectedFile: p, dirtyFile: null }),
  setDirtyFile: (p) => set({ dirtyFile: p }),
  setDraft: (key, text) =>
    set((s) => (s.drafts[key] === text ? {} : { drafts: { ...s.drafts, [key]: text } })),
  setDraftEdits: (key, lines) =>
    set((s) => ({ draftEdits: { ...s.draftEdits, [key]: lines } })),
  setDraftLineOrig: (key, orig) =>
    set((s) => ({ draftLineOrig: { ...s.draftLineOrig, [key]: orig } })),
  clearDraft: (key) =>
    set((s) => {
      if (
        !(key in s.drafts) &&
        !(key in s.draftEdits) &&
        !(key in s.draftLineOrig)
      )
        return {};
      const drafts = { ...s.drafts };
      delete drafts[key];
      const draftEdits = { ...s.draftEdits };
      delete draftEdits[key];
      const draftLineOrig = { ...s.draftLineOrig };
      delete draftLineOrig[key];
      return { drafts, draftEdits, draftLineOrig };
    }),
  setLineSel: (l) => set({ lineSel: l }),
  bumpDiffReload: () =>
    set((s) => ({ diffReloadNonce: s.diffReloadNonce + 1 })),
  setHistoryCommit: (c) =>
    set({ historyCommit: c, historyFiles: null, historyFile: null }),
  setHistoryFiles: (f) => set({ historyFiles: f }),
  setHistoryFile: (p) => set({ historyFile: p }),
  setBusy: (label) => set({ busy: label }),
  setGitProgress: (p) => set({ gitProgress: p }),
  setCloningName: (n) => set({ cloningName: n }),
  setCloneDialogOpen: (b) => set({ cloneDialogOpen: b }),

  showToast: (message) => {
    if (toastTimer) clearTimeout(toastTimer);
    set({ toast: message });
    toastTimer = setTimeout(() => set({ toast: null }), 4000);
  },

  checkForUpdates: async () => {
    // Snooze: don't re-nag for a version the user already deferred.
    const snoozed = loadJson<string | null>(LS_UPDATE_SNOOZED, null);
    const info = await checkForUpdate();
    set({ updateInfo: info && info.version !== snoozed ? info : null });
  },
  installUpdate: async () => {
    set({ updateInstalling: true });
    try {
      await installPending();
      // On Windows the app exits and the installer restarts it; the new
      // version reports itself on its next launch.
    } catch (e) {
      console.warn("update install failed", e);
      set({ updateInstalling: false, updateInfo: null });
      get().showToast("Update install failed — please try again later.");
    }
  },
  dismissUpdate: () => {
    const info = get().updateInfo;
    if (info) localStorage.setItem(LS_UPDATE_SNOOZED, JSON.stringify(info.version));
    set({ updateInfo: null });
  },
}));
