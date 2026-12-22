import { useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  useAppStore,
  baseName,
  repoNameFromUrl,
} from "../store/useAppStore";
import { git } from "../lib/git";

const BASE_DIR_KEY = "akira:lastBaseDir";

export default function CloneDialog() {
  const open = useAppStore((s) => s.cloneDialogOpen);
  const setOpen = useAppStore((s) => s.setCloneDialogOpen);
  const addRepo = useAppStore((s) => s.addRepo);
  const selectRepo = useAppStore((s) => s.selectRepo);
  const showToast = useAppStore((s) => s.showToast);
  const setBusy = useAppStore((s) => s.setBusy);

  const [url, setUrl] = useState("");
  const [baseDir, setBaseDir] = useState("");
  const [repoFolder, setRepoFolder] = useState("");
  const [cloning, setCloning] = useState(false);

  // Pre-fill the repo folder name as the URL changes (only if the user
  // hasn't typed a custom name for this URL).
  useEffect(() => {
    if (open) {
      setUrl("");
      setRepoFolder("");
      setBaseDir(localStorage.getItem(BASE_DIR_KEY) ?? "");
    }
  }, [open]);

  useEffect(() => {
    if (!repoFolder && url.trim()) {
      setRepoFolder(repoNameFromUrl(url.trim()));
    }
  }, [url, repoFolder]);

  if (!open) return null;

  const pickBase = async () => {
    try {
      const dir = await openDialog({ directory: true, multiple: false });
      if (typeof dir === "string") {
        setBaseDir(dir);
        localStorage.setItem(BASE_DIR_KEY, dir);
      }
    } catch (e) {
      showToast(`Could not open folder picker: ${String(e)}`);
    }
  };

  const dest =
    baseDir.replace(/[\\/]+$/, "") +
    (baseDir ? "/" : "") +
    (repoFolder.trim() || repoNameFromUrl(url.trim() || "repo"));

  const doClone = async () => {
    if (!url.trim()) {
      showToast("Enter a repository URL");
      return;
    }
    setCloning(true);
    setBusy(`Cloning ${baseName(dest)}…`);
    try {
      const cloned = await git.clone(url.trim(), dest);
      const top = await git.open(cloned);
      addRepo({ id: top, name: baseName(top), path: top, cloneUrl: url.trim() });
      selectRepo(top);
      setOpen(false);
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
          Base folder{" "}
          <button className="link-btn" onClick={pickBase}>
            Browse…
          </button>
        </label>
        <input
          className="text-input"
          value={baseDir}
          onChange={(e) => {
            setBaseDir(e.target.value);
            if (e.target.value)
              localStorage.setItem(BASE_DIR_KEY, e.target.value);
          }}
          placeholder="Leave empty to clone next to this app"
        />
        <label className="field-label">Repo folder name</label>
        <input
          className="text-input"
          value={repoFolder}
          onChange={(e) => setRepoFolder(e.target.value)}
          placeholder={repoNameFromUrl(url.trim() || "repo")}
        />
        {(baseDir || repoFolder) && (
          <div className="clone-dest">
            Clones to <code>{dest}</code>
          </div>
        )}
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
