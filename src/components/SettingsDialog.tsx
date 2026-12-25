import { useEffect, useState } from "react";
import { exit } from "@tauri-apps/api/app";
import { useAppStore, type Account } from "../store/useAppStore";
import { ai } from "../lib/ai";
import { jira } from "../lib/jira";
import Modal from "./Modal";
import ColorPicker from "./ColorPicker";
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
        <div id="settings-ai" className="settings-section-title">
          AI
        </div>
        <AiTab />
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

  // Swatch click → in-app picker panel anchored to the swatch.
  const [picker, setPicker] = useState<{
    which: "base" | "accent";
    x: number;
    y: number;
  } | null>(null);
  const anchorPicker = (which: "base" | "accent") => (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setPicker({ which, x: r.left, y: r.bottom + 6 });
  };
  const pickerInitial =
    picker?.which === "base"
      ? isValidHex(baseDraft)
        ? baseDraft
        : DEFAULT_THEME.base
      : isValidHex(accentDraft)
        ? accentDraft
        : DEFAULT_THEME.accent;

  return (
    <div className="settings-body">
      <div className="theme-row">
        <div>
          <label className="field-label">Base color</label>
          <div className="theme-input-wrap">
            <span
              className="color-swatch"
              title="Pick a color"
              onClick={anchorPicker("base")}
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
              title="Pick a color"
              onClick={anchorPicker("accent")}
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
      {picker && (
        <ColorPicker
          x={picker.x}
          y={picker.y}
          initial={pickerInitial}
          onPick={(hex) => {
            if (picker.which === "base") onBase(hex);
            else onAccent(hex);
            setPicker(null);
          }}
          onClose={() => setPicker(null)}
        />
      )}
    </div>
  );
}

// Shown as the field value when a key is already stored, so it reads as a
// filled-in password rather than an empty box.
const KEY_MASK = "•".repeat(28);

function AiTab() {
  const showToast = useAppStore((s) => s.showToast);
  const aiBaseUrl = useAppStore((s) => s.aiBaseUrl);
  const setAiBaseUrl = useAppStore((s) => s.setAiBaseUrl);

  // Only the set/not-set flag is ever read from the backend — the key
  // itself lives in the Windows Credential Manager, not the webview.
  const [keySet, setKeySet] = useState<boolean | null>(null);
  const [keyDraft, setKeyDraft] = useState("");
  // Jira Cloud (optional): Atlassian email + API token, for validating a
  // typed ticket and grounding Generate in what the ticket actually says.
  const [jiraSet, setJiraSet] = useState<boolean | null>(null);
  const [jiraEmail, setJiraEmail] = useState("");
  const [jiraToken, setJiraToken] = useState("");
  const [busy, setBusy] = useState(false);

  // A stored key + an empty draft → show the dot mask in the field so it
  // reads as a filled-in password rather than an empty box.
  const showMask = keySet === true && keyDraft === "";

  const refreshStatus = () =>
    ai.keyStatus()
      .then(setKeySet)
      .catch((e) => showToast(`Credential Manager: ${String(e)}`));

  useEffect(() => {
    void refreshStatus();
    jira
      .credStatus()
      .then(setJiraSet)
      .catch(() => setJiraSet(false));
    // The email isn't a secret — show the stored one in the field.
    jira
      .credEmail()
      .then(setJiraEmail)
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveKey = async () => {
    if (!keyDraft.trim()) return;
    setBusy(true);
    try {
      await ai.keySet(keyDraft);
      setKeyDraft("");
      setKeySet(true);
      showToast("API key saved");
    } catch (e) {
      showToast(`Save failed: ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const clearKey = async () => {
    setBusy(true);
    try {
      await ai.keyClear();
      setKeySet(false);
      showToast("API key removed");
    } catch (e) {
      showToast(`Clear failed: ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const saveJira = async () => {
    if (!jiraEmail.trim() || !jiraToken.trim()) return;
    setBusy(true);
    try {
      await jira.credSet(jiraEmail, jiraToken);
      // Keep the email visible; only the (secret) token draft clears.
      setJiraToken("");
      setJiraSet(true);
      showToast("Jira Cloud credentials saved");
    } catch (e) {
      showToast(`Save failed: ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const clearJira = async () => {
    setBusy(true);
    try {
      await jira.credClear();
      setJiraEmail("");
      setJiraToken("");
      setJiraSet(false);
      showToast("Jira Cloud credentials removed");
    } catch (e) {
      showToast(`Clear failed: ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-body">
      <div className="ai-row">
        <label className="field-label">
          API key
          {keySet !== null && (
            <span className={keySet ? "ai-key-state set" : "ai-key-state"}>
              {keySet ? " · saved" : " · not set"}
            </span>
          )}
        </label>
        <div className="ai-key-row">
          <input
            className="text-input"
            type="password"
            value={showMask ? KEY_MASK : keyDraft}
            spellCheck={false}
            placeholder="ai.bistudio.com → Settings → Account → API Key"
            onChange={(e) => {
              const v = e.target.value;
              // While the mask is shown, typing means a fresh key — drop the
              // dots and keep only the characters the user actually entered.
              setKeyDraft(showMask ? v.replace(/•/g, "") : v);
            }}
            onKeyDown={(e) => e.key === "Enter" && void saveKey()}
          />
          <button
            className="btn btn-sm"
            disabled={busy || !keyDraft.trim()}
            onClick={() => void saveKey()}
          >
            Save
          </button>
          <button
            className="btn btn-ghost btn-sm"
            disabled={busy || keySet !== true}
            onClick={() => void clearKey()}
          >
            Clear
          </button>
        </div>
      </div>
      <div className="ai-row">
        <label className="field-label">API base URL</label>
        <input
          className="text-input"
          value={aiBaseUrl}
          spellCheck={false}
          onChange={(e) => setAiBaseUrl(e.target.value)}
        />
      </div>
      <div className="ai-row">
        <label className="field-label">
          Jira Cloud (optional)
          {jiraSet !== null && (
            <span className={jiraSet ? "ai-key-state set" : "ai-key-state"}>
              {jiraSet ? " · saved" : " · not set"}
            </span>
          )}
        </label>
        <input
          className="text-input"
          value={jiraEmail}
          spellCheck={false}
          placeholder="Atlassian email (you@bistudio.com)"
          onChange={(e) => setJiraEmail(e.target.value)}
        />
        <div className="ai-key-row">
          <input
            className="text-input"
            type="password"
            value={jiraSet && !jiraToken ? KEY_MASK : jiraToken}
            spellCheck={false}
            placeholder="API token — id.atlassian.com → Security → API tokens"
            onChange={(e) => {
              const v = e.target.value;
              setJiraToken(jiraSet && !jiraToken ? v.replace(/•/g, "") : v);
            }}
            onKeyDown={(e) => e.key === "Enter" && void saveJira()}
          />
          <button
            className="btn btn-sm"
            disabled={busy || !jiraEmail.trim() || !jiraToken.trim()}
            onClick={() => void saveJira()}
          >
            Save
          </button>
          <button
            className="btn btn-ghost btn-sm"
            disabled={busy || jiraSet !== true}
            onClick={() => void clearJira()}
          >
            Clear
          </button>
        </div>
      </div>
      <div className="settings-hint">
        Used by the commit panel's <code>Generate</code> button: the diffs
        of the ticked files are sent to <code>qwen-coder</code> on
        ai.bistudio.com and the answer fills in the summary and description.
        The key is stored in the Windows Credential Manager.
      </div>
    </div>
  );
}
