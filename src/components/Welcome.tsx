import wordmark from "../assets/akira-logo-brand.png";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useAppStore, baseName, type Repo } from "../store/useAppStore";
import { appInfo, git } from "../lib/git";
import { useEffect, useState } from "react";

export default function Welcome() {
  const showToast = useAppStore((s) => s.showToast);
  const addRepo = useAppStore((s) => s.addRepo);
  const selectRepo = useAppStore((s) => s.selectRepo);
  const setCloneDialogOpen = useAppStore((s) => s.setCloneDialogOpen);
  const [info, setInfo] = useState<{ name: string; version: string } | null>(
    null
  );

  useEffect(() => {
    appInfo()
      .then(setInfo)
      .catch(() => setInfo(null));
  }, []);

  const openRepo = async () => {
    try {
      const picked = await openDialog({ directory: true, multiple: false });
      if (typeof picked !== "string") return;
      const top = await git.open(picked);
      const repo: Repo = { id: top, name: baseName(top), path: top };
      addRepo(repo);
      selectRepo(repo.id);
    } catch (e) {
      showToast(`Not a git repository: ${String(e)}`);
    }
  };

  return (
    <div className="welcome">
      <img src={wordmark} alt="AKIRA" className="welcome-wordmark" />
      <div className="welcome-sub">GITHUB DESKTOP</div>

      <div className="welcome-actions">
        <button className="btn btn-primary" onClick={openRepo}>
          Open existing repository
        </button>
        <button
          className="btn btn-ghost"
          onClick={() => setCloneDialogOpen(true)}
        >
          Clone from URL
        </button>
      </div>

      {info && (
        <div className="welcome-meta">
          {info.name} v{info.version} · IPC connected
        </div>
      )}
    </div>
  );
}
