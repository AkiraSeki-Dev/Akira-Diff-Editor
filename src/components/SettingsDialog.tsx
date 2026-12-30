import { useEffect, useState } from "react";
import { exit, getVersion } from "@tauri-apps/api/app";
import { useAppStore, type Account, type Theme } from "../store/useAppStore";
import {
  ai,
  EXT_AI_PROVIDERS,
  extAiProvider as extProviderById,
} from "../lib/ai";
import { jira } from "../lib/jira";
import Modal from "./Modal";
import ColorPicker from "./ColorPicker";
import { git, GITHUB_CLIENT_ID } from "../lib/git";
import {
  DEFAULT_THEME,
  deriveTheme,
  isValidHex,
} from "../lib/color";
import {
  DATE_FORMATS,
  TIME_FORMATS,
  NUMBER_FORMATS,
  type DateFormat,
  type TimeFormat,
  type NumberFormat,
} from "../lib/format";

interface GitHubUser {
  login: string;
  name: string | null;
  avatar_url: string;
}

/** AKIRA's registered GitHub OAuth App (public id, not a secret). */


type SettingsTabId =
  | "account"
  | "appearance"
  | "integrations"
  | "updates"
  | "advanced";

const SETTINGS_TABS: { id: SettingsTabId; label: string }[] = [
  { id: "account", label: "Account" },
  { id: "appearance", label: "Appearance" },
  { id: "integrations", label: "Integrations" },
  { id: "updates", label: "Updates" },
  { id: "advanced", label: "Advanced" },
];

/** Small line icon per settings tab — same stroke style as the sidebar. */
function TabIcon({ id }: { id: SettingsTabId }) {
  const common = {
    width: 15,
    height: 15,
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.5,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (id) {
    case "account":
      return (
        <svg {...common}>
          <circle cx="8" cy="5" r="2.6" />
          <path d="M3 13.5a5 5 0 0 1 10 0" />
        </svg>
      );
    case "appearance":
      return (
        <svg {...common}>
          <path d="M11.3 2.7a1.6 1.6 0 0 1 2.3 2.3L6 12.6l-3 1 1-3z" />
          <path d="M9.8 4.2l2.3 2.3" />
        </svg>
      );
    case "integrations":
      return (
        <svg {...common}>
          <path d="M6 6V2.5M10 6V2.5" />
          <path d="M4.5 6h7v2.2a3.5 3.5 0 0 1-7 0z" />
          <path d="M8 11.7V14" />
        </svg>
      );
    case "updates":
      return (
        <svg {...common}>
          <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" />
          <path d="M13.5 2.5V5h-2.5" />
        </svg>
      );
    case "advanced":
      return (
        <svg {...common}>
          <path d="M2.5 5h11M2.5 11h11" />
          <circle cx="6" cy="5" r="1.7" />
          <circle cx="10.5" cy="11" r="1.7" />
        </svg>
      );
  }
}

export default function SettingsDialog() {
  const open = useAppStore((s) => s.settingsOpen);
  const target = useAppStore((s) => s.settingsTab);
  const close = useAppStore((s) => s.closeSettings);
  const [tab, setTab] = useState<SettingsTabId>(target);

  // Opening the dialog with a target (tray menu / sidebar gear) jumps to
  // that tab; a plain gear click lands on the current one.
  useEffect(() => {
    if (open) setTab(target);
  }, [open, target]);

  if (!open) return null;

  return (
    <Modal title="Settings" onClose={close} className="modal-wide">
      <div className="settings-layout">
        <nav className="settings-nav">
          {SETTINGS_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`settings-nav-item ${tab === t.id ? "active" : ""}`}
              onClick={() => setTab(t.id)}
            >
              <TabIcon id={t.id} />
              {t.label}
            </button>
          ))}
        </nav>
        <div className="settings-content">
          {tab === "account" && <AccountTab />}
          {tab === "appearance" && (
            <>
              <div className="settings-sub-title">Theme</div>
              <ThemeTab />
              <div className="settings-sub-title">Formatting</div>
              <FormattingTab />
            </>
          )}
          {tab === "integrations" && <AiTab />}
          {tab === "updates" && <UpdatesTab />}
          {tab === "advanced" && <AdvancedTab />}
        </div>
      </div>
      <div className="modal-actions settings-actions">
        <button className="btn btn-danger btn-sm" onClick={() => void exit()}>
          Exit AKI Diff Editor
        </button>
        {/* flex:1 spacer + footnote: takes exactly the space between the
            buttons, so the text only ever flows up to where Close begins.
            Empty on other tabs (still keeps the buttons at the edges). */}
        <span className="modal-footnote">
          {tab === "integrations" && (
            <>
              Used by the commit panel's <code>Generate</code> button. Bohemia
              repos send the diffs to <code>qwen-coder</code> on
              ai.bistudio.com; every other repo (RHS, unmarked) uses the
              external provider above. Keys are stored in the Windows
              Credential Manager.
            </>
          )}
        </span>
        <button className="btn btn-ghost" onClick={close}>
          Close
        </button>
      </div>
    </Modal>
  );
}

function AdvancedTab() {
  const hideToTray = useAppStore((s) => s.hideToTray);
  const setHideToTrayPref = useAppStore((s) => s.setHideToTrayPref);

  return (
    <div className="settings-body">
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
    </div>
  );
}

/** Date / time / number display formats — applies across the app's own
    timestamps and counts (git's own commit dates are not reformatable). */
function FormattingTab() {
  const formatting = useAppStore((s) => s.formatting);
  const setFormatting = useAppStore((s) => s.setFormatting);

  return (
    <div className="settings-body">
      <div className="format-row">
        <div className="format-field">
          <label className="field-label">Date format</label>
          <select
            className="field-select"
            value={formatting.date}
            onChange={(e) =>
              setFormatting({
                ...formatting,
                date: e.target.value as DateFormat,
              })
            }
          >
            {DATE_FORMATS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
        <div className="format-field">
          <label className="field-label">Time format</label>
          <select
            className="field-select"
            value={formatting.time}
            onChange={(e) =>
              setFormatting({
                ...formatting,
                time: e.target.value as TimeFormat,
              })
            }
          >
            {TIME_FORMATS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="format-row">
        <div className="format-field">
          <label className="field-label">Number format</label>
          <select
            className="field-select"
            value={formatting.number}
            onChange={(e) =>
              setFormatting({
                ...formatting,
                number: e.target.value as NumberFormat,
              })
            }
          >
            {NUMBER_FORMATS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      </div>
      <label className="settings-check">
        <input
          type="checkbox"
          checked={formatting.absoluteDates}
          onChange={(e) =>
            setFormatting({
              ...formatting,
              absoluteDates: e.target.checked,
            })
          }
        />
        <span>Prefer absolute dates over relative</span>
      </label>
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
  // the required values are valid hex, so mid-typing states don't get
  // clobbered. Mark colours are optional (empty = derived default).
  const [baseDraft, setBaseDraft] = useState(theme?.base ?? DEFAULT_THEME.base);
  const [accentDraft, setAccentDraft] = useState(theme?.accent ?? DEFAULT_THEME.accent);
  const [bohemiaDraft, setBohemiaDraft] = useState(theme?.markBohemia ?? "");
  const [rhsDraft, setRhsDraft] = useState(theme?.markRhs ?? "");

  useEffect(() => {
    setBaseDraft(theme?.base ?? DEFAULT_THEME.base);
    setAccentDraft(theme?.accent ?? DEFAULT_THEME.accent);
    setBohemiaDraft(theme?.markBohemia ?? "");
    setRhsDraft(theme?.markRhs ?? "");
  }, [theme]);

  // Tolerate a missing leading "#": "ff2200" becomes "#ff2200".
  const normalize = (v: string) =>
    /^([0-9a-fA-F]{6})$/.test(v) ? `#${v.toLowerCase()}` : v;
  const markOrUndef = (v: string) => (isValidHex(v) ? v : undefined);
  const baseAccentOk = () => isValidHex(baseDraft) && isValidHex(accentDraft);

  const apply = (
    base: string,
    accent: string,
    bohemia: string,
    rhs: string
  ) => {
    if (!isValidHex(base) || !isValidHex(accent)) return;
    const mb = markOrUndef(bohemia);
    const mr = markOrUndef(rhs);
    const vars = deriveTheme(base, accent, mb, mr);
    const root = document.documentElement;
    for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
    const t: Theme = { base, accent };
    if (mb) t.markBohemia = mb;
    if (mr) t.markRhs = mr;
    setTheme(t);
  };

  const onBase = (v: string) => {
    const n = normalize(v);
    setBaseDraft(n);
    if (isValidHex(n) && isValidHex(accentDraft)) apply(n, accentDraft, bohemiaDraft, rhsDraft);
  };
  const onAccent = (v: string) => {
    const n = normalize(v);
    setAccentDraft(n);
    if (isValidHex(baseDraft) && isValidHex(n)) apply(baseDraft, n, bohemiaDraft, rhsDraft);
  };
  const onBohemia = (v: string) => {
    const n = normalize(v);
    setBohemiaDraft(n);
    if (baseAccentOk() && isValidHex(n)) apply(baseDraft, accentDraft, n, rhsDraft);
  };
  const onRhs = (v: string) => {
    const n = normalize(v);
    setRhsDraft(n);
    if (baseAccentOk() && isValidHex(n)) apply(baseDraft, accentDraft, bohemiaDraft, n);
  };
  // Blurring a mark field with an empty/invalid value reverts it to the
  // derived default (clears the stored override).
  const onBlurMark = (which: "bohemia" | "rhs") => {
    if (!baseAccentOk()) return;
    const draft = which === "bohemia" ? bohemiaDraft : rhsDraft;
    if (isValidHex(draft)) return;
    if (which === "bohemia") setBohemiaDraft("");
    else setRhsDraft("");
    apply(
      baseDraft,
      accentDraft,
      which === "bohemia" ? "" : bohemiaDraft,
      which === "rhs" ? "" : rhsDraft
    );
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
    which: "base" | "accent" | "bohemia" | "rhs";
    x: number;
    y: number;
  } | null>(null);
  const anchorPicker =
    (which: "base" | "accent" | "bohemia" | "rhs") => (e: React.MouseEvent) => {
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      setPicker({ which, x: r.left, y: r.bottom + 6 });
    };
  const cssVar = (name: string) =>
    getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const pickerInitial = (() => {
    if (!picker) return DEFAULT_THEME.base;
    switch (picker.which) {
      case "base":
        return isValidHex(baseDraft) ? baseDraft : DEFAULT_THEME.base;
      case "accent":
        return isValidHex(accentDraft) ? accentDraft : DEFAULT_THEME.accent;
      case "bohemia":
        return isValidHex(bohemiaDraft) ? bohemiaDraft : cssVar("--mark-bohemia") || DEFAULT_THEME.accent;
      case "rhs":
        return isValidHex(rhsDraft) ? rhsDraft : cssVar("--mark-rhs") || DEFAULT_THEME.accent;
    }
  })();
  const onPick = (hex: string) => {
    if (!picker) return;
    if (picker.which === "base") onBase(hex);
    else if (picker.which === "accent") onAccent(hex);
    else if (picker.which === "bohemia") onBohemia(hex);
    else onRhs(hex);
    setPicker(null);
  };

  // A colour field: swatch (opens the picker) + hex input.
  const colorField = (
    label: string,
    which: "base" | "accent" | "bohemia" | "rhs",
    draft: string,
    onChange: (v: string) => void,
    onBlur?: () => void,
    placeholder = ""
  ) => (
    <div>
      <label className="field-label">{label}</label>
      <div className="theme-input-wrap">
        <span
          className="color-swatch"
          title="Pick a color"
          onClick={anchorPicker(which)}
          style={{ background: isValidHex(draft) ? draft : "transparent" }}
        />
        <input
          className="text-input"
          value={draft}
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          placeholder={placeholder}
        />
      </div>
    </div>
  );

  return (
    <div className="settings-body">
      <div className="theme-row">
        {colorField(
          "Base color",
          "base",
          baseDraft,
          onBase,
          () =>
            !isValidHex(baseDraft) &&
            setBaseDraft(theme?.base ?? DEFAULT_THEME.base),
          DEFAULT_THEME.base
        )}
        {colorField(
          "Accent color",
          "accent",
          accentDraft,
          onAccent,
          () =>
            !isValidHex(accentDraft) &&
            setAccentDraft(theme?.accent ?? DEFAULT_THEME.accent),
          DEFAULT_THEME.accent
        )}
      </div>
      <div className="theme-row theme-row-marks">
        {colorField("Bohemia mark", "bohemia", bohemiaDraft, onBohemia, () => onBlurMark("bohemia"), "auto")}
        {colorField("RHS mark", "rhs", rhsDraft, onRhs, () => onBlurMark("rhs"), "auto")}
      </div>
      <div className="settings-hint">
        Enter a hex value (e.g. <code>#101010</code>). Surfaces, borders and
        text are derived automatically. The mark colours tint the
        Bohemia / RHS folder badges — leave blank for the default. Applies live.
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
          onPick={onPick}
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
  const extAiProvider = useAppStore((s) => s.extAiProvider);
  const setExtAiProvider = useAppStore((s) => s.setExtAiProvider);
  const extAiBaseUrl = useAppStore((s) => s.extAiBaseUrl);
  const setExtAiBaseUrl = useAppStore((s) => s.setExtAiBaseUrl);
  const extAiModel = useAppStore((s) => s.extAiModel);
  const setExtAiModel = useAppStore((s) => s.setExtAiModel);
  const activeExtProv = extProviderById(extAiProvider);

  // Switching provider resets base URL + model to the preset's defaults
  // (the user can still edit either afterwards).
  const onExtProvider = (id: string) => {
    const p = extProviderById(id);
    setExtAiProvider(id);
    setExtAiBaseUrl(p.baseUrl);
    setExtAiModel(p.defaultModel);
  };

  // Only the set/not-set flag is ever read from the backend — the key
  // itself lives in the Windows Credential Manager, not the webview.
  const [keySet, setKeySet] = useState<boolean | null>(null);
  const [keyDraft, setKeyDraft] = useState("");
  // External (non-Bohemia) provider key — separate target, same pattern.
  const [extKeySet, setExtKeySet] = useState<boolean | null>(null);
  const [extKeyDraft, setExtKeyDraft] = useState("");
  // Jira Cloud (optional): Atlassian email + API token, for validating a
  // typed ticket and grounding Generate in what the ticket actually says.
  const [jiraSet, setJiraSet] = useState<boolean | null>(null);
  const [jiraEmail, setJiraEmail] = useState("");
  const [jiraToken, setJiraToken] = useState("");
  const [busy, setBusy] = useState(false);

  // A stored key + an empty draft → show the dot mask in the field so it
  // reads as a filled-in password rather than an empty box.
  const showMask = keySet === true && keyDraft === "";
  const showExtMask = extKeySet === true && extKeyDraft === "";

  useEffect(() => {
    ai
      .keyStatus()
      .then(setKeySet)
      .catch((e) => showToast(`Credential Manager: ${String(e)}`));
    ai
      .extKeyStatus()
      .then(setExtKeySet)
      .catch(() => setExtKeySet(false));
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

  const saveExtKey = async () => {
    if (!extKeyDraft.trim()) return;
    setBusy(true);
    try {
      await ai.extKeySet(extKeyDraft);
      setExtKeyDraft("");
      setExtKeySet(true);
      showToast("External AI key saved");
    } catch (e) {
      showToast(`Save failed: ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const clearExtKey = async () => {
    setBusy(true);
    try {
      await ai.extKeyClear();
      setExtKeySet(false);
      showToast("External AI key removed");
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
      <div className="settings-sub-title">External AI (Other Repos)</div>
      <div className="ai-row">
        <label className="field-label">Provider</label>
        <select
          className="field-select"
          value={activeExtProv.id}
          onChange={(e) => onExtProvider(e.target.value)}
        >
          {EXT_AI_PROVIDERS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </div>
      <div className="ai-row">
        <label className="field-label">
          API key
          {extKeySet !== null && (
            <span className={extKeySet ? "ai-key-state set" : "ai-key-state"}>
              {extKeySet ? " · saved" : " · not set"}
            </span>
          )}
        </label>
        <div className="ai-key-row">
          <input
            className="text-input"
            type="password"
            value={showExtMask ? KEY_MASK : extKeyDraft}
            spellCheck={false}
            placeholder="Any OpenAI-compatible key (sk-…)"
            onChange={(e) => {
              const v = e.target.value;
              setExtKeyDraft(showExtMask ? v.replace(/•/g, "") : v);
            }}
            onKeyDown={(e) => e.key === "Enter" && void saveExtKey()}
          />
          <button
            className="btn btn-sm"
            disabled={busy || !extKeyDraft.trim()}
            onClick={() => void saveExtKey()}
          >
            Save
          </button>
          <button
            className="btn btn-ghost btn-sm"
            disabled={busy || extKeySet !== true}
            onClick={() => void clearExtKey()}
          >
            Clear
          </button>
        </div>
      </div>
      <div className="ai-row">
        <label className="field-label">API base URL</label>
        <input
          className="text-input"
          value={extAiBaseUrl}
          spellCheck={false}
          placeholder={activeExtProv.baseUrl}
          onChange={(e) => setExtAiBaseUrl(e.target.value)}
        />
      </div>
      <div className="ai-row">
        <label className="field-label">Model</label>
        <input
          className="text-input"
          value={extAiModel}
          spellCheck={false}
          placeholder={activeExtProv.modelHint}
          onChange={(e) => setExtAiModel(e.target.value)}
        />
        <div className="settings-hint" style={{ marginTop: 4 }}>
          {activeExtProv.id === "ollama"
            ? "Runs on your machine — no real key needed; save any placeholder (e.g. “ollama”)."
            : `Typical: ${activeExtProv.modelHint}`}
        </div>
      </div>
      <div className="settings-sub-title">Bohemia AI (Bohemia Interactive)</div>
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
      <div className="settings-sub-title">Jira Cloud (Bohemia Interactive)</div>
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
    </div>
  );
}

function UpdatesTab() {
  const checkForUpdates = useAppStore((s) => s.checkForUpdates);
  const updateInfo = useAppStore((s) => s.updateInfo);
  const installUpdate = useAppStore((s) => s.installUpdate);
  const [version, setVersion] = useState<string>("…");
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  useEffect(() => {
    getVersion()
      .then(setVersion)
      .catch(() => setVersion("unknown"));
  }, []);

  const checkNow = async () => {
    setChecking(true);
    setResult(null);
    await checkForUpdates();
    setChecking(false);
    // `updateInfo` is set only when a NEWER release is out (and not
    // snoozed) — otherwise the current build is the latest published.
    const info = useAppStore.getState().updateInfo;
    setResult(
      info
        ? `Update available: v${info.version}`
        : "You're on the latest version"
    );
  };

  return (
    <div className="settings-body">
      <div className="ai-row">
        <label className="field-label">Current version</label>
        <div className="ai-key-row">
          <span className="update-version">v{version}</span>
          <button
            className="btn btn-sm"
            disabled={checking}
            onClick={() => void checkNow()}
          >
            {checking ? "Checking…" : "Check for updates"}
          </button>
          {updateInfo && (
            <button className="btn btn-primary btn-sm" onClick={installUpdate}>
              Install v{updateInfo.version}
            </button>
          )}
        </div>
      </div>
      {result && <div className="settings-hint update-result">{result}</div>}
      <div className="settings-hint">
        Updates come from this repo's{" "}
        <a
          className="settings-link"
          onClick={(e) => {
            e.preventDefault();
            git
              .openUrl(
                "https://github.com/AkiraSeki-Dev/Akira-Diff-Editor/releases"
              )
              .catch(() => {});
          }}
        >
          GitHub Releases
        </a>
        . The app checks automatically on launch and every 15 minutes; a
        banner appears at the top of the window when a new version is
        available.
      </div>
    </div>
  );
}
