import { useEffect, useState } from "react";
import { useAppStore } from "../store/useAppStore";

/**
 * Edit the display-name alias (prefix / suffix) for a repo.
 * The middle part — the folder name — is fixed; only the wrapper is editable.
 */
export default function AliasDialog() {
  const repoId = useAppStore((s) => s.aliasDialogRepoId);
  const repos = useAppStore((s) => s.repos);
  const updateRepo = useAppStore((s) => s.updateRepo);
  const removeRepo = useAppStore((s) => s.removeRepo);
  const close = useAppStore((s) => s.closeAliasDialog);
  const showToast = useAppStore((s) => s.showToast);

  const repo = repos.find((r) => r.id === repoId) ?? null;

  const [prefix, setPrefix] = useState("");
  const [suffix, setSuffix] = useState("");

  useEffect(() => {
    if (repo) {
      setPrefix(repo.aliasPrefix ?? "");
      setSuffix(repo.aliasSuffix ?? "");
    }
  }, [repoId, repos]);

  if (!repo) return null;

  const preview = `${prefix}${repo.name}${suffix}`;

  const save = () => {
    updateRepo(repo.id, {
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
    <div className="modal-backdrop" onClick={close}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">Display name</div>
        <div className="alias-preview-row">
          <span className="alias-part alias-prefix">{prefix}</span>
          <span className="alias-part alias-name">{repo.name}</span>
          <span className="alias-part alias-suffix">{suffix}</span>
          {preview === repo.name && (
            <span className="alias-hint">No alias — folder name shown</span>
          )}
        </div>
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
          The folder name <code>{repo.name}</code> is fixed; prefix and suffix
          are optional (e.g. <code>AS-</code> + <code>siki</code> +{" "}
          <code>-int</code>).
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
      </div>
    </div>
  );
}
