import { useAppStore } from "./store/useAppStore";
import Sidebar from "./components/Sidebar";
import Welcome from "./components/Welcome";
import RepoView from "./components/RepoView";
import CloneDialog from "./components/CloneDialog";
import Toast from "./components/Toast";

export default function App() {
  const repos = useAppStore((s) => s.repos);
  const activeRepoId = useAppStore((s) => s.activeRepoId);
  const activeRepo = repos.find((r) => r.id === activeRepoId);

  return (
    <div className="app">
      <Sidebar />
      <div className="app-main">
        {activeRepo ? <RepoView repo={activeRepo} /> : <Welcome />}
      </div>
      <CloneDialog />
      <Toast />
    </div>
  );
}
