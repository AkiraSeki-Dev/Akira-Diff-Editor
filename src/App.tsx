import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import { useAppStore } from "./store/useAppStore";
import { deriveTheme } from "./lib/color";
import { setHideToTray } from "./lib/app";
import Sidebar from "./components/Sidebar";
import Welcome from "./components/Welcome";
import RepoView from "./components/RepoView";
import CloneDialog from "./components/CloneDialog";
import AliasDialog from "./components/AliasDialog";
import BulkAliasDialog from "./components/BulkAliasDialog";
import SettingsDialog from "./components/SettingsDialog";
import UpdateBanner from "./components/UpdateBanner";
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

  // Self-update: check for a new release on launch, then every 15 minutes.
  useEffect(() => {
    void useAppStore.getState().checkForUpdates();
    const id = setInterval(
      () => void useAppStore.getState().checkForUpdates(),
      15 * 60 * 1000
    );
    return () => clearInterval(id);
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

  // Closing the window hides the app to the tray (drafts stay alive), so
  // a system notification is the only way to tell the user where it went.
  useEffect(() => {
    const unHidden = listen("app://tray-hidden", () => {
      void (async () => {
        const ok = await isPermissionGranted();
        if (ok)
          await sendNotification({
            title: "AKIRA Github Desktop",
            body: "Hidden to the tray — click its tray icon to reopen.",
          });
        else await requestPermission();
      })().catch((e) => console.error("tray notification failed:", e));
    });
    const unShown = listen("app://tray-shown", () => {
      useAppStore
        .getState()
        .showToast("Restored from the tray — unsaved edits were kept.");
    });
    // Tray menu "Account" / "Theme": the window is already surfaced by the
    // backend (payload = the tab), so just open the dialog there. "Theme"
    // maps to the Appearance tab.
    const unSettings = listen<"account" | "theme">("app://tray-settings", (e) => {
      useAppStore
        .getState()
        .openSettings(e.payload === "theme" ? "appearance" : "account");
    });
    // Mirror the persisted close behaviour into the backend, which makes
    // the actual CloseRequested decision (hide-to-tray vs. exit).
    void setHideToTray(useAppStore.getState().hideToTray).catch((e) =>
      console.warn("set_hide_to_tray sync failed", e)
    );
    return () => {
      void unHidden.then((f) => f());
      void unShown.then((f) => f());
      void unSettings.then((f) => f());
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
      for (const [k, v] of Object.entries(
        deriveTheme(theme.base, theme.accent, theme.markBohemia, theme.markRhs)
      ))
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
      <UpdateBanner />
      <div className="app-body">
        <Sidebar />
        <div className="app-main">
          {activeRepo ? <RepoView repo={activeRepo} /> : <Welcome />}
        </div>
      </div>
      <CloneDialog />
      <AliasDialog />
      <BulkAliasDialog />
      <SettingsDialog />
      <Toast />
    </div>
  );
}
