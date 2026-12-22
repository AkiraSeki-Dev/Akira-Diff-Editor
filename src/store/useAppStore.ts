import { create } from "zustand";
import type { RepoStatus, DiffLine } from "../lib/git";

/**
 * A repository entry in the sidebar.
 * The display name is derived from `name` plus optional alias prefix/suffix.
 */
export interface Repo {
  id: string;
  /** Folder name of the repo (base of the display name) */
  name: string;
  path: string;
  cloneUrl?: string;
  aliasPrefix?: string;
  aliasSuffix?: string;
}

/** Display name with alias prefix/suffix applied, e.g. "AS-" + "siki" + "-int". */
export function displayAlias(
  repo: Pick<Repo, "name" | "aliasPrefix" | "aliasSuffix">
): string {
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

interface AppState {
  repos: Repo[];
  activeRepoId: string | null;
  activeTab: Tab;
  status: RepoStatus | null;
  selectedFile: string | null;
  diff: DiffLine[];
  loading: boolean;
  busy: string | null;
  cloneDialogOpen: boolean;
  toast: string | null;

  selectRepo: (id: string | null) => void;
  addRepo: (repo: Repo) => void;
  removeRepo: (id: string) => void;
  setTab: (tab: Tab) => void;
  setStatus: (s: RepoStatus | null) => void;
  setSelectedFile: (p: string | null) => void;
  setDiff: (d: DiffLine[]) => void;
  setLoading: (b: boolean) => void;
  setBusy: (label: string | null) => void;
  setCloneDialogOpen: (b: boolean) => void;
  showToast: (message: string) => void;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;

export const useAppStore = create<AppState>((set) => ({
  repos: [],
  activeRepoId: null,
  activeTab: "changes",
  status: null,
  selectedFile: null,
  diff: [],
  loading: false,
  busy: null,
  cloneDialogOpen: false,
  toast: null,

  selectRepo: (id) =>
    set({
      activeRepoId: id,
      activeTab: "changes",
      status: null,
      selectedFile: null,
      diff: [],
    }),
  addRepo: (repo) =>
    set((s) => ({
      repos: s.repos.some((r) => r.id === repo.id)
        ? s.repos
        : [...s.repos, repo],
    })),
  removeRepo: (id) =>
    set((s) => ({
      repos: s.repos.filter((r) => r.id !== id),
      activeRepoId: s.activeRepoId === id ? null : s.activeRepoId,
      status: s.activeRepoId === id ? null : s.status,
    })),
  setTab: (tab) => set({ activeTab: tab }),
  setStatus: (s) => set({ status: s }),
  setSelectedFile: (p) => set({ selectedFile: p, diff: [] }),
  setDiff: (d) => set({ diff: d }),
  setLoading: (b) => set({ loading: b }),
  setBusy: (label) => set({ busy: label }),
  setCloneDialogOpen: (b) => set({ cloneDialogOpen: b }),

  showToast: (message) => {
    if (toastTimer) clearTimeout(toastTimer);
    set({ toast: message });
    toastTimer = setTimeout(() => set({ toast: null }), 4000);
  },
}));
