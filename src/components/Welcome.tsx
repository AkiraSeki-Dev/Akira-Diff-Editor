import wordmark from "../assets/akira-logo-brand.png";
import { useAppStore } from "../store/useAppStore";
import { appInfo } from "../lib/git";
import { useEffect, useState } from "react";

export default function Welcome() {
  const showToast = useAppStore((s) => s.showToast);
  const [info, setInfo] = useState<{ name: string; version: string } | null>(
    null
  );

  useEffect(() => {
    appInfo()
      .then(setInfo)
      .catch(() => setInfo(null));
  }, []);

  const comingSoon = () => showToast("Git integration lands in Phase 2");

  return (
    <div className="welcome">
      <img src={wordmark} alt="AKIRA" className="welcome-wordmark" />
      <div className="welcome-sub">GITHUB DESKTOP</div>

      <div className="welcome-actions">
        <button className="btn btn-primary" onClick={comingSoon}>
          Open existing repository
        </button>
        <button className="btn btn-ghost" onClick={comingSoon}>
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
