import { displayAlias, type Repo } from "../store/useAppStore";
import { useAppStore } from "../store/useAppStore";

export default function ChangesView({ repo }: { repo: Repo }) {
  const showToast = useAppStore((s) => s.showToast);
  const comingSoon = () => showToast("Git integration lands in Phase 2–4");

  return (
    <div className="changes">
      <div className="changes-list">
        <div className="changes-empty">
          No changed files in {displayAlias(repo)} yet.
          <br />
          The file list, staging and discard actions arrive in Phase 3.
        </div>
      </div>

      <div className="changes-split" />

      <div className="commit-panel">
        <textarea
          className="commit-message"
          placeholder="Commit message (required)"
          rows={3}
          onFocus={comingSoon}
        />
        <div className="commit-panel-actions">
          <span className="commit-hint">Phase 4 · commit &amp; push</span>
          <button className="btn btn-primary" onClick={comingSoon}>
            Commit
          </button>
        </div>
      </div>
    </div>
  );
}
