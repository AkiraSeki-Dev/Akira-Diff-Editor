import { useEffect, useState } from "react";
import { useAppStore } from "../store/useAppStore";
import Modal from "./Modal";

/**
 * Edit the display name for a repo. Either a full override (replaces the
 * whole thing) or a prefix/suffix wrapper around the fixed folder name.
 * The full name wins when set.
 */
export default function AliasDialog() {
  const repoId = useAppStore((s) => s.aliasDialogRepoId);
  const repos = useAppStore((s) => s.repos);
  const updateRepo = useAppStore((s) => s.updateRepo);
  const removeRepo = useAppStore((s) => s.removeRepo);
  const close = useAppStore((s) => s.closeAliasDialog);
  const showToast = useAppStore((s) => s.showToast);

  const repo = repos.find((r) => r.id === repoId) ?? null;

  const [fullName, setFullName] = useState("");
  const [prefix, setPrefix] = useState("");
  const [suffix, setSuffix] = useState("");

  useEffect(() => {
    if (repo) {
      setFullName(repo.displayName ?? "");
      setPrefix(repo.aliasPrefix ?? "");
      setSuffix(repo.aliasSuffix ?? "");
    }
  }, [repoId, repos]);

  if (!repo) return null;

  const full = fullName.trim();
  const usingFull = full !== "";
  const preview = usingFull ? full : `${prefix}${repo.name}${suffix}`;

  const save = () => {
    updateRepo(repo.id, {
      displayName: full || undefined,
      aliasPrefix: prefix.trim() || undefined,
      aliasSuffix: suffix.trim() || undefined,
    });
    close();
    showToast(`Display name set to ${preview}`);
  };

  const doRemove = () => {
    removeRepo(repo.id);
    close();
    showToast(`${repo.name} removed from the list (files untouched)`);
  };

  return (
    <Modal title="Display name" onClose={close}>
        <div>
          <label className="field-label">Full display name</label>
          <input
            className="text-input alias-main"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            placeholder={repo.name}
            spellCheck={false}
            onKeyDown={(e) => e.key === "Enter" && save()}
          />
        </div>
        <div className="alias-or">or wrap the folder name</div>
        <div className="theme-row">
          <div>
            <label className="field-label">Prefix</label>
            <input
              className="text-input"
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
              placeholder="AS-"
              spellCheck={false}
              onKeyDown={(e) => e.key === "Enter" && save()}
            />
          </div>
          <div>
            <label className="field-label">Suffix</label>
            <input
              className="text-input"
              value={suffix}
              onChange={(e) => setSuffix(e.target.value)}
              placeholder="-int"
              spellCheck={false}
              onKeyDown={(e) => e.key === "Enter" && save()}
            />
          </div>
        </div>
        <div className="settings-hint">
          {usingFull
            ? "Full name in use — it replaces prefix/suffix."
            : `Result: ${preview}`}
        </div>
        <div className="modal-actions alias-actions">
          <button
            className="btn btn-ghost btn-sm alias-remove"
            onClick={doRemove}
          >
            Remove from list
          </button>
          <button className="btn btn-ghost" onClick={close}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save}>
            Save
          </button>
        </div>
    </Modal>
  );
}
