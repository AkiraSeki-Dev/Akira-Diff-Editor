import { useEffect, useState } from "react";
import { useAppStore } from "../store/useAppStore";
import Modal from "./Modal";

/**
 * Bulk display-name editing: sets the same prefix/suffix on every
 * repo in a multi-selection (or a single repo).
 */
export default function BulkAliasDialog() {
  const ids = useAppStore((s) => s.aliasBulkIds);
  const repos = useAppStore((s) => s.repos);
  const updateRepo = useAppStore((s) => s.updateRepo);
  const close = useAppStore((s) => s.closeBulkAliasDialog);
  const showToast = useAppStore((s) => s.showToast);

  const [fullName, setFullName] = useState("");
  const [prefix, setPrefix] = useState("");
  const [suffix, setSuffix] = useState("");

  useEffect(() => {
    if (!ids) return;
    // For a single target, start from its current alias.
    const only = repos.find((r) => r.id === ids[0]);
    if (ids.length === 1 && only) {
      setFullName(only.displayName ?? "");
      setPrefix(only.aliasPrefix ?? "");
      setSuffix(only.aliasSuffix ?? "");
    } else {
      setFullName("");
      setPrefix("");
      setSuffix("");
    }
  }, [ids, repos]);

  if (!ids || ids.length === 0) return null;
  const targets = repos.filter((r) => ids.includes(r.id));
  if (targets.length === 0) return null;

  const single = targets.length === 1;
  const example = targets[0];
  const full = fullName.trim();
  const usingFull = single && full !== "";
  const preview = usingFull
    ? full
    : `${prefix}${example.name}${suffix}`;

  const save = () => {
    for (const r of targets) {
      if (single) {
        updateRepo(r.id, {
          displayName: full || undefined,
          aliasPrefix: prefix.trim() || undefined,
          aliasSuffix: suffix.trim() || undefined,
        });
      } else {
        updateRepo(r.id, {
          aliasPrefix: prefix.trim() || undefined,
          aliasSuffix: suffix.trim() || undefined,
        });
      }
    }
    close();
    showToast(
      `Display name updated for ${targets.length} repo${
        targets.length === 1 ? "" : "s"
      }`
    );
  };

  return (
    <Modal
      title={`Display name — ${
        targets.length > 1 ? `${targets.length} repos` : targets[0].name
      }`}
      onClose={close}
    >
      {single ? (
        <div>
          <label className="field-label">Full display name</label>
          <input
            className="text-input alias-main"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            placeholder={example.name}
            spellCheck={false}
            onKeyDown={(e) => e.key === "Enter" && save()}
          />
        </div>
      ) : (
        <div className="alias-preview-row">
          <span className="alias-part alias-prefix">{prefix}</span>
          <span className="alias-part alias-name">
            {example.name} +{targets.length - 1} more
          </span>
          <span className="alias-part alias-suffix">{suffix}</span>
        </div>
      )}
      {single && <div className="alias-or">or wrap the folder name</div>}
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
        {targets.length > 1
          ? `The same prefix/suffix is applied to all ${targets.length} selected repos — their folder names stay as-is.`
          : usingFull
            ? "Full name in use — it replaces prefix/suffix."
            : `Result: ${preview}`}
      </div>
      <div className="modal-actions">
        <button className="btn btn-ghost" onClick={close}>
          Cancel
        </button>
        <button className="btn btn-primary" onClick={save}>
          {targets.length > 1 ? `Apply to ${targets.length}` : "Apply"}
        </button>
      </div>
    </Modal>
  );
}
