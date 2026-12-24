import { useAppStore } from "../store/useAppStore";

/** "Receiving objects:  52% (…)" → 52, or null when no percent yet. */
function pctOf(line: string): number | null {
  const m = line.match(/(\d{1,3})\s*%/);
  return m ? Math.min(100, parseInt(m[1], 10)) : null;
}

/** "Cloning into 'E:\…\WCS_Armaments'" → "WCS_Armaments". */
function destName(line: string): string | null {
  const m = line.match(/Cloning into '([^']+)'/);
  if (!m) return null;
  const parts = m[1].replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || null;
}

/**
 * GitHub-Desktop-style full-screen clone progress: icon, "Cloning X",
 * a bar (determinate once git reports a percentage, sweeping before
 * that), and the raw status line.
 */
export default function GitProgressOverlay() {
  const p = useAppStore((s) => s.gitProgress);
  if (!p || p.phase !== "clone") return null;

  const pct = pctOf(p.line);
  const name = destName(p.line);

  return (
    <div className="git-progress-overlay">
      <div className="gp-card">
        <div className="gp-title">
          <svg
            className="gp-icon"
            width="26"
            height="26"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <rect x="3" y="4" width="18" height="12" rx="2" />
            <path d="M9 20h6" />
            <path d="M12 16v4" />
            <path d="M12 7v4" />
            <path d="M10 9.5 12 11.5 14 9.5" />
          </svg>
          {name ? `Cloning ${name}` : "Cloning…"}
        </div>
        <div className="gp-bar">
          <div
            className={pct === null ? "gp-fill gp-indet" : "gp-fill"}
            style={pct === null ? undefined : { width: `${pct}%` }}
          />
        </div>
        <div className="gp-detail">{p.line}</div>
      </div>
    </div>
  );
}
