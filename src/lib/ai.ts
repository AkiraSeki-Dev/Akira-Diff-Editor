import { invoke } from "@tauri-apps/api/core";

export interface FileDiff {
  path: string;
  diff: string;
}

/**
 * Resolve the raw ticket input to a full URL. Full URLs pass through
 * untouched; plain ids (A4-123) go to the A4 Jira Cloud project.
 */
export function ticketUrl(raw: string): string {
  const v = raw.trim();
  if (!v) return "";
  if (/^https?:\/\//i.test(v)) return v;
  const t = v.toUpperCase();
  return /^[A-Z][A-Z0-9]*-\d+$/.test(t)
    ? `https://jiracloud-bistudio.atlassian.net/browse/${t}`
    : "";
}

/**
 * The ticket field accepts several tickets, space- or comma-separated
 * (multiple prefabs → multiple tickets). Returns the resolved URLs,
 * deduped, in input order.
 */
export function ticketUrls(raw: string): string[] {
  const out: string[] = [];
  for (const tok of raw.split(/[\s,]+/).filter(Boolean)) {
    const u = ticketUrl(tok);
    if (u && !out.includes(u)) out.push(u);
  }
  return out;
}

/**
 * External (non-Bohemia) AI providers. Each preset carries the request
 * shape the backend needs (`api`), a default base URL that gets filled in
 * when the user switches providers, and a default model. Model stays a
 * free-text field so any model name the provider offers works;
 * `modelHint` suggests the usual suspects in the placeholder.
 */
export type ExtApi = "openai" | "anthropic" | "google";

export interface ExtAiProvider {
  id: string;
  label: string;
  api: ExtApi;
  baseUrl: string;
  defaultModel: string;
  modelHint: string;
}

export const EXT_AI_PROVIDERS: ExtAiProvider[] = [
  {
    id: "openai",
    label: "OpenAI",
    api: "openai",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    modelHint: "gpt-4o-mini · gpt-4o · gpt-4.1",
  },
  {
    id: "anthropic",
    label: "Anthropic (Claude)",
    api: "anthropic",
    baseUrl: "https://api.anthropic.com",
    defaultModel: "claude-sonnet-4-5",
    modelHint: "claude-sonnet-4-5 · claude-haiku-4-5",
  },
  {
    id: "google",
    label: "Google Gemini",
    api: "google",
    baseUrl: "https://generativelanguage.googleapis.com",
    defaultModel: "gemini-2.5-flash",
    modelHint: "gemini-2.5-flash · gemini-2.5-pro",
  },
  {
    id: "mistral",
    label: "Mistral",
    api: "openai",
    baseUrl: "https://api.mistral.ai",
    defaultModel: "mistral-small-latest",
    modelHint: "mistral-small-latest · mistral-large-latest",
  },
  {
    id: "groq",
    label: "Groq",
    api: "openai",
    baseUrl: "https://api.groq.com/openai",
    defaultModel: "llama-3.3-70b-versatile",
    modelHint: "llama-3.3-70b-versatile · llama-3.1-8b-instant",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    api: "openai",
    baseUrl: "https://api.deepseek.com",
    defaultModel: "deepseek-chat",
    modelHint: "deepseek-chat · deepseek-reasoner",
  },
  {
    id: "xai",
    label: "xAI (Grok)",
    api: "openai",
    baseUrl: "https://api.x.ai/v1",
    defaultModel: "grok-4",
    modelHint: "grok-4 · grok-4-fast · grok-3-mini",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    api: "openai",
    baseUrl: "https://openrouter.ai/api",
    defaultModel: "openai/gpt-4o-mini",
    modelHint: "any catalogue id, e.g. openai/gpt-4o-mini, anthropic/claude-3.5-haiku",
  },
  {
    id: "ollama",
    label: "Ollama (local)",
    api: "openai",
    baseUrl: "http://localhost:11434/v1",
    defaultModel: "llama3.1",
    modelHint: "any local model, e.g. llama3.1, qwen2.5-coder",
  },
  {
    id: "custom",
    label: "Custom (OpenAI-compatible)",
    api: "openai",
    baseUrl: "https://",
    defaultModel: "",
    modelHint: "any model name your endpoint serves",
  },
];

export function extAiProvider(id: string): ExtAiProvider {
  return EXT_AI_PROVIDERS.find((p) => p.id === id) ?? EXT_AI_PROVIDERS[0];
}

/**
 * ai.bistudio.com integration for commit-message generation.
 * The API key lives in the Windows Credential Manager (the webview only
 * ever sees a set/not-set flag); the base URL is a plain setting.
 * `generate` asks `qwen-coder` for a one-line message in the game's
 * convention: `Prefix: Category - Main name description <ticket URL>`.
 */
/**
 * `provider` picks the stored key: "bi" = ai.bistudio.com (Bohemia repos,
 * model pinned to qwen-coder) or "external" = the user's own provider
 * (baseUrl + model from settings). `api` is the request shape for the
 * external one (OpenAI-compatible / Anthropic / Gemini). `generic`
 * switches the prompt to the provider-agnostic flavour for unmarked repos.
 */
export const ai = {
  keyStatus: () => invoke<boolean>("ai_key_status"),
  keySet: (key: string) => invoke<void>("ai_key_set", { key }),
  keyClear: () => invoke<void>("ai_key_clear"),
  extKeyStatus: () => invoke<boolean>("ext_ai_key_status"),
  extKeySet: (key: string) => invoke<void>("ext_ai_key_set", { key }),
  extKeyClear: () => invoke<void>("ext_ai_key_clear"),
  diffFiles: (kind: string, repo: string, paths: string[]) =>
    invoke<FileDiff[]>("diff_files", { kind, repo, paths }),
  generate: (
    provider: "bi" | "external",
    api: ExtApi,
    baseUrl: string,
    model: string,
    rhs: boolean,
    generic: boolean,
    ticket: string,
    files: FileDiff[],
    issueSummary = "",
    issueDescription = ""
  ) =>
    invoke<string>("ai_generate_commit_message", {
      provider,
      api,
      baseUrl,
      model,
      rhs,
      generic,
      ticket,
      files,
      issueSummary,
      issueDescription,
    }),
};
