import { constants } from "node:fs";
import { open, opendir, lstat } from "node:fs/promises";
import { join } from "node:path";
import { directory } from "./logs.ts";
import { DAY, type Plan, updatePlan } from "./model.ts";
import type { Source } from "./sources.ts";

const fields = (v: unknown): Record<string, unknown> => v && typeof v === "object" ? v as Record<string, unknown> : {};
type Reading = { at: number; percent: number; resets: number };

// Only explicit, account-wide weekly windows. Never infer a percentage from billable token counts.
export function weeklyReading(harness: Source["harness"], value: unknown, now: number): Reading | undefined {
  if (harness !== "Codex" && harness !== "Claude Code") return;
  const row = fields(value);
  const at = typeof row.timestamp === "string" ? Date.parse(row.timestamp) : row.timestamp;
  if (typeof at !== "number" || !Number.isSafeInteger(at) || at > now || at <= now - 7 * DAY) return;
  let resets: unknown, percent: unknown;
  if (row.type === "quota-export-v1" && row.harness === harness) {
    resets = row.resets;
    percent = row.percent;
  } else if (harness === "Codex" && row.type === "event_msg") {
    const payload = fields(row.payload);
    const limits = fields(payload.rate_limits);
    if (payload.type !== "token_count" || (limits.limit_id != null && limits.limit_id !== "codex")) return;
    const week = [fields(limits.primary), fields(limits.secondary)].find((w) => w.window_minutes === 10080);
    if (!week || typeof week.resets_at !== "number") return;
    resets = week.resets_at * 1000;
    percent = week.used_percent;
  } else if (harness === "Claude Code" && row.type === "rate_limit_event") {
    const info = fields(row.rate_limit_info);
    if (info.rateLimitType !== "seven_day" || typeof info.utilization !== "number" || typeof info.resetsAt !== "number") return;
    resets = info.resetsAt * 1000;
    percent = info.utilization * 100;
  }
  if (typeof resets !== "number" || !Number.isSafeInteger(resets) || resets <= now || resets > at + 7 * DAY + 60_000 ||
      typeof percent !== "number" || !Number.isFinite(percent) || percent < 0 || percent > 100) return;
  return { at, resets, percent };
}

// Read only recent file tails; a sidebar refresh must not parse multi-GB histories.
export async function passivePlans(home: string, sources: Source[], now: number, signal?: AbortSignal) {
  const plans: Plan[] = [];
  let partial = false;
  const seen = new Set<string>();
  for (const [index, { harness, path }] of sources.entries()) {
    if (harness !== "Codex" && harness !== "Claude Code") continue;
    const source = await directory(home, path);
    if (source.status !== "ok") { partial = true; continue; }
    if (seen.has(source.root)) continue;
    seen.add(source.root);
    const files: { path: string; at: number }[] = [];
    let entries = 0;
    async function walk(root: string, depth: number) {
      if (depth > 8) { partial = true; return; }
      for await (const entry of await opendir(root)) {
        signal?.throwIfAborted();
        if (++entries > 5000) { partial = true; return; }
        if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.isSymbolicLink()) continue;
        const path = join(root, entry.name);
        try {
          if (entry.isDirectory()) await walk(path, depth + 1);
          else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
            const stat = await lstat(path);
            if (stat.isFile() && stat.mtimeMs >= now - 7 * DAY) files.push({ path, at: stat.mtimeMs });
          }
        } catch { signal?.throwIfAborted(); partial = true; }
      }
    }
    try { await walk(source.root, 0); } catch { signal?.throwIfAborted(); partial = true; continue; }
    const readings: Reading[] = [];
    let remaining = 8 * 1024 * 1024;
    for (const file of files.sort((a, b) => b.at - a.at).slice(0, 32)) {
      signal?.throwIfAborted();
      if (!remaining) break;
      try {
        const handle = await open(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const stat = await handle.stat();
          if (!stat.isFile()) continue;
          const size = Math.min(stat.size, remaining, 1024 * 1024);
          const buffer = Buffer.alloc(size);
          const { bytesRead } = await handle.read(buffer, 0, size, stat.size - size);
          remaining -= size;
          const lines = buffer.toString("utf8", 0, bytesRead).split("\n");
          if (size < stat.size) lines.shift();
          for (const line of lines) {
            if (!line.includes('"rate_limits"') && !line.includes('"rate_limit_event"') && !line.includes('"quota-export-v1"')) continue;
            try {
              const reading = weeklyReading(harness, JSON.parse(line), now);
              if (reading) readings.push(reading);
            } catch { /* A writer may not have finished the last line. */ }
          }
        } finally { await handle.close(); }
      } catch { partial = true; }
    }
    // A folder is a source, not proof of Roam account identity. Do not pool samples across folders.
    let plan: Plan | undefined;
    for (const { at, percent, resets } of readings.sort((a, b) => a.at - b.at)) {
      if (plan && plan.resets === resets && plan.samples.at(-1)?.percent === percent && plan.samples.at(-1)?.at === at) continue;
      if (plan && percent < plan.samples.at(-1)!.percent) plan = undefined;
      const suffix = sources.filter((s) => s.harness === harness).length > 1 ? ` · folder ${index + 1}` : "";
      plan = updatePlan(plan, { id: `passive-${index}`, name: `${harness} weekly${suffix}`, resets, kind: "plan",
        provider: harness === "Codex" ? "openai-codex" : "anthropic", samples: [] }, { at, percent });
    }
    if (plan) plans.push(plan);
  }
  return { plans, partial };
}
