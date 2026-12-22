import { useAppStore, displayAlias, type Repo } from "../store/useAppStore";
import ChangesView from "./ChangesView";
import HistoryView from "./HistoryView";

export default function RepoView({ repo }: { repo: Repo }) {
  const activeTab = useAppStore((s) => s.activeTab);
  const setTab = useAppStore((s) => s.setTab);
  const showToast = useAppStore((s) => s.showToast);

  const comingSoon = () => showToast("Git integration lands in Phase 2");

  return (
    <>
      <header className="repo-header">
        <div className="repo-header-left">
          <span className="repo-name">{displayAlias(repo)}</span>
          <button className="branch-chip" onClick={comingSoon} title="Branches arrive in Phase 6">
            <svg width="10" height="12" viewBox="0 0 10 12" aria-hidden>
              <circle cx="2" cy="2" r="1.6" fill="currentColor" />
              <circle cx="8" cy="4" r="1.6" fill="currentColor" />
              <circle cx="2" cy="10" r="1.6" fill="currentColor" />
              <path d="M2 3.5v5M8 5.5c0 2.5-3 2-4 3" stroke="currentColor" strokeWidth="1.2" fill="none" />
            </svg>
            branch
          </button>
          <button className="btn btn-ghost btn-sm" onClick={comingSoon}>Pull</button>
          <button className="btn btn-ghost btn-sm" onClick={comingSoon}>Push</button>
        </div>

        <nav className="tabs">
          <button
            className={`tab ${activeTab === "changes" ? "active" : ""}`}
            onClick={() => setTab("changes")}
          >
            Changes
          </button>
          <button
            className={`tab ${activeTab === "history" ? "active" : ""}`}
            onClick={() => setTab("history")}
          >
            History
          </button>
        </nav>

        <div className="repo-header-right" />
      </header>

      {activeTab === "changes" ? <ChangesView repo={repo} /> : <HistoryView repo={repo} />}
    </>
  );
}
