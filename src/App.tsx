import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { useAppStore } from "./store/useAppStore";
import { deriveTheme } from "./lib/color";
import Sidebar from "./components/Sidebar";
import Welcome from "./components/Welcome";
import RepoView from "./components/RepoView";
import CloneDialog from "./components/CloneDialog";
import AliasDialog from "./components/AliasDialog";
import SettingsDialog from "./components/SettingsDialog";
import GitProgressOverlay from "./components/GitProgressOverlay";
import Toast from "./components/Toast";

export default function App() {
  const repos = useAppStore((s) => s.repos);
  const activeRepoId = useAppStore((s) => s.activeRepoId);
  const theme = useAppStore((s) => s.theme);
  const activeRepo = repos.find((r) => r.id === activeRepoId);

  // Restore the persisted repo list once on startup.
  useEffect(() => {
    useAppStore.getState().initRepos();
  }, []);

  // Live git progress (clone/pull) streamed from the backend.
  useEffect(() => {
    const un = listen<{ phase: "clone" | "pull"; line: string }>(
      "git-progress",
      (e) => useAppStore.getState().setGitProgress(e.payload)
    );
    return () => {
      void un.then((f) => f());
    };
  }, []);

  // Suppress the webview's native right-click menu (Refresh / Inspect /
  // More tools) everywhere — our own context menus preventDefault first.
  useEffect(() => {
    const block = (e: MouseEvent) => e.preventDefault();
    window.addEventListener("contextmenu", block);
    return () => window.removeEventListener("contextmenu", block);
  }, []);

  // Apply the persisted theme (or clear overrides) on startup and change.
  useEffect(() => {
    const root = document.documentElement;
    if (theme) {
      for (const [k, v] of Object.entries(deriveTheme(theme.base, theme.accent)))
        root.style.setProperty(k, v);
    } else {
      const vars = Object.keys(
        deriveTheme("#101010", "#ff2200")
      );
      for (const k of vars) root.style.removeProperty(k);
    }
  }, [theme]);

  return (
    <div className="app">
      <Sidebar />
      <div className="app-main">
        {activeRepo ? <RepoView repo={activeRepo} /> : <Welcome />}
      </div>
      <CloneDialog />
      <AliasDialog />
      <SettingsDialog />
      <GitProgressOverlay />
      <Toast />
    </div>
  );
}
