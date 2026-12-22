import wordmark from "../assets/akira-logo-brand.png";
import { useAppStore, displayAlias } from "../store/useAppStore";

export default function Sidebar() {
  const repos = useAppStore((s) => s.repos);
  const activeRepoId = useAppStore((s) => s.activeRepoId);
  const selectRepo = useAppStore((s) => s.selectRepo);
  const showToast = useAppStore((s) => s.showToast);

  const comingSoon = () =>
    showToast("Git integration lands in Phase 2");

  return (
    <aside className="sidebar">
      <div className="sidebar-brand">
        <img src={wordmark} alt="AKIRA" className="brand-wordmark" />
        <span className="brand-tag">GITHUB DESKTOP</span>
      </div>

      <div className="sidebar-section">
        <div className="sidebar-section-label">Repositories</div>
        <div className="repo-list">
          {repos.length === 0 ? (
            <div className="repo-empty">
              No repositories yet. Open or clone one to get started.
            </div>
          ) : (
            repos.map((repo) => (
              <button
                key={repo.id}
                className={`repo-item ${repo.id === activeRepoId ? "active" : ""}`}
                onClick={() => selectRepo(repo.id)}
              >
                {displayAlias(repo)}
              </button>
            ))
          )}
        </div>
        <div className="repo-actions">
          <button className="btn btn-ghost" onClick={comingSoon}>
            Open repo…
          </button>
          <button className="btn btn-ghost" onClick={comingSoon}>
            Clone from URL…
          </button>
        </div>
      </div>

      <div className="sidebar-footer">Phase 1 · scaffold</div>
    </aside>
  );
}
