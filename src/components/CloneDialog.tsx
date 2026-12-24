import { useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  useAppStore,
  baseName,
  repoNameFromUrl,
} from "../store/useAppStore";
import { git, GITHUB_CLIENT_ID } from "../lib/git";
import Modal from "./Modal";

const BASE_DIR_KEY = "akira:lastBaseDir";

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
  const setGitProgress = useAppStore((s) => s.setGitProgress);
  const setCloningName = useAppStore((s) => s.setCloningName);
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
  const [ghRefreshing, setGhRefreshing] = useState(false);
  const [ghCollapsed, setGhCollapsed] = useState<Record<string, boolean>>({});
  // True when /user/orgs was refused — the token predates the read:org
  // scope, so org membership can't be enumerated.
  const [ghOrgsUnreadable, setGhOrgsUnreadable] = useState(false);

  // Reads the account from the store (not the render closure) so a
  // re-auth mid-dialog picks up the freshly issued token.
  const loadGhRepos = async () => {
    const { accounts, activeAccountId } = useAppStore.getState();
    const acc = accounts.find((a) => a.id === activeAccountId) ?? null;
    if (!acc?.token) {
      setGhRepos([]);
      return;
    }
    setGhRepos(null);
    setGhError(null);
    setGhOrgsUnreadable(false);
    const api = async (path: string): Promise<any[]> => {
      const res = await fetch(`https://api.github.com${path}`, {
        headers: {
          Authorization: `token ${acc.token}`,
          Accept: "application/vnd.github+json",
        },
      });
      if (!res.ok) throw new Error(`GitHub API ${res.status}`);
      return res.json();
    };
    // GitHub caps a page at 100; follow pages so big orgs list fully
    // (bounded — no one is cloning 1500 repos from a dropdown).
    const apiAll = async (path: string, maxPages = 3): Promise<any[]> => {
      const out: any[] = [];
      for (let page = 1; page <= maxPages; page++) {
        const batch: any[] = await api(
          `${path}${path.includes("?") ? "&" : "?"}page=${page}`
        );
        out.push(...batch);
        if (batch.length < 100) break;
      }
      return out;
    };
    const toRepo = (r: any): GhRepo => ({
      full: r.full_name,
      name: r.name,
      isPrivate: r.private,
      cloneUrl: r.clone_url,
    });
    try {
      // Own + collaborator + org-member repos in one call.
      const own: any[] = await apiAll(
        "/user/repos?per_page=100&affiliation=owner,collaborator,organization_member"
      );
      const map = new Map<string, GhRepo>();
      for (const r of own) map.set(r.full_name, toRepo(r));

      // Orgs the user belongs to, then each org's repos (needs the
      // read:org scope — silently skip if the token predates it).
      let orgs: Array<{ login: string }> = [];
      try {
        orgs = await api("/user/orgs?per_page=100");
      } catch {
        /* token without read:org — flag it below the list */
        setGhOrgsUnreadable(true);
      }
      await Promise.all(
        orgs.map(async (o) => {
          try {
            const repos: any[] = await apiAll(
              `/orgs/${encodeURIComponent(o.login)}/repos?per_page=100`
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

  // One-click re-authorization: re-runs the browser OAuth (GitHub issues
  // a fresh token carrying read:org), stores it, reloads the list.
  const refreshGhAccess = async () => {
    setGhRefreshing(true);
    try {
      const token = await git.oauthLogin(GITHUB_CLIENT_ID);
      const res = await fetch("https://api.github.com/user", {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
        },
      });
      if (!res.ok) throw new Error(`verification failed (${res.status})`);
      const data = (await res.json()) as any;
      const acc = {
        id: data.login as string,
        login: data.login as string,
        name: (data.name ?? data.login) as string,
        avatarUrl: data.avatar_url as string,
        token,
      };
      await git.saveCredentials(acc.login, acc.token);
      useAppStore.getState().signIn(acc);
      await loadGhRepos();
    } catch (e) {
      showToast(
        `GitHub re-authorization failed: ${String(e).replace(/^Error: /, "")}`
      );
    } finally {
      setGhRefreshing(false);
    }
  };

  useEffect(() => {
    if (open) {
      setTab("github");
      setUrl("");
      setFilter("");
      setSelected(null);
      setGhCollapsed({});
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
    // Close the dialog — the repo appears in the sidebar with a
    // download icon while the clone runs in the background.
    setCloningName(baseName(dest));
    setGitProgress({ phase: "clone", line: `Cloning into '${dest}'` });
    setOpen(false);
    try {
      const cloned = await git.clone(cloneUrl, dest);
      const top = await git.open(cloned);
      addRepo({
        id: top,
        name: baseName(top),
        path: top,
        cloneUrl,
        isPrivate: tab === "github" ? chosen?.isPrivate : undefined,
      });
      selectRepo(top);
      showToast(`Cloned ${baseName(top)}`);
    } catch (e) {
      showToast(`Clone failed: ${String(e)}`);
    } finally {
      setGitProgress(null);
      setCloningName(null);
      setCloning(false);
      setBusy(null);
    }
  };

  const filtered = (ghRepos ?? []).filter((r) =>
    r.full.toLowerCase().includes(filter.trim().toLowerCase())
  );

  // Group by owner: "Personal" (the signed-in login) first, then orgs.
  const ghGroups = (() => {
    const byOwner = new Map<string, GhRepo[]>();
    for (const r of filtered) {
      const o = r.full.split("/")[0];
      let list = byOwner.get(o);
      if (!list) {
        list = [];
        byOwner.set(o, list);
      }
      list.push(r);
    }
    const names = [...byOwner.keys()];
    names.sort((a, b) => {
      if (a === account?.login) return -1;
      if (b === account?.login) return 1;
      return a.localeCompare(b);
    });
    return names.map((o) => ({
      owner: o,
      personal: o === account?.login,
      repos: byOwner.get(o)!,
    }));
  })();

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
            <div className="gh-section-label">Your repositories</div>
            {ghOrgsUnreadable && (
              <div className="gh-orgs-hint">
                Some organizations may be missing — your saved GitHub
                token predates the <b>read:org</b> scope.{" "}
                <button
                  className="link-btn"
                  disabled={ghRefreshing}
                  onClick={refreshGhAccess}
                >
                  {ghRefreshing
                    ? "Waiting for the browser…"
                    : "Refresh access"}
                </button>{" "}
                to get a fresh token, then the list reloads.
              </div>
            )}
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
              {ghGroups.map((g) => (
                <div key={g.owner}>
                  <div
                    className="gh-owner-label"
                    title="Collapse / expand"
                    onClick={() =>
                      setGhCollapsed((p) => ({
                        ...p,
                        [g.owner]: !p[g.owner],
                      }))
                    }
                  >
                    <span
                      className={`repo-group-caret${
                        ghCollapsed[g.owner] ? " collapsed" : ""
                      }`}
                    >
                      ▾
                    </span>
                    <span className="gh-owner-name">
                      {g.personal ? "Personal" : g.owner}
                    </span>
                    <span className="gh-owner-count">
                      {g.repos.length}
                    </span>
                  </div>
                  {!ghCollapsed[g.owner] &&
                    g.repos.map((r) => (
                      <button
                        key={r.full}
                        className={`gh-row ${
                          selected === r.full ? "selected" : ""
                        }`}
                        onClick={() => setSelected(r.full)}
                      >
                        <span className="gh-row-icon">
                          {r.isPrivate ? "🔒\uFE0E" : "🔓\uFE0E"}
                        </span>
                        {r.name}
                      </button>
                    ))}
                </div>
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
