import { useState } from "react";
import { useAppStore, type Account } from "../store/useAppStore";
import { git } from "../lib/git";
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

export default function SettingsDialog() {
  const open = useAppStore((s) => s.settingsOpen);
  const tab = useAppStore((s) => s.settingsTab);
  const close = useAppStore((s) => s.closeSettings);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={close}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">Settings</div>
        <div className="settings-tabs">
          <button
            className={`tab ${tab === "account" ? "active" : ""}`}
            onClick={() => useAppStore.setState({ settingsTab: "account" })}
          >
            Account
          </button>
          <button
            className={`tab ${tab === "theme" ? "active" : ""}`}
            onClick={() => useAppStore.setState({ settingsTab: "theme" })}
          >
            Theme
          </button>
        </div>
        {tab === "account" ? <AccountTab /> : <ThemeTab />}
        <div className="modal-actions">
          <button className="btn btn-ghost" onClick={close}>
            Close
          </button>
        </div>
      </div>
    </div>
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
        Sign in with a GitHub personal access token to verify your account and
        enable push / pull. Tokens are stored in <code>~/.git-credentials</code>{" "}
        (git's standard <code>store</code> helper).
      </div>
      <label className="field-label">Username</label>
      <input
        className="text-input"
        value={login}
        onChange={(e) => setLogin(e.target.value)}
        placeholder="your-github-username"
        autoFocus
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
        className="btn btn-primary"
        onClick={verifyAndSignIn}
        disabled={busy}
      >
        {busy ? "Verifying…" : "Verify & sign in"}
      </button>
    </div>
  );
}

function ThemeTab() {
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const showToast = useAppStore((s) => s.showToast);

  const base = theme?.base ?? DEFAULT_THEME.base;
  const accent = theme?.accent ?? DEFAULT_THEME.accent;

  const apply = (nextBase: string, nextAccent: string) => {
    if (!isValidHex(nextBase) || !isValidHex(nextAccent)) return;
    const vars = deriveTheme(nextBase, nextAccent);
    const root = document.documentElement;
    for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
    setTheme({ base: nextBase, accent: nextAccent });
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
              style={{ background: base }}
            />
            <input
              className="text-input"
              value={base}
              spellCheck={false}
              onChange={(e) =>
                isValidHex(e.target.value) && apply(e.target.value, accent)
              }
              onBlur={() => !isValidHex(base) && reset()}
              placeholder={DEFAULT_THEME.base}
            />
          </div>
        </div>
        <div>
          <label className="field-label">Accent color</label>
          <div className="theme-input-wrap">
            <span
              className="color-swatch"
              style={{ background: accent }}
            />
            <input
              className="text-input"
              value={accent}
              spellCheck={false}
              onChange={(e) =>
                isValidHex(e.target.value) && apply(base, e.target.value)
              }
              onBlur={() => !isValidHex(accent) && reset()}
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
