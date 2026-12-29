import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { type FileHandle, lstat, open, opendir, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, parse, relative, resolve } from "node:path";
import type { Source } from "./sources.ts";
import { track, type Range, type Counts } from "./model.ts";

// Windows has no O_NOFOLLOW. For ordinary log and archive reads, reject links
// before opening and verify file identity afterwards. Never use this for credentials.
export async function openRegular(path: string) {
  if (process.platform !== "win32") return open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const before = await lstat(path, { bigint: true });
  if (!before.isFile()) throw new Error("Expected a regular file");
  const file = await open(path, "r");
  try {
    const after = await file.stat({ bigint: true });
    if (!after.isFile() || before.dev !== after.dev || before.ino !== after.ino) throw new Error("File changed");
    return file;
  } catch (error) { await file.close(); throw error; }
}

export function expandHome(home: string, path: string) {
  return path.startsWith("~/") || (process.platform === "win32" && path.startsWith("~\\"))
    ? resolve(home, path.slice(2)) : path;
}

export async function directory(home: string, path: string) {
  const candidate = expandHome(home, path);
  if (!isAbsolute(candidate) || candidate.includes("\0") ||
      (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(candidate))) return { status: "invalid" } as const;
  try {
    const root = await realpath(candidate);
    const user = await realpath(home).catch(() => home);
    if (root === parse(root).root || !relative(user, root) || !(await stat(root)).isDirectory()) return { status: "invalid" } as const;
    const handle = await opendir(root);
    await handle.close();
    return { status: "ok", root } as const;
  } catch (error) {
    return { status: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unreadable" } as const;
  }
}
export async function checkSource(home: string, path: string) {
  const { status } = await directory(home, path);
  return { status };
}

const text = (s: unknown) => typeof s === "string" ? s.slice(0, 256) : "";
const tokens = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n < 1e12 ? n : 0;
const amount = (n: unknown) => typeof n === "number" && n >= 0 && n < 1e9 ? n : 0;
const object = (v: unknown): Record<string, unknown> => v && typeof v === "object" ? v as Record<string, unknown> : {};

/** Each file has its own context. Only return usage fields, never content or tool arguments. */
function reader(harness: Source["harness"]) {
  let cwd = "", currentModel = "", session = "", previous = "";
  return (value: unknown) => {
    const row = object(value);
    const message = object(row.message);
    const payload = object(row.payload);
    const event = object(payload.event ?? row.event);
    const time = row.timestamp ?? message.timestamp ?? row.created_at ?? row.recorded_at ?? event.timestamp;
    const at = typeof time === "number" ? time : Date.parse(text(time));
    let provider: string, model: string, key = "", counts: Counts;
    if (row.type === "usage-export-v1" && row.harness === harness) {
      const u = object(row.counts);
      counts = { input: tokens(u.input), output: tokens(u.output), cacheRead: tokens(u.cacheRead), cacheWrite: tokens(u.cacheWrite), total: tokens(u.total), cost: amount(u.cost) };
      provider = text(row.provider); model = text(row.model); key = text(row.key); cwd = text(row.project);
    } else if (harness === "Meta Muse Code") {
      if (event.kind !== "model_completed") return;
      const u = object(event.usage);
      const prompt = tokens(u.input_tokens ?? u.prompt_tokens);
      const cacheRead = Math.min(prompt, tokens(u.cache_read_tokens ?? u.cached_input_tokens ?? u.cached_tokens));
      const cacheWrite = tokens(u.cache_write_tokens), output = tokens(u.output_tokens ?? u.completion_tokens);
      if (text(event.response_id)) key = `muse:${text(event.response_id)}`;
      provider = "meta"; model = text(event.model) || "Muse";
      counts = { input: prompt - cacheRead, output, cacheRead, cacheWrite, total: tokens(u.total_tokens) || prompt + output + cacheWrite, cost: 0 };
    } else if (harness === "Google Antigravity CLI") {
      if (row.type !== "PLANNER_RESPONSE") return;
      const input = tokens(row.input_tokens), output = tokens(row.output_tokens), cacheRead = tokens(row.cache_read_tokens);
      provider = "google-antigravity"; model = text(row.model) || "Antigravity";
      counts = { input, output, cacheRead, cacheWrite: 0, total: input + output + cacheRead, cost: 0 };
    } else if (harness === "Google Gemini CLI") {
      if (Array.isArray(row.directories)) cwd = text(row.directories[0]);
      if (row.type !== "gemini") return;
      const u = object(row.tokens);
      const prompt = tokens(u.input) + tokens(u.tool), cacheRead = Math.min(prompt, tokens(u.cached));
      const output = tokens(u.output) + tokens(u.thoughts);
      if (text(row.id)) key = `gemini:${text(row.id)}`;
      provider = "google"; model = text(row.model) || "Gemini";
      counts = { input: prompt - cacheRead, output, cacheRead, cacheWrite: 0, total: tokens(u.total) || prompt + output, cost: 0 };
    } else if (harness === "Codex") {
      if (row.type === "session_meta") { cwd = text(payload.cwd); session = text(payload.id); return; }
      if (row.type === "turn_context") { currentModel = text(payload.model); cwd = text(payload.cwd) || cwd; return; }
      if (row.type !== "event_msg" || payload.type !== "token_count") return;
      const info = object(payload.info);
      const u = object(info.last_token_usage);
      const cumulative = tokens(object(info.total_token_usage).total_tokens);
      if (cumulative && previous === String(cumulative)) return;
      previous = String(cumulative);
      const prompt = tokens(u.input_tokens), cacheRead = Math.min(prompt, tokens(u.cached_input_tokens));
      const output = tokens(u.output_tokens);
      if (session && cumulative) key = `codex:${session}:${cumulative}`;
      provider = "openai"; model = currentModel || "Codex";
      counts = { input: prompt - cacheRead, cacheRead, cacheWrite: 0, output, total: tokens(u.total_tokens) || prompt + output, cost: 0 };
    } else if (harness === "Claude Code") {
      cwd = text(row.cwd) || cwd;
      if (row.type !== "assistant") return;
      const u = object(message.usage);
      const input = tokens(u.input_tokens), output = tokens(u.output_tokens);
      const cacheRead = tokens(u.cache_read_input_tokens), cacheWrite = tokens(u.cache_creation_input_tokens);
      if (text(message.id)) key = `claude:${text(message.id)}:${text(row.requestId)}`;
      provider = "anthropic"; model = text(message.model) || "Claude";
      counts = { input, output, cacheRead, cacheWrite, total: input + output + cacheRead + cacheWrite, cost: amount(row.costUSD) };
    } else {
      if (row.type === "session") { cwd = text(row.cwd); session = text(row.id); return; }
      if (row.type !== "message" || message.role !== "assistant") return;
      const u = object(message.usage);
      const input = tokens(u.input), output = tokens(u.output), cacheRead = tokens(u.cacheRead), cacheWrite = tokens(u.cacheWrite);
      if (text(message.responseId)) key = `response:${text(message.responseId)}`;
      else if (session && text(row.id)) key = `pi:${session}:${text(row.id)}`;
      provider = text(message.provider) || harness; model = text(message.model) || "Unknown";
      counts = { input, output, cacheRead, cacheWrite, total: tokens(u.totalTokens) || input + output + cacheRead + cacheWrite, cost: amount(object(u.cost).total) };
    }
    if (!counts.total || !Number.isFinite(at) || at < 0) return;
    if (key && row.type !== "usage-export-v1") key = createHash("sha256").update(key).digest("hex");
    return { counts, at, key, provider, model, cwd };
  };
}

// JSONL only splits at LF. Node readLines also splits on legal Unicode separators inside JSON strings.
async function* jsonLines(handle: FileHandle, size: number, signal?: AbortSignal) {
  let pending = "";
  const stream = handle.createReadStream({ autoClose: false, end: size - 1, encoding: "utf8", signal });
  for await (const chunk of stream) {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop() ?? "";
    yield* lines;
  }
  if (pending) yield pending;
}

type Usage = NonNullable<ReturnType<ReturnType<typeof reader>>>;
export async function visitLogs(home: string, sources: Source[], now: number, visit: (harness: Source["harness"], usage: Usage) => boolean, signal?: AbortSignal, maxBytes = 256 * 1024 ** 2) {
  const seen = new Set<string>(), visited = new Set<string>();
  let files = 0, skipped = 0, bytes = 0, entries = 0, limited = false;
  async function walk(path: string, harness: Source["harness"], depth: number) {
    if (depth > 10) { skipped++; return; }
    if (visited.has(path)) return;
    visited.add(path);
    for await (const item of await opendir(path)) {
      signal?.throwIfAborted();
      if (limited || ++entries > 100000) { limited = true; return; }
      const file = join(path, item.name);
      const agy = harness === "Google Antigravity CLI";
      const gemini = harness === "Google Gemini CLI";
      if (item.isSymbolicLink() || item.name === "node_modules") continue;
      if (item.name.startsWith(".") && !(agy && item.name === ".system_generated")) continue;
      try {
        if (item.isDirectory()) { await walk(file, harness, depth + 1); continue; }
        const legacy = gemini && /^session-.*\.json$/.test(item.name);
        if (!item.isFile() || (!legacy && !item.name.endsWith(".jsonl"))) continue;
        if (agy && !["usage.jsonl", "transcript.jsonl"].includes(item.name)) continue;
        if (harness === "Meta Muse Code" && !["usage.jsonl", "session.jsonl"].includes(item.name)) continue;
        const handle = await openRegular(file);
        try {
          const stat = await handle.stat();
          if (!stat.isFile() || stat.size > 128 * 1024 ** 2) { skipped++; continue; }
          if ((bytes += stat.size) > maxBytes) { limited = true; return; }
          if (!stat.size) continue;
          const read = reader(harness);
          let matched = false, broken = false;
          const lines = legacy ? [await handle.readFile("utf8")] : jsonLines(handle, stat.size, signal);
          for await (const line of lines) {
            if (line.length > 16_000_000) { broken = true; continue; }
            if (!line.trim()) continue;
            let record;
            try { record = object(JSON.parse(line)); } catch { broken = true; continue; }
            const rows = legacy && Array.isArray(record.messages) ? [record, ...record.messages] : [record];
            for (const row of rows) {
              const usage = read(row);
              if (!usage || usage.at > now || (usage.key && seen.has(usage.key))) continue;
              if (seen.size >= 500000) { limited = true; return; }
              if (usage.key) seen.add(usage.key);
              if (!visit(harness, usage)) { limited = true; return; }
              matched = true;
            }
          }
          if (matched) files++;
          if (broken) skipped++;
        } finally { await handle.close(); }
      } catch { signal?.throwIfAborted(); skipped++; }
    }
  }
  for (const source of sources) {
    const found = await directory(home, source.path);
    if (found.status !== "ok") { skipped++; continue; }
    try { await walk(found.root, source.harness, 0); } catch { signal?.throwIfAborted(); skipped++; }
  }
  return { files, skipped, limited };
}

export async function scanLogs(home: string, sources: Source[], now: number, range: Range, signal?: AbortSignal, hideNames = false) {
  const projects = new Map<string, { project: { id: string; name: string }; tracker: ReturnType<typeof track> }>();
  const stats = await visitLogs(home, sources, now, (harness, usage) => {
    const id = `${harness}:${usage.cwd}`;
    if (!projects.has(id) && projects.size >= 1000) return false;
    const name = basename(usage.cwd.replaceAll("\\", "/")) || "No project";
    // A positional ID changes when another directory is inserted or the traversal order changes.
    const group = projects.get(id) ?? { project: {
      id: `logs-${createHash("sha256").update(id).digest("hex")}`, name: hideNames ? "" : `${name} · ${harness}`,
    }, tracker: track(range, now) };
    group.tracker.record(usage.at, usage.counts, usage.provider, usage.model);
    projects.set(id, group);
    return true;
  }, signal);
  return { ...stats, items: [...projects.values()].map(({ project, tracker }) => ({ project, report: tracker.report() })) };
}
