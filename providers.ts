// Subscription readers that need no native binary. Credentials stay in memory: nothing here
// writes to, refreshes or copies another client's sign-in, and no model prompt is sent.
import { join } from "node:path";
import { findCLI, windows } from "./local-cli.ts";
import { DAY, HOUR, monthBefore } from "./model.ts";
import { fields, missing, number, optional, request, run, signedOut, type Context, type ProviderIO, type Skip, type Usage } from "./provider-io.ts";
import { subscriptions } from "./subscriptions.ts";

export type { ProviderIO, Skip, Usage };

function percent(value: unknown) {
  const n = number(value);
  if (n === undefined || n < 0) throw new Error("Missing percentage");
  return Math.min(n, 100);
}
function reset(value: unknown) {
  const at = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isSafeInteger(at)) throw new Error("Missing reset time");
  return at;
}
const usage = (used: number, resets: number, monthly: boolean): Usage =>
  ({ percent: used, resets, period: monthly ? resets - monthBefore(resets) : 7 * DAY, label: monthly ? "monthly" : "weekly" });

export function copilotUsage(data: unknown): Usage | Skip {
  const root = fields(data);
  const quotas = fields(root.quota_snapshots);
  // Premium requests are the scarce pool. Copilot Free has none, so chat stands in.
  for (const key of ["premium_interactions", "chat"]) {
    const quota = fields(quotas[key]);
    const entitlement = number(quota.entitlement);
    if (quota.unlimited === true || entitlement === 0) continue;
    let left = number(quota.percent_remaining);
    const remaining = number(quota.remaining);
    if (left === undefined && entitlement && remaining !== undefined) left = remaining / entitlement * 100;
    if (left === undefined) continue;
    return usage(percent(100 - Math.max(0, Math.min(left, 100))), reset(root.quota_reset_date_utc ?? root.quota_reset_date), true);
  }
  return { skip: "failed", status: "No limited Copilot quota on this account" };
}

export function grokUsage(data: unknown): Usage | Skip {
  const root = fields(data);
  if (root.status !== "ok") return signedOut;
  return usage(percent(root.usedPercent), reset(root.resetsAt), String(root.period).toLowerCase() === "monthly");
}

export function geminiUsage(data: unknown): Usage {
  const root = fields(data);
  if (root.status !== "SUCCESS") throw new Error("No quota report");
  const groups = fields(fields(root.command).data).groups;
  const group = fields((Array.isArray(groups) ? groups : []).find((g) => fields(g).name === "Gemini Models"));
  const bucket = fields((Array.isArray(group.buckets) ? group.buckets : [])
    .find((b) => fields(b).window === "weekly" && fields(b).disabled !== true));
  const left = number(bucket.remaining_fraction);
  if (left === undefined || left < 0 || left > 1) throw new Error("No weekly Gemini quota");
  return usage((1 - left) * 100, reset(bucket.reset_time), false);
}

export function kimiUsage(data: unknown): Usage {
  const root = fields(data);
  const week = fields(root.usage);
  const limit = number(week.limit);
  if (limit) {
    const remaining = number(week.remaining);
    const used = number(week.used) ?? (remaining === undefined ? undefined : limit - remaining);
    return usage(percent(used === undefined ? undefined : used / limit * 100),
      reset(week.resetTime ?? week.resetAt ?? week.reset_at ?? week.reset_time), false);
  }
  const month = fields(fields(root.usages).limit_month_total);
  const ratio = number(month.used_ratio);
  return usage(percent(ratio === undefined ? undefined : ratio * 100),
    reset(month.reset_time ?? month.resetTime ?? month.resetAt ?? month.reset_at), true);
}

export function mistralUsage(data: unknown): Usage {
  const budget = fields(fields(data).vibe_budget);
  return usage(percent(budget.usage_percentage), reset(budget.reset_at), true);
}

async function copilot(context: Context): Promise<Usage | Skip> {
  let token = context.token;
  if (!token) {
    const cli = await findCLI(context.home, "gh", context.folders);
    if (!cli) return missing;
    try { token = (await run(context, cli, ["auth", "token"])).trim(); } catch { context.signal?.throwIfAborted(); return signedOut; }
  }
  try {
    return copilotUsage(await request(context, "https://api.github.com/copilot_internal/user", {
      Authorization: `token ${token}`, "Editor-Version": "vscode/1.96.2", "Editor-Plugin-Version": "copilot-chat/0.26.7",
      "User-Agent": "GitHubCopilotChat/0.26.7", "X-GitHub-Api-Version": "2025-04-01",
    }));
  } catch (error) {
    const status = fields(error).status;
    if (status === 403 || status === 404) return { skip: "failed", status: "No Copilot subscription on this account" };
    throw error;
  }
}

async function grok(context: Context): Promise<Usage | Skip> {
  const cli = await findCLI(context.home, "grok", context.folders, [join(context.home, ".grok/bin")]);
  if (!cli) return missing;
  const env = { GROK_DISABLE_AUTOUPDATER: "1" };
  // Without the subcommand an older client would read "usage" as a prompt.
  if (!/^\s+usage\b/m.test(await run(context, cli, ["--help"], env))) return { skip: "failed", status: "Update the Grok CLI" };
  try { return grokUsage(JSON.parse(await run(context, cli, ["usage", "--json"], env))); }
  catch (error) {
    context.signal?.throwIfAborted();
    if (fields(error).code === 1) return signedOut;
    throw error;
  }
}

async function gemini(context: Context): Promise<Usage | Skip> {
  const cli = await findCLI(context.home, "agy", context.folders);
  if (!cli) return { skip: "missing", status: "Antigravity CLI not installed" };
  const env = { AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
  // Older clients have no usage subcommand and could treat it as a prompt.
  const [major = 0, minor = 0, patch = 0] = (await run(context, cli, ["--version"], env)).trim().split(".").map(Number);
  if (!(major > 1 || major === 1 && (minor > 5 || minor === 5 && patch >= 22))) return { skip: "failed", status: "Update the Antigravity CLI" };
  return geminiUsage(JSON.parse(await run(context, cli, ["--log-file", windows ? "NUL" : "/dev/null", "usage", "--json"], env)));
}

async function kimi(context: Context): Promise<Usage | Skip> {
  let token = context.token;
  const root = join(context.home, ".kimi-code");
  if (!token) {
    const file = await optional(join(root, "credentials/kimi-code.json"));
    if (!file) return { skip: "missing", status: "Kimi Code sign-in not found" };
    const saved = fields(JSON.parse(file));
    if (typeof saved.access_token !== "string" || !saved.access_token) return signedOut;
    // Refreshing would rotate the CLI's own token, so only the CLI does that.
    if ((number(saved.expires_at) ?? 0) * 1000 < Date.now() + HOUR / 60) return { skip: "failed", status: "Run kimi to renew its sign-in" };
    token = saved.access_token;
  }
  const region = (await optional(join(root, "region")))?.trim() === "global" ? "ai" : "com";
  return kimiUsage(await request(context, `https://api.kimi.${region}/coding/v1/usages`, { Authorization: `Bearer ${token}` }));
}

async function mistral(context: Context): Promise<Usage | Skip> {
  let token = context.token;
  if (!token) {
    const file = await optional(join(context.home, ".vibe/.env"));
    token = file && /^\s*(?:export\s+)?MISTRAL_API_KEY\s*=\s*(["']?)([^"'\s#]+)\1/m.exec(file)?.[2];
    if (!token) return { skip: "missing", status: "Vibe CLI sign-in not found" };
  }
  try {
    return mistralUsage(await request(context, "https://api.mistral.ai/v1/billing/budget", { Authorization: `Bearer ${token}` }));
  } catch (error) {
    if (fields(error).status === 403) return { skip: "failed", status: "Key may not read billing usage" };
    throw error;
  }
}

const readers = { copilot, grok, gemini, kimi, mistral, ...subscriptions };
export type ExternalProvider = keyof typeof readers;
export const readProvider = (id: ExternalProvider, context: Context) => readers[id](context);
