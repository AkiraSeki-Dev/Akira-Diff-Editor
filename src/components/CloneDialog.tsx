import { useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  useAppStore,
  baseName,
  repoNameFromUrl,
} from "../store/useAppStore";
import { git } from "../lib/git";
import Modal from "./Modal";

const BASE_DIR_KEY = "akira:lastBaseDir";
const ORGS_KEY = "akira:orgs";

type CloneTab = "github" | "url";

interface GhRepo {
  full: string; // "owner/name"
  name: string;
  isPrivate: boolean;
  cloneUrl: string;
}

export default function CloneDialog() {
  const open = useAppStore((s) => s.cloneDialogOpen);
  const setOpen = useAppStore((s) => s.setCloneDialogOpen);
  const addRepo = useAppStore((s) => s.addRepo);
  const selectRepo = useAppStore((s) => s.selectRepo);
  const showToast = useAppStore((s) => s.showToast);
  const setBusy = useAppStore((s) => s.setBusy);
  const accounts = useAppStore((s) => s.accounts);
  const activeAccountId = useAppStore((s) => s.activeAccountId);
  const account = accounts.find((a) => a.id === activeAccountId);

  const [tab, setTab] = useState<CloneTab>("github");
  const [url, setUrl] = useState("");
  const [localPath, setLocalPath] = useState("");
  const [ghRepos, setGhRepos] = useState<GhRepo[] | null>(null);
  const [ghError, setGhError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [cloning, setCloning] = useState(false);
  const [orgInput, setOrgInput] = useState("");

  // Remember an org by name (for orgs whose private membership the API
  // won't reveal), then re-fetch the list.
  const addOrg = () => {
    const slug = orgInput.trim();
    if (!slug) return;
    let saved: string[] = [];
    try {
      saved = JSON.parse(localStorage.getItem(ORGS_KEY) ?? "[]");
    } catch {
      /* ignore corrupt storage */
    }
    if (!saved.some((s) => s.toLowerCase() === slug.toLowerCase())) {
      saved.push(slug);
      localStorage.setItem(ORGS_KEY, JSON.stringify(saved));
    }
    setOrgInput("");
    loadGhRepos();
  };

  const loadGhRepos = async () => {
    if (!account?.token) {
      setGhRepos([]);
      return;
    }
    setGhRepos(null);
    setGhError(null);
    const api = async (path: string): Promise<any[]> => {
      const res = await fetch(`https://api.github.com${path}`, {
        headers: {
          Authorization: `token ${account.token}`,
          Accept: "application/vnd.github+json",
        },
      });
      if (!res.ok) throw new Error(`GitHub API ${res.status}`);
      return res.json();
    };
    const toRepo = (r: any): GhRepo => ({
      full: r.full_name,
      name: r.name,
      isPrivate: r.private,
      cloneUrl: r.clone_url,
    });
    try {
      // Own + collaborator + org-member repos in one call.
      const own: any[] = await api(
        "/user/repos?per_page=100&affiliation=owner,collaborator,organization_member"
      );
      const map = new Map<string, GhRepo>();
      for (const r of own) map.set(r.full_name, toRepo(r));

      // Orgs the user belongs to. GitHub's API hides orgs with private
      // membership from /user/orgs (even for members), so also merge in
      // orgs the user added by name — remembered in localStorage.
      const detected: string[] = [];
      try {
        const orgs = await api("/user/orgs?per_page=100");
        detected.push(...orgs.map((o: any) => o.login as string));
      } catch {
        /* token without read:org — detection stays empty */
      }
      let saved: string[] = [];
      try {
        saved = JSON.parse(localStorage.getItem(ORGS_KEY) ?? "[]");
      } catch {
        /* ignore corrupt storage */
      }
      const orgLogins = [...new Set([...saved, ...detected])];
      await Promise.all(
        orgLogins.map(async (login) => {
          try {
            const repos: any[] = await api(
              `/orgs/${encodeURIComponent(login)}/repos?per_page=100`
            );
            for (const r of repos)
              if (!map.has(r.full_name)) map.set(r.full_name, toRepo(r));
          } catch {
            /* ignore orgs the token can't read */
          }
        })
      );
      setGhRepos(
        [...map.values()].sort((a, b) => a.full.localeCompare(b.full))
      );
    } catch (e) {
      setGhError(String(e));
    }
  };

  useEffect(() => {
    if (open) {
      setTab("github");
      setUrl("");
      setFilter("");
      setSelected(null);
      setLocalPath(localStorage.getItem(BASE_DIR_KEY) ?? "");
      loadGhRepos();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const pickPath = async () => {
    try {
      const dir = await openDialog({ directory: true, multiple: false });
      if (typeof dir === "string") {
        setLocalPath(dir);
        localStorage.setItem(BASE_DIR_KEY, dir);
      }
    } catch (e) {
      showToast(`Could not open folder picker: ${String(e)}`);
    }
  };

  const chosen = ghRepos?.find((r) => r.full === selected) ?? null;
  const cloneUrl =
    tab === "github" ? (chosen?.cloneUrl ?? "") : url.trim();
  const folder =
    tab === "github"
      ? (chosen?.name ?? "")
      : repoNameFromUrl(url.trim() || "repo");
  const dest = localPath
    ? localPath.replace(/[\\/]+$/, "") + "/" + (folder || "repo")
    : folder || "repo";

  const doClone = async () => {
    if (!cloneUrl) {
      showToast(
        tab === "github"
          ? "Choose a repository from the list"
          : "Enter a repository URL"
      );
      return;
    }
    setCloning(true);
    setBusy(`Cloning ${baseName(dest)}…`);
    try {
      const cloned = await git.clone(cloneUrl, dest);
      const top = await git.open(cloned);
      addRepo({ id: top, name: baseName(top), path: top, cloneUrl });
      selectRepo(top);
      setOpen(false);
      showToast(`Cloned ${baseName(top)}`);
    } catch (e) {
      showToast(`Clone failed: ${String(e)}`);
    } finally {
      setCloning(false);
      setBusy(null);
    }
  };

  const filtered = (ghRepos ?? []).filter((r) =>
    r.full.toLowerCase().includes(filter.trim().toLowerCase())
  );

  return (
    <Modal title="Clone repository" onClose={() => !cloning && setOpen(false)}>
      <div className="clone-tabs">
        <button
          className={`clone-tab ${tab === "github" ? "active" : ""}`}
          onClick={() => setTab("github")}
        >
          GitHub
        </button>
        <button
          className={`clone-tab ${tab === "url" ? "active" : ""}`}
          onClick={() => setTab("url")}
        >
          URL
        </button>
      </div>

      {tab === "github" ? (
        account?.token ? (
          <>
            <div className="clone-filter">
              <span className="clone-filter-icon">⌕</span>
              <input
                className="text-input"
                placeholder="Filter your repositories"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                autoFocus
              />
              <button
                className="link-btn clone-filter-refresh"
                onClick={loadGhRepos}
                title="Refresh"
              >
                ⟳
              </button>
            </div>
            <div className="clone-orgrow">
              <input
                className="text-input"
                placeholder="Organization missing? Add it by name (e.g. ArmaWCS)"
                value={orgInput}
                onChange={(e) => setOrgInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && addOrg()}
              />
              <button className="btn btn-ghost" onClick={addOrg}>
                Add
              </button>
            </div>
            <div className="gh-section-label">Your repositories</div>
            <div className="gh-list">
              {ghRepos === null && (
                <div className="gh-empty">Loading repositories…</div>
              )}
              {ghError && (
                <div className="gh-empty">
                  Could not load repositories: {ghError}
                </div>
              )}
              {ghRepos !== null && !ghError && filtered.length === 0 && (
                <div className="gh-empty">No repositories found</div>
              )}
              {filtered.map((r) => (
                <button
                  key={r.full}
                  className={`gh-row ${selected === r.full ? "selected" : ""}`}
                  onClick={() => setSelected(r.full)}
                >
                  <span className="gh-row-icon">
                    {r.isPrivate ? "🔒" : "📖"}
                  </span>
                  {r.full}
                </button>
              ))}
            </div>
          </>
        ) : (
          <div className="gh-empty gh-empty-block">
            Sign in to GitHub (bottom-left) to browse your repositories, or
            use the URL tab.
          </div>
        )
      ) : (
        <>
          <label className="field-label">URL</label>
          <input
            className="text-input"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://github.com/user/repo.git"
            autoFocus
            onKeyDown={(e) => e.key === "Enter" && doClone()}
          />
        </>
      )}

      <label className="field-label">Local path</label>
      <div className="clone-localrow">
        <input
          className="text-input"
          value={localPath}
          onChange={(e) => {
            setLocalPath(e.target.value);
            if (e.target.value)
              localStorage.setItem(BASE_DIR_KEY, e.target.value);
          }}
          placeholder="Leave empty to clone next to this app"
        />
        <button className="btn btn-ghost" onClick={pickPath}>
          Choose…
        </button>
      </div>
      {(localPath || folder) && (
        <div className="clone-dest">
          Clones to <code>{dest}</code>
        </div>
      )}
      <div className="modal-actions">
        <button
          className="btn btn-ghost"
          onClick={() => setOpen(false)}
          disabled={cloning}
        >
          Cancel
        </button>
        <button
          className="btn btn-primary"
          onClick={doClone}
          disabled={cloning || !cloneUrl}
        >
          {cloning ? "Cloning…" : "Clone"}
        </button>
      </div>
    </Modal>
  );
}
