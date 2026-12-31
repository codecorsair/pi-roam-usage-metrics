// Requests made with a token or key the server was given. These used to go through the native
// collector and system curl; Windows' curl 8.8.0 fails there, so the plugin asks directly.
import { fields, number, request, type Context } from "./provider-io.ts";
import { DAY } from "./model.ts";

export type Direct = "claude" | "codex" | "openrouter";

function weekly(percent: unknown, resets: number, at: number) {
  const used = number(percent);
  if (used === undefined || used < 0 || used > 100 || !Number.isSafeInteger(resets) || resets <= at || resets - at > 7 * DAY) {
    throw new Error("No weekly window");
  }
  return { percent: used, resets };
}

export function claudeDirect(data: unknown, at: number) {
  const week = fields(fields(data).seven_day);
  return weekly(week.utilization, Date.parse(String(week.resets_at)), at);
}

export function codexDirect(data: unknown, at: number) {
  const limits = fields(fields(data).rate_limit);
  const week = [fields(limits.primary_window), fields(limits.secondary_window)].find((w) => w.limit_window_seconds === 604800) ?? {};
  return weekly(week.used_percent, Number(week.reset_at) * 1000, at);
}

export function openRouterDirect(data: unknown) {
  const key = fields(fields(data).data);
  const usage = number(key.usage), budget = number(key.limit);
  // Never set lifetime spend against a budget that resets: use the matching period's figure.
  const period = key.limit_reset ?? "";
  const spent = period === "" ? usage : period === "daily" || period === "weekly" || period === "monthly" ? number(key[`usage_${period}`]) : undefined;
  const sane = (n: number | undefined): n is number => n !== undefined && n >= 0 && n < 1e12;
  if (!sane(usage) || !sane(spent) || !sane(budget) || budget === 0) throw new Error("No key budget");
  return { spent, budget };
}

const endpoints = {
  claude: "https://api.anthropic.com/api/oauth/usage",
  codex: "https://chatgpt.com/backend-api/wham/usage",
  openrouter: "https://openrouter.ai/api/v1/key",
};

export async function readDirect(id: Direct, context: Context, at = Date.now()) {
  const data = await request(context, endpoints[id], { Authorization: `Bearer ${context.token}`,
    ...(id === "claude" && { "anthropic-beta": "oauth-2025-04-20" }) });
  return id === "openrouter" ? openRouterDirect(data) : id === "claude" ? claudeDirect(data, at) : codexDirect(data, at);
}
