import wordmark from "../assets/akira-logo-brand.png";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  useAppStore,
  displayAlias,
  baseName,
  type Repo,
} from "../store/useAppStore";
import { git } from "../lib/git";

export default function Sidebar() {
  const repos = useAppStore((s) => s.repos);
  const activeRepoId = useAppStore((s) => s.activeRepoId);
  const selectRepo = useAppStore((s) => s.selectRepo);
  const addRepo = useAppStore((s) => s.addRepo);
  const setCloneDialogOpen = useAppStore((s) => s.setCloneDialogOpen);
  const showToast = useAppStore((s) => s.showToast);

  const openRepo = async () => {
    try {
      const picked = await openDialog({ directory: true, multiple: false });
      if (typeof picked !== "string") return;
      const top = await git.open(picked);
      const repo: Repo = { id: top, name: baseName(top), path: top };
      addRepo(repo);
      selectRepo(repo.id);
    } catch (e) {
      showToast(`Not a git repository: ${String(e)}`);
    }
  };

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
          <button className="btn btn-ghost" onClick={openRepo}>
            Open repo…
          </button>
          <button
            className="btn btn-ghost"
            onClick={() => setCloneDialogOpen(true)}
          >
            Clone…
          </button>
        </div>
      </div>

      <div className="sidebar-footer">
        {useAppStore.getState().busy ?? "v0.1.0"}
      </div>
    </aside>
  );
}
