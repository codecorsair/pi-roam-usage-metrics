import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import { homedir } from "node:os";
import { failureKind, failureLabel, initialCheck, KEY_PROVIDERS, parseCheck, type Check, type Provider } from "./health.ts";
import { detected } from "./detect.ts";
import { readDirect, type Direct } from "./direct.ts";
import { readProvider, type ExternalProvider, type ProviderIO } from "./providers.ts";
import { localCLI, claudeBridge, windows, childEnv, systemPath, probeName } from "./local-cli.ts";
import { importReading, parseReadings, type Meter } from "./model.ts";

const exec = promisify(execFile);
const providers = [
  { id: "claude", key: "ROAM_USAGE_CLAUDE_TOKEN", name: "Claude weekly", provider: "anthropic" },
  { id: "codex", key: "ROAM_USAGE_CODEX_TOKEN", name: "Codex weekly", provider: "openai-codex" },
  { id: "copilot", key: "ROAM_USAGE_COPILOT_TOKEN", name: "Copilot", provider: "github-copilot" },
  { id: "grok", key: "ROAM_USAGE_GROK_TOKEN", name: "Grok", provider: "xai" },
  { id: "gemini", key: "ROAM_USAGE_GEMINI_TOKEN", name: "Gemini", provider: "google" },
  { id: "kimi", key: "ROAM_USAGE_KIMI_TOKEN", name: "Kimi", provider: "kimi" },
  { id: "mistral", key: "ROAM_USAGE_MISTRAL_TOKEN", name: "Mistral Vibe", provider: "mistral" },
  { id: "cursor", key: "ROAM_USAGE_CURSOR_TOKEN", name: "Cursor", provider: "cursor" },
  { id: "kiro", key: "ROAM_USAGE_KIRO_TOKEN", name: "Kiro", provider: "kiro" },
  { id: "droid", key: "ROAM_USAGE_DROID_TOKEN", name: "Droid", provider: "factory" },
  { id: "opencode", key: "ROAM_USAGE_OPENCODE_TOKEN", name: "OpenCode Go", provider: "opencode-go" },
  { id: "commandcode", key: "ROAM_USAGE_COMMANDCODE_TOKEN", name: "Command Code", provider: "command-code" },
  { id: "modelstudio", key: "ROAM_USAGE_MODELSTUDIO_TOKEN", name: "Model Studio", provider: "modelstudio" },
  { id: "zai", key: "ROAM_USAGE_ZAI_TOKEN", name: "Z.AI", provider: "zai" },
  { id: "ollama", key: "ROAM_USAGE_OLLAMA_TOKEN", name: "Ollama", provider: "ollama" },
  { id: "openkodo", key: "ROAM_USAGE_OPENKODO_TOKEN", name: "OpenKodo", provider: "openkodo" },
  { id: "deeprelay", key: "ROAM_USAGE_DEEPRELAY_TOKEN", name: "DeepRelay", provider: "deeprelay" },
  { id: "openrouter", key: "ROAM_USAGE_OPENROUTER_KEY", name: "OpenRouter key", provider: "openrouter" },
] as const;
const intervals = [0, 15, 30, 60, 120];
const keyed = (id: Provider) => KEY_PROVIDERS.includes(id);
const version = "roam-usage 0.1.2";
async function atomic(file: string, data: string | Buffer, mode = 0o600) {
  const tmp = `${file}.${randomUUID()}`;
  try {
    await writeFile(tmp, data, { mode, flag: "wx" });
    await rename(tmp, file);
  } finally { await rm(tmp, { force: true }); }
}

/** Where keys saved from settings are kept. The server gives Pi Roam's vault. */
export type KeyVault = { load(): Promise<Partial<Record<Provider, string>>>; save(keys: Partial<Record<Provider, string>>): Promise<void> };

export async function installProbe(source: string, dir: string, signal?: AbortSignal) {
  const data = await readFile(source);
  const hash = createHash("sha256").update(data).digest("hex");
  if (hash !== (await readFile(`${source}.sha256`, "utf8")).trim()) throw new Error("Probe checksum mismatch");
  const binary = join(dir, probeName);
  await atomic(binary, data, 0o700);
  const options = { env: childEnv(systemPath), windowsHide: true, timeout: 4000, maxBuffer: 8192, signal };
  const result = await exec(binary, ["--version"], options);
  if (result.stdout.trim() !== version) throw new Error("Unexpected probe version");
  return binary;
}

// Optional, explicitly provisioned probe credentials. Never inspect harness or Roam credential stores.
async function credentials(dir: string): Promise<Record<string, unknown>> {
  // POSIX mode bits and O_NOFOLLOW cannot establish a private file on Windows.
  if (windows) return {};
  const file = await open(join(dir, "credentials.json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch((e: NodeJS.ErrnoException) => { if (e.code !== "ENOENT") throw e; });
  if (!file) return {};
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.mode & 0o077 || stat.size > 32768) throw new Error("Unsafe credential file");
    const data = JSON.parse(await file.readFile("utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid credential file");
    return data;
  } finally { await file.close(); }
}

function credential(config: Record<string, unknown>, key: string) {
  const previous = key.replace("ROAM_USAGE_", "USAGE_PROBE_");
  return config[key] ?? config[previous] ?? process.env[key] ?? process.env[previous];
}

export function createCollector(dir: string, binarySource: string, home = homedir(), io: ProviderIO = { fetch }) {
  const stateFile = join(dir, "collector.json");
  let minutes = 120, last = 0, health = "Starting", binary = "";
  let statuses: string[] = providers.map(() => "Not checked");
  let meters: Meter[] = [];
  let checks = providers.map(({ id }) => initialCheck(id));
  let active: Promise<void> | undefined;
  let lifetime: AbortSignal | undefined;
  // Every provider is collected unless an owner switched it off.
  const disabled = new Set<Provider>();
  const enabled = () => providers.map(({ id }) => !disabled.has(id));
  // Keys saved from settings. They are held in memory and never sent back.
  let vault: KeyVault | undefined;
  let writing: Promise<unknown> = Promise.resolve();
  let locked = false;
  let saved: Partial<Record<Provider, string>> = {};
  const hasKeys = () => providers.map(({ id }) => !!saved[id]);
  // Providers an owner added by hand, to be listed before anything is found for them.
  const added = new Set<Provider>();
  let found: boolean[] = providers.map(() => false);
  async function detect() {
    const secrets = await credentials(dir).catch(() => ({}));
    found = await Promise.all(providers.map(async ({ id, key }) => !!credential(secrets, key) || detected(id, home, io.folders)));
    return status();
  }
  const status = () => ({ minutes, enabled: enabled(), keys: hasKeys(), detected: [...found], added: providers.map(({ id }) => added.has(id)), last, health, statuses: [...statuses], checks: checks.map((c) => ({ ...c })), running: !!active });
  const save = () => atomic(stateFile, JSON.stringify({ minutes, disabled: [...disabled], added: [...added], last, meters, checks }));
  async function poll() {
    if (!binary || lifetime?.aborted) return;
    const secrets = await credentials(dir);
    const results = providers.map(({ id }) => initialCheck(id));
    const next = await Promise.all(providers.map(async ({ key, id, provider, name }, index) => {
      if (disabled.has(id)) { statuses[index] = "Off"; return; }
      const secret = credential(secrets, key) ?? saved[id];
      const external = id !== "claude" && id !== "codex" && id !== "openrouter";
      const local = !secret && !keyed(id);
      if (!secret && !local) { statuses[index] = "Not configured"; return; }
      const old = meters.find((m) => m.provider === provider);
      const check: Check = results[index]!;
      check.lastSuccess = checks[index]?.lastSuccess || (old?.kind === "plan" ? old.samples.at(-1)?.at : old?.at) || 0;
      try {
        let data, source = "Reading received";
        if (external) {
          if (secret !== undefined && typeof secret !== "string") throw new Error();
          const result = await readProvider(id as ExternalProvider, { ...io, home, cwd: dir, signal: lifetime, token: secret || undefined });
          if ("skip" in result) {
            check.kind = result.skip;
            statuses[index] = result.status;
            return old;
          }
          const { label, ...reading } = result;
          data = { version: 1, provider, kind: "plan", name: `${name} ${label}`, at: Date.now(), ...reading };
        } else if (local) {
          const result = await localCLI(home, dir, binary, id as "claude" | "codex", check, lifetime);
          const previous = checks[index];
          if (previous && check.kind === "failed" && !check.expires) {
            check.expires = previous.expires;
            check.renewBy = previous.renewBy;
          }
          if (!result.data) { statuses[index] = result.status; return old; }
          data = result.data;
          source = result.status;
        } else {
          if (typeof secret !== "string" || !/^[!-~]{1,8192}$/.test(secret)) throw new Error();
          const at = Date.now();
          const reading = await readDirect(id as Direct, { ...io, home, cwd: dir, signal: lifetime, token: secret }, at);
          data = { version: 1, provider, kind: id === "openrouter" ? "api" : "plan", name, at, ...reading };
        }
        if (data.provider !== provider || !external && data.name !== name || data.kind !== (id === "openrouter" ? "api" : "plan")) throw new Error();
        if (local && old?.kind === "plan" && data.at === old.samples.at(-1)?.at) {
          if (check.kind !== "cached") check.kind = "ok";
          statuses[index] = source;
          return old;
        }
        const meter = importReading(old && old.name === data.name ? [old] : [], data, Date.now(), `managed-${id}`)?.[0];
        if (!meter) throw new Error();
        check.kind = check.kind === "cached" ? "cached" : "ok";
        check.lastSuccess = data.at;
        statuses[index] = source;
        return meter;
      } catch (error) {
        check.kind = failureKind(error, local);
        statuses[index] = failureLabel[check.kind];
        return old;
      }
    }));
    if (lifetime?.aborted) return;
    checks = results;
    meters = next.filter((m): m is Meter => !!m);
    health = locked ? `${version} · Saved keys can’t be unlocked; enter them again` : version;
    last = Date.now();
    await save();
  }
  async function refresh() {
    if (!active) active = poll().catch(() => {
      health = "Check private collector files and permissions";
      checks = checks.map((c) => c.kind === "ok" ? { ...c, kind: "failed" } : c);
      last = Date.now();
    })
      .finally(() => { active = undefined; });
    await active;
    return status();
  }
  return {
    status, refresh, detect,
    async add(provider: Provider, on: boolean) {
      while (active) await active;
      // Removing also clears an earlier switch-off, so a later install is picked up by itself.
      disabled.delete(provider);
      if (on) added.add(provider);
      else added.delete(provider);
      await save();
      await refresh();
      return detect();
    },
    async setKey(provider: Provider, value: string) {
      if (!keyed(provider) || value && !/^[!-~]{8,4096}$/.test(value)) throw new Error("Invalid key");
      while (active) await active;
      const store = writing.then(async () => {
        if (!vault) throw new Error("The vault is not ready yet");
        const next = { ...saved };
        if (value) next[provider] = value;
        else delete next[provider];
        await vault.save(next);
        saved = next;
        locked = false;
      });
      writing = store.catch(() => {});
      await store;
      const index = providers.findIndex(({ id }) => id === provider);
      // A different key may be a different account: start its history again.
      meters = meters.filter((m) => m.provider !== providers[index]!.provider);
      checks = checks.map((c) => c.provider === provider ? initialCheck(provider) : c);
      statuses[index] = value ? "Not checked" : "Not configured";
      await save();
      return value ? refresh() : status();
    },
    async toggle(provider: Provider, on: boolean) {
      while (active) await active;
      const index = providers.findIndex(({ id }) => id === provider);
      if (on) disabled.delete(provider);
      else {
        disabled.add(provider);
        meters = meters.filter((m) => m.provider !== providers[index]!.provider);
        checks = checks.map((c) => c.provider === provider ? initialCheck(provider) : c);
      }
      statuses[index] = on ? "Not checked" : "Off";
      await save();
      return on ? refresh() : status();
    },
    readings: () => meters.filter((m) => m.kind === "api" || m.resets > Date.now()),
    async configure(value: number) {
      if (!intervals.includes(value)) throw new Error("Invalid interval");
      await active;
      minutes = value;
      await save();
      return status();
    },
    async start(signal?: AbortSignal, keys?: KeyVault) {
      lifetime = signal;
      vault = keys;
      try {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const stored = await readFile(stateFile, "utf8").catch((e: NodeJS.ErrnoException) => { if (e.code !== "ENOENT") throw e; });
        if (stored) {
          const data = JSON.parse(stored);
          if (intervals.includes(data.minutes)) minutes = data.minutes;
          meters = parseReadings(data.meters) ?? [];
          checks = providers.map(({ id }, index) => parseCheck(data.checks?.[index], id));
          statuses = providers.map(({ provider }) => meters.some((m) => m.provider === provider) ? "Last reading saved" : "Not checked");
          for (const { id } of providers) {
            if (Array.isArray(data.disabled) && data.disabled.includes(id)) disabled.add(id);
            if (Array.isArray(data.added) && data.added.includes(id)) added.add(id);
          }
          // State from before the toggles checks again now rather than after the interval.
          if (Array.isArray(data.disabled) && Number.isSafeInteger(data.last) && data.last <= Date.now()) last = data.last;
        }
        // A vault that can't be opened leaves signed-in clients working; only saved keys are lost until re-entered.
        try { saved = await vault?.load() ?? {}; } catch { signal?.throwIfAborted(); locked = true; }
        await detect();
        binary = await installProbe(binarySource, dir, signal);
        if (!windows) {
          const bridge = join(dir, "claude-statusline");
          await atomic(bridge, claudeBridge, 0o700);
          const command = "'" + bridge.replaceAll("'", "'\\''") + "'";
          await atomic(join(dir, "claude-usage.json"), JSON.stringify({ statusLine: { type: "command", command } }));
        }
        health = version;
        if (locked) health = `${version} · Saved keys can’t be unlocked; enter them again`;
        const available = await credentials(dir).catch(() => undefined);
        if (!available) health = "Check private collector files and permissions";
        else statuses = providers.map(({ id, key }, i) => {
          if (disabled.has(id) || (keyed(id) && !credential(available, key) && !saved[id])) {
            checks[i] = initialCheck(id);
            return disabled.has(id) ? "Off" : "Not configured";
          }
          const kind = checks[i]!.kind;
          if (kind in failureLabel) return failureLabel[kind as keyof typeof failureLabel];
          return statuses[i] === "Not checked" ? "Configured" : statuses[i]!;
        });
      } catch { health = "Collector unavailable · check platform and files"; return; }
      while (!signal?.aborted) {
        if (minutes && (!last || Date.now() - last >= minutes * 60_000)) await refresh();
        await wait(60_000, undefined, { signal, ref: false }).catch(() => {});
      }
    },
  };
}
