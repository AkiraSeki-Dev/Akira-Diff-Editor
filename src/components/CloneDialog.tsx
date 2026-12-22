import { useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  useAppStore,
  baseName,
  repoNameFromUrl,
} from "../store/useAppStore";
import { git } from "../lib/git";

export default function CloneDialog() {
  const open = useAppStore((s) => s.cloneDialogOpen);
  const setOpen = useAppStore((s) => s.setCloneDialogOpen);
  const addRepo = useAppStore((s) => s.addRepo);
  const selectRepo = useAppStore((s) => s.selectRepo);
  const showToast = useAppStore((s) => s.showToast);
  const setBusy = useAppStore((s) => s.setBusy);

  const [url, setUrl] = useState("");
  const [baseDir, setBaseDir] = useState("");
  const [cloning, setCloning] = useState(false);

  if (!open) return null;

  const pickBase = async () => {
    const dir = await openDialog({ directory: true, multiple: false });
    if (typeof dir === "string") setBaseDir(dir);
  };

  const doClone = async () => {
    if (!url.trim()) {
      showToast("Enter a repository URL");
      return;
    }
    const dest = baseDir
      ? `${baseDir.replace(/[\\/]+$/, "")}/${repoNameFromUrl(url.trim())}`
      : repoNameFromUrl(url.trim());
    setCloning(true);
    setBusy(`Cloning ${repoNameFromUrl(url.trim())}…`);
    try {
      const cloned = await git.clone(url.trim(), dest);
      const top = await git.open(cloned);
      addRepo({ id: top, name: baseName(top), path: top, cloneUrl: url.trim() });
      selectRepo(top);
      setOpen(false);
      setUrl("");
      setBaseDir("");
      showToast(`Cloned ${baseName(top)}`);
    } catch (e) {
      showToast(`Clone failed: ${String(e)}`);
    } finally {
      setCloning(false);
      setBusy(null);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !cloning && setOpen(false)}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">Clone repository</div>
        <label className="field-label">URL</label>
        <input
          className="text-input"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://github.com/user/repo.git"
          autoFocus
          onKeyDown={(e) => e.key === "Enter" && doClone()}
        />
        <label className="field-label">
          Destination folder{" "}
          <button className="link-btn" onClick={pickBase}>
            Browse…
          </button>
        </label>
        <input
          className="text-input"
          value={baseDir}
          onChange={(e) => setBaseDir(e.target.value)}
          placeholder="Leave empty to clone next to this app"
        />
        <div className="modal-actions">
          <button
            className="btn btn-ghost"
            onClick={() => setOpen(false)}
            disabled={cloning}
          >
            Cancel
          </button>
          <button className="btn btn-primary" onClick={doClone} disabled={cloning}>
            {cloning ? "Cloning…" : "Clone"}
          </button>
        </div>
      </div>
    </div>
  );
}
