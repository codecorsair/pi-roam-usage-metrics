import { DAY } from "./model.ts";

export const PROVIDERS = ["claude", "codex", "copilot", "grok", "gemini", "kimi", "mistral",
  "cursor", "kiro", "droid", "opencode", "commandcode", "modelstudio", "zai", "ollama", "openkodo", "deeprelay", "openrouter"] as const;
export const HEALTH = ["unknown", "ok", "login", "credentials", "network", "limited", "failed", "missing", "cached"] as const;
export type Provider = typeof PROVIDERS[number];
export type Check = { provider: Provider; kind: typeof HEALTH[number]; expires: number; renewBy: number; lastSuccess: number };
export const names = { claude: "Claude", codex: "Codex", copilot: "GitHub Copilot", grok: "Grok", gemini: "Gemini", kimi: "Kimi", mistral: "Mistral",
  cursor: "Cursor", kiro: "Kiro", droid: "Droid (Factory)", opencode: "OpenCode Go", commandcode: "Command Code",
  modelstudio: "Alibaba Model Studio", zai: "Z.AI", ollama: "Ollama Cloud", openkodo: "OpenKodo", deeprelay: "DeepRelay", openrouter: "OpenRouter" };
/** Providers that have no client sign-in to read, only a key saved in settings. */
export const KEY_PROVIDERS: readonly Provider[] = ["zai", "ollama", "openkodo", "deeprelay", "openrouter"];
export const signIn: Partial<Record<Provider, string>> = { claude: "claude auth login --claudeai", codex: "codex login", copilot: "gh auth login --web",
  grok: "grok login", gemini: "agy", kimi: "kimi", mistral: "vibe --setup",
  cursor: "cursor-agent login", kiro: "kiro-cli login", droid: "droid", opencode: "opencode auth login", commandcode: "commandcode",
  modelstudio: "bl auth login --console" };
export const initialCheck = (provider: Provider): Check => ({ provider, kind: "unknown", expires: 0, renewBy: 0, lastSuccess: 0 });
export function parseCheck(value: unknown, provider: Provider): Check {
  const item = value as Check | undefined;
  if (item?.provider !== provider || !HEALTH.includes(item.kind) ||
      ![item.expires, item.renewBy, item.lastSuccess].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 253402300799999)) return initialCheck(provider);
  return { provider, kind: item.kind, expires: item.expires, renewBy: item.renewBy, lastSuccess: item.lastSuccess };
}

export function authNotice(check: Check, now: number) {
  if (check.kind === "credentials") return "Update credentials";
  if (check.kind === "login" || (check.expires && check.expires <= now)) return "Sign in again";
  const by = check.renewBy || check.expires;
  if (by && by <= now + DAY) {
    if (by <= now) return "Renew sign-in now";
    const day = new Date(by).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
    return `Renew sign-in before ${day}`;
  }
}
export function isStale(check: Check, now: number) {
  return !!check.lastSuccess && (check.kind !== "ok" || (!!check.expires && check.expires <= now) || now - check.lastSuccess > 2 * DAY);
}
export function failureKind(error: unknown, cli: boolean): keyof typeof failureLabel {
  const code = (error as { code?: unknown } | undefined)?.code;
  if (code === 3) return cli ? "login" : "credentials";
  if (code === 4) return "limited";
  if (code === 5) return "network";
  return "failed";
}
export const failureLabel = {
  login: "Sign-in required", credentials: "Check provider credentials", network: "Network unavailable",
  limited: "Rate limited · retry later", failed: "Failed · check access or network", missing: "CLI not installed",
};
