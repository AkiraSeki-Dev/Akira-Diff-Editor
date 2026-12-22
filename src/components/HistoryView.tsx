import { displayAlias, type Repo } from "../store/useAppStore";
import { useAppStore } from "../store/useAppStore";

export default function HistoryView({ repo }: { repo: Repo }) {
  const showToast = useAppStore((s) => s.showToast);

  return (
    <div className="history">
      <div className="history-empty">
        No history for {displayAlias(repo)} yet.
        <br />
        Commit history arrives in Phase 6.
        <br />
        <button
          className="btn btn-ghost btn-sm"
          onClick={() => showToast("Git integration lands in Phase 6")}
        >
          Coming soon
        </button>
      </div>
    </div>
  );
}
