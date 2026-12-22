import { useEffect, useState } from "react";
import type { Repo } from "../store/useAppStore";
import { useAppStore } from "../store/useAppStore";
import { git } from "../lib/git";
import type { Commit } from "../lib/git";

interface Props {
  repo: Repo;
}

/** Left pane of the History tab: the commit list for the current branch. */
export default function HistoryView({ repo }: Props) {
  const showToast = useAppStore((s) => s.showToast);
  const [commits, setCommits] = useState<Commit[] | null>(null);
  const [selected, setSelected] = useState<Commit | null>(null);

  useEffect(() => {
    setSelected(null);
    git
      .log(repo.path, 200)
      .then(setCommits)
      .catch((e) => showToast(`Could not load history: ${String(e)}`));
  }, [repo.path, showToast]);

  if (!commits) {
    return <div className="changes-empty">Loading history…</div>;
  }

  return (
    <div className="history">
      <div className="history-list">
        {commits.length === 0 ? (
          <div className="changes-empty">No commits yet.</div>
        ) : (
          commits.map((c) => (
            <button
              key={c.hash}
              className={`history-item ${
                selected?.hash === c.hash ? "selected" : ""
              }`}
              onClick={() => setSelected(c)}
            >
              <span className="history-msg">{c.message}</span>
              <span className="history-meta">
                {c.author} · {c.date.slice(0, 10)} · {c.shortHash}
              </span>
            </button>
          ))
        )}
      </div>
      {selected && (
        <div className="history-detail">
          <div className="history-detail-msg">{selected.message}</div>
          <div className="history-detail-meta">
            {selected.author} committed {selected.date}
          </div>
          <code className="history-detail-hash">{selected.hash}</code>
        </div>
      )}
    </div>
  );
}
