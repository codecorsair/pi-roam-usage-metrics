import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import { homedir } from "node:os";
import { failureKind, failureLabel, initialCheck, parseCheck, type Check } from "./health.ts";
import { localCLI, claudeBridge, windows, childEnv, systemPath, probeName } from "./local-cli.ts";
import { importReading, parseMeters, type Meter } from "./model.ts";

const exec = promisify(execFile);
const providers = [
  { id: "claude", key: "ROAM_USAGE_CLAUDE_TOKEN", name: "Claude weekly", provider: "anthropic" },
  { id: "codex", key: "ROAM_USAGE_CODEX_TOKEN", name: "Codex weekly", provider: "openai-codex" },
  { id: "openrouter", key: "ROAM_USAGE_OPENROUTER_KEY", name: "OpenRouter key", provider: "openrouter" },
] as const;
const intervals = [0, 15, 30, 60, 120];
const version = "roam-usage 0.1.0";
async function atomic(file: string, data: string | Buffer, mode = 0o600) {
  const tmp = `${file}.${randomUUID()}`;
  try {
    await writeFile(tmp, data, { mode, flag: "wx" });
    await rename(tmp, file);
  } finally { await rm(tmp, { force: true }); }
}

export async function installProbe(source: string, dir: string, signal?: AbortSignal) {
  const data = await readFile(source);
  const hash = createHash("sha256").update(data).digest("hex");
  if (hash !== (await readFile(`${source}.sha256`, "utf8")).trim()) throw new Error("Probe checksum mismatch");
  const binary = join(dir, probeName);
  await atomic(binary, data, 0o700);
  const options = { env: childEnv(systemPath), windowsHide: true, timeout: 4000, maxBuffer: 8192, signal };
  const result = await exec(binary, ["--version"], options);
  if (result.stdout.trim() !== version) throw new Error("Unexpected probe version");
  await exec(windows ? join(systemPath, "curl.exe") : "curl", ["--disable", "--version"], options);
  return binary;
}

// Optional, explicitly provisioned probe credentials. Never inspect harness or Roam credential stores.
async function credentials(dir: string): Promise<Record<string, unknown>> {
  // POSIX mode bits and O_NOFOLLOW cannot establish a private file on Windows.
  if (windows) return {
    USE_CODEX_CLI: process.env.ROAM_USAGE_USE_CODEX_CLI === "1",
    USE_CLAUDE_CLI: process.env.ROAM_USAGE_USE_CLAUDE_CLI === "1",
  };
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

export function createCollector(dir: string, binarySource: string, curlPath = systemPath, home = homedir()) {
  const stateFile = join(dir, "collector.json");
  let minutes = 120, last = 0, health = "Starting", binary = "";
  let statuses: string[] = providers.map(() => "Not checked");
  let meters: Meter[] = [];
  let checks = providers.map(({ id }) => initialCheck(id));
  let active: Promise<void> | undefined;
  let lifetime: AbortSignal | undefined;
  const status = () => ({ minutes, last, health, statuses: [...statuses], checks: checks.map((c) => ({ ...c })), running: !!active });
  const save = () => atomic(stateFile, JSON.stringify({ minutes, last, meters, checks }));
  async function poll() {
    if (!binary || lifetime?.aborted) return;
    const secrets = await credentials(dir);
    const results = providers.map(({ id }) => initialCheck(id));
    const next = await Promise.all(providers.map(async ({ key, id, provider, name }, index) => {
      const secret = credential(secrets, key);
      const local = !secret && id !== "openrouter" && secrets[`USE_${id.toUpperCase()}_CLI`] === true;
      if (!secret && !local) { statuses[index] = "Not configured"; return; }
      const old = meters.find((m) => m.provider === provider);
      const check: Check = results[index]!;
      check.lastSuccess = checks[index]?.lastSuccess || (old?.kind === "plan" ? old.samples.at(-1)?.at : old?.at) || 0;
      try {
        let data, source = "Reading received";
        if (local) {
          const result = await localCLI(home, dir, binary, id, check, lifetime);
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
          const variable = id === "openrouter" ? "OPENROUTER_API_KEY" : key;
          const { stdout } = await exec(binary, [id, name], { windowsHide: true, env: { ...childEnv(curlPath), [variable]: secret },
            timeout: 20_000, signal: lifetime, maxBuffer: 4096 });
          data = JSON.parse(stdout);
        }
        if (data.provider !== provider || data.name !== name || data.kind !== (id === "openrouter" ? "api" : "plan")) throw new Error();
        if (local && old?.kind === "plan" && data.at === old.samples.at(-1)?.at) {
          if (check.kind !== "cached") check.kind = "ok";
          statuses[index] = source;
          return old;
        }
        const meter = importReading(old ? [old] : [], data, Date.now(), `managed-${id}`)?.[0];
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
    health = version;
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
    status, refresh,
    readings: () => meters.filter((m) => m.kind === "api" || m.resets > Date.now()),
    async configure(value: number) {
      if (!intervals.includes(value)) throw new Error("Invalid interval");
      await active;
      minutes = value;
      await save();
      return status();
    },
    async start(signal?: AbortSignal) {
      lifetime = signal;
      try {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const stored = await readFile(stateFile, "utf8").catch((e: NodeJS.ErrnoException) => { if (e.code !== "ENOENT") throw e; });
        if (stored) {
          const data = JSON.parse(stored);
          if (intervals.includes(data.minutes)) minutes = data.minutes;
          meters = parseMeters(data.meters) ?? [];
          checks = providers.map(({ id }, index) => parseCheck(data.checks?.[index], id));
          statuses = providers.map(({ provider }) => meters.some((m) => m.provider === provider) ? "Last reading saved" : "Not checked");
          if (Number.isSafeInteger(data.last) && data.last <= Date.now()) last = data.last;
        }
        binary = await installProbe(binarySource, dir, signal);
        if (!windows) {
          const bridge = join(dir, "claude-statusline");
          await atomic(bridge, claudeBridge, 0o700);
          const command = "'" + bridge.replaceAll("'", "'\\''") + "'";
          await atomic(join(dir, "claude-usage.json"), JSON.stringify({ statusLine: { type: "command", command } }));
        }
        health = version;
        const available = await credentials(dir).catch(() => undefined);
        if (!available) health = "Check private collector files and permissions";
        else statuses = providers.map(({ id, key }, i) => {
          const local = !credential(available, key) && id !== "openrouter" && available[`USE_${id.toUpperCase()}_CLI`] === true;
          if (!local && !credential(available, key)) {
            checks[i] = initialCheck(id);
            return "Not configured";
          }
          const kind = checks[i]!.kind;
          if (kind in failureLabel) return failureLabel[kind as keyof typeof failureLabel];
          return statuses[i] === "Not checked" ? "Configured" : statuses[i]!;
        });
      } catch { health = "Collector unavailable · check platform, files and curl"; return; }
      while (!signal?.aborted) {
        if (minutes && (!last || Date.now() - last >= minutes * 60_000)) await refresh();
        await wait(60_000, undefined, { signal, ref: false }).catch(() => {});
      }
    },
  };
}
