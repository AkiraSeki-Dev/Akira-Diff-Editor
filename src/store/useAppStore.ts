import { create } from "zustand";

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
export function displayAlias(repo: Pick<Repo, "name" | "aliasPrefix" | "aliasSuffix">): string {
  return `${repo.aliasPrefix ?? ""}${repo.name}${repo.aliasSuffix ?? ""}`;
}

type Tab = "changes" | "history";

interface AppState {
  repos: Repo[];
  activeRepoId: string | null;
  activeTab: Tab;
  toast: string | null;

  selectRepo: (id: string | null) => void;
  setTab: (tab: Tab) => void;
  showToast: (message: string) => void;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;

export const useAppStore = create<AppState>((set) => ({
  repos: [],
  activeRepoId: null,
  activeTab: "changes",
  toast: null,

  selectRepo: (id) => set({ activeRepoId: id, activeTab: "changes" }),
  setTab: (tab) => set({ activeTab: tab }),

  showToast: (message) => {
    if (toastTimer) clearTimeout(toastTimer);
    set({ toast: message });
    toastTimer = setTimeout(() => set({ toast: null }), 4000);
  },
}));
