import { useEffect, useState } from "react";
import { exit } from "@tauri-apps/api/app";
import { useAppStore, type Account } from "../store/useAppStore";
import Modal from "./Modal";
import { git, GITHUB_CLIENT_ID } from "../lib/git";
import {
  DEFAULT_THEME,
  deriveTheme,
  isValidHex,
} from "../lib/color";

interface GitHubUser {
  login: string;
  name: string | null;
  avatar_url: string;
}

/** AKIRA's registered GitHub OAuth App (public id, not a secret). */


export default function SettingsDialog() {
  const open = useAppStore((s) => s.settingsOpen);
  const target = useAppStore((s) => s.settingsTab);
  const close = useAppStore((s) => s.closeSettings);
  const hideToTray = useAppStore((s) => s.hideToTray);
  const setHideToTrayPref = useAppStore((s) => s.setHideToTrayPref);

  // One flat page instead of tabs; a "target" (from the tray's Account /
  // Theme items, or the sidebar gear) scrolls to that section.
  useEffect(() => {
    if (!open) return;
    const el = document.getElementById(
      target === "theme" ? "settings-theme" : "settings-account"
    );
    el?.scrollIntoView({ block: "start" });
  }, [open, target]);

  if (!open) return null;

  return (
    <Modal title="Settings" onClose={close}>
        <div id="settings-account" className="settings-section-title">
          Account
        </div>
        <AccountTab />
        <div id="settings-theme" className="settings-section-title">
          Theme
        </div>
        <ThemeTab />
        <div id="settings-window" className="settings-section-title">
          Window
        </div>
        <label className="settings-check">
          <input
            type="checkbox"
            checked={hideToTray}
            onChange={(e) => setHideToTrayPref(e.target.checked)}
          />
          <span>
            Hide to the tray when the window is closed{" "}
            <span className="settings-hint-inline">(off = exit the app)</span>
          </span>
        </label>
        <div className="modal-actions">
          <button
            className="btn btn-danger btn-sm"
            style={{ marginRight: "auto" }}
            onClick={() => void exit()}
          >
            Exit AKI Diff Editor
          </button>
          <button className="btn btn-ghost" onClick={close}>
            Close
          </button>
        </div>
    </Modal>
  );
}

function AccountTab() {
  const accounts = useAppStore((s) => s.accounts);
  const activeAccountId = useAppStore((s) => s.activeAccountId);
  const signIn = useAppStore((s) => s.signIn);
  const switchAccount = useAppStore((s) => s.switchAccount);
  const removeAccount = useAppStore((s) => s.removeAccount);
  const showToast = useAppStore((s) => s.showToast);
  const close = useAppStore((s) => s.closeSettings);

  const active = accounts.find((a) => a.id === activeAccountId) ?? null;

  const [login, setLogin] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [showList, setShowList] = useState(false);

  const browserSignIn = async () => {
    setBusy(true);
    try {
      // Rust opens the system browser, waits for the github.com redirect,
      // and exchanges the code for a token — blocks until done or timeout.
      const token = await git.oauthLogin(GITHUB_CLIENT_ID);
      const res = await fetch("https://api.github.com/user", {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
        },
      });
      if (!res.ok) {
        throw new Error(`verification failed (${res.status})`);
      }
      const data = (await res.json()) as GitHubUser;
      const account: Account = {
        id: data.login,
        login: data.login,
        name: data.name ?? data.login,
        avatarUrl: data.avatar_url,
        token,
      };
      await git.saveCredentials(account.login, account.token);
      signIn(account);
      close();
      showToast(`Signed in as ${account.login}`);
    } catch (e) {
      showToast(`Sign-in failed: ${String(e).replace(/^Error: /, "")}`);
    } finally {
      setBusy(false);
    }
  };

  const verifyAndSignIn = async () => {
    if (!login.trim() || !token.trim()) {
      showToast("Enter your username and a personal access token");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("https://api.github.com/user", {
        headers: {
          Authorization: `Bearer ${token.trim()}`,
          Accept: "application/vnd.github+json",
        },
      });
      if (!res.ok) {
        showToast(
          res.status === 401
            ? "Verification failed: invalid token"
            : `GitHub verification failed (${res.status})`
        );
        return;
      }
      const data = (await res.json()) as GitHubUser;
      const account: Account = {
        id: data.login,
        login: data.login,
        name: data.name ?? data.login,
        avatarUrl: data.avatar_url,
        token: token.trim(),
      };
      await git.saveCredentials(account.login, account.token);
      signIn(account);
      close();
      showToast(`Signed in as ${account.login}`);
    } catch (e) {
      showToast(`Verification failed: ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const doSwitch = async (a: Account) => {
    try {
      await git.saveCredentials(a.login, a.token);
      switchAccount(a.id);
      showToast(`Switched to ${a.login}`);
    } catch (e) {
      showToast(`Could not switch: ${String(e)}`);
    }
  };

  const doSignOut = async () => {
    if (!active) return;
    try {
      await git.removeCredentials(active.login);
    } catch {
      // non-fatal
    }
    removeAccount(active.id);
    showToast(`Signed out of ${active.login}`);
  };

  if (active) {
    return (
      <div className="settings-body">
        <div className="account-card">
          <img
            src={active.avatarUrl}
            alt=""
            className="account-avatar"
          />
          <div className="account-info">
            <div className="account-name">{active.name}</div>
            <div className="account-login">
              @{active.login} · <span className="verified-tag">verified</span>
            </div>
          </div>
        </div>
        <div className="account-actions">
          <button className="btn btn-ghost btn-sm" onClick={() => setShowList(true)}>
            Switch account
          </button>
          <button className="btn btn-ghost btn-sm" onClick={doSignOut}>
            Sign out
          </button>
        </div>

        {showList && (
          <div className="account-switcher">
            <div className="branch-popover-title">Your accounts</div>
            {accounts.map((a) => (
              <button
                key={a.id}
                className={`branch-option ${a.id === active.id ? "current" : ""}`}
                onClick={() => doSwitch(a)}
              >
                <span className="account-switch-row">
                  <img src={a.avatarUrl} alt="" className="account-avatar-sm" />
                  @{a.login}
                </span>
                {a.id === active.id && (
                  <span className="branch-current-tag">✓</span>
                )}
              </button>
            ))}
            <button
              className="branch-option"
              onClick={() => {
                setShowList(false);
                setLogin("");
                setToken("");
              }}
            >
              + Add new account
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="settings-body">
      <div className="settings-hint">
        Sign in with your normal GitHub account. Your browser opens on
        github.com — approve once and you're in.
      </div>
      <button
        className="btn btn-primary"
        onClick={browserSignIn}
        disabled={busy}
      >
        {busy ? "Waiting for your browser…" : "Sign in with GitHub"}
      </button>
      <details className="token-details">
        <summary>Use a personal access token instead</summary>
        <label className="field-label">Username</label>
        <input
          className="text-input"
          value={login}
          onChange={(e) => setLogin(e.target.value)}
          placeholder="your-github-username"
        />
        <label className="field-label">Personal access token</label>
        <input
          className="text-input"
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="ghp_…"
          onKeyDown={(e) => e.key === "Enter" && verifyAndSignIn()}
        />
        <button
          className="btn btn-ghost btn-sm"
          onClick={verifyAndSignIn}
          disabled={busy}
        >
          {busy ? "Verifying…" : "Verify & sign in"}
        </button>
        <div className="settings-hint">
          Stored in <code>~/.git-credentials</code> (git's standard{" "}
          <code>store</code> helper).
        </div>
      </details>
    </div>
  );
}

function ThemeTab() {
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const showToast = useAppStore((s) => s.showToast);

  // Drafts hold whatever the user is typing; the theme only updates when
  // both values are valid hex, so mid-typing states don't get clobbered.
  const [baseDraft, setBaseDraft] = useState(theme?.base ?? DEFAULT_THEME.base);
  const [accentDraft, setAccentDraft] = useState(theme?.accent ?? DEFAULT_THEME.accent);

  useEffect(() => {
    setBaseDraft(theme?.base ?? DEFAULT_THEME.base);
    setAccentDraft(theme?.accent ?? DEFAULT_THEME.accent);
  }, [theme]);

  const apply = (nextBase: string, nextAccent: string) => {
    if (!isValidHex(nextBase) || !isValidHex(nextAccent)) return;
    const vars = deriveTheme(nextBase, nextAccent);
    const root = document.documentElement;
    for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
    setTheme({ base: nextBase, accent: nextAccent });
  };

  // Tolerate a missing leading "#": "ff2200" becomes "#ff2200".
  const normalize = (v: string) =>
    /^([0-9a-fA-F]{6})$/.test(v) ? `#${v.toLowerCase()}` : v;

  const onBase = (v: string) => {
    const n = normalize(v);
    setBaseDraft(n);
    if (isValidHex(n) && isValidHex(accentDraft)) apply(n, accentDraft);
  };
  const onAccent = (v: string) => {
    const n = normalize(v);
    setAccentDraft(n);
    if (isValidHex(baseDraft) && isValidHex(n)) apply(baseDraft, n);
  };

  const reset = () => {
    const vars = deriveTheme(DEFAULT_THEME.base, DEFAULT_THEME.accent);
    const root = document.documentElement;
    for (const k of Object.keys(vars)) root.style.removeProperty(k);
    setTheme(null);
    showToast("Theme reset to default");
  };

  return (
    <div className="settings-body">
      <div className="theme-row">
        <div>
          <label className="field-label">Base color</label>
          <div className="theme-input-wrap">
            <span
              className="color-swatch"
              style={{ background: isValidHex(baseDraft) ? baseDraft : "transparent" }}
            />
            <input
              className="text-input"
              value={baseDraft}
              spellCheck={false}
              onChange={(e) => onBase(e.target.value)}
              onBlur={() =>
                !isValidHex(baseDraft) &&
                setBaseDraft(theme?.base ?? DEFAULT_THEME.base)
              }
              placeholder={DEFAULT_THEME.base}
            />
          </div>
        </div>
        <div>
          <label className="field-label">Accent color</label>
          <div className="theme-input-wrap">
            <span
              className="color-swatch"
              style={{ background: isValidHex(accentDraft) ? accentDraft : "transparent" }}
            />
            <input
              className="text-input"
              value={accentDraft}
              spellCheck={false}
              onChange={(e) => onAccent(e.target.value)}
              placeholder={DEFAULT_THEME.accent}
            />
          </div>
        </div>
      </div>
      <div className="settings-hint">
        Enter a hex value (e.g. <code>#101010</code>). Surfaces, borders and
        text are derived automatically. Applies live.
      </div>
      <div>
        <button className="btn btn-ghost btn-sm" onClick={reset}>
          Reset to default
        </button>
      </div>
    </div>
  );
}
