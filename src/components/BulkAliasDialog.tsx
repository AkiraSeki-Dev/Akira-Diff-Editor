import { useEffect, useState } from "react";
import { useAppStore } from "../store/useAppStore";
import Modal from "./Modal";

/**
 * Bulk display-name editing: sets the same prefix/suffix on every
 * repo in a shift-click multi-selection.
 */
export default function BulkAliasDialog() {
  const ids = useAppStore((s) => s.aliasBulkIds);
  const repos = useAppStore((s) => s.repos);
  const updateRepo = useAppStore((s) => s.updateRepo);
  const close = useAppStore((s) => s.closeBulkAliasDialog);
  const showToast = useAppStore((s) => s.showToast);

  const [prefix, setPrefix] = useState("");
  const [suffix, setSuffix] = useState("");

  useEffect(() => {
    if (ids) {
      setPrefix("");
      setSuffix("");
    }
  }, [ids]);

  if (!ids || ids.length === 0) return null;
  const targets = repos.filter((r) => ids.includes(r.id));
  if (targets.length === 0) return null;

  const example = targets[0];

  const save = () => {
    for (const r of targets)
      updateRepo(r.id, {
        aliasPrefix: prefix.trim() || undefined,
        aliasSuffix: suffix.trim() || undefined,
      });
    close();
    showToast(
      `Display name updated for ${targets.length} repo${
        targets.length === 1 ? "" : "s"
      }`
    );
  };

  return (
    <Modal title={`Display name — ${targets.length} repos`} onClose={close}>
      <div className="alias-preview-row">
        <span className="alias-part alias-prefix">{prefix}</span>
        <span className="alias-part alias-name">
          {example.name}
          {targets.length > 1 && ` +${targets.length - 1} more`}
        </span>
        <span className="alias-part alias-suffix">{suffix}</span>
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
        The same prefix/suffix is applied to all {targets.length} selected
        repos — their folder names stay as-is.
      </div>
      <div className="modal-actions">
        <button className="btn btn-ghost" onClick={close}>
          Cancel
        </button>
        <button className="btn btn-primary" onClick={save}>
          Apply to {targets.length}
        </button>
      </div>
    </Modal>
  );
}
