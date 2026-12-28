import { useAppStore } from "../store/useAppStore";

/**
 * Top-of-app notice shown when an update is available. "Install now"
 * downloads + installs (the app restarts on Windows); "Later" snoozes that
 * version so the 15-minute re-checks stay quiet until a newer one appears.
 */
export default function UpdateBanner() {
  const updateInfo = useAppStore((s) => s.updateInfo);
  const installing = useAppStore((s) => s.updateInstalling);
  const installUpdate = useAppStore((s) => s.installUpdate);
  const dismissUpdate = useAppStore((s) => s.dismissUpdate);

  if (!updateInfo) return null;

  return (
    <div className="update-banner">
      <div className="update-banner-text">
        <span className="update-banner-title">Update available</span>
        <span className="update-banner-ver">Version {updateInfo.version}</span>
      </div>
      <div className="update-banner-actions">
        <button
          className="btn btn-primary btn-sm"
          onClick={() => void installUpdate()}
          disabled={installing}
        >
          {installing ? "Installing…" : "Install now"}
        </button>
        <button
          className="btn btn-ghost btn-sm"
          onClick={dismissUpdate}
          disabled={installing}
        >
          Later
        </button>
      </div>
    </div>
  );
}
