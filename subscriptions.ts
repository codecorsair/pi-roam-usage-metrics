// More subscription readers. Same rules as providers.ts: saved sign-ins are read, never
// refreshed or written. Interfaces and file formats follow github.com/akitaonrails/ai-usagebar (MIT).
import { createDecipheriv } from "node:crypto";
import { access } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { findCLI } from "./local-cli.ts";
import { DAY, HOUR, monthBefore } from "./model.ts";
import { failure, fields, number, optional, request, run, signedOut, type Context, type Skip, type Usage } from "./provider-io.ts";

const list = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
const text = (v: unknown) => typeof v === "string" && v.trim() ? v.trim() : undefined;
const time = (v: unknown) => {
  const at = typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isSafeInteger(at) && at > 0 ? at : undefined;
};
const absent = (status: string): Skip => ({ skip: "missing", status });
const renew = (command: string): Skip => ({ skip: "failed", status: `Run ${command} to renew its sign-in` });
const expired = (at: number | undefined) => at !== undefined && at <= Date.now() + HOUR / 60;

/** One window, or nothing when the provider has not reported it (never a made-up zero). */
function quota(used: unknown, resets: unknown, kind: "weekly" | "monthly", start?: unknown): Usage | undefined {
  const value = number(used), end = time(resets);
  if (value === undefined || value < 0 || end === undefined) return;
  const from = time(start);
  const length = from && end - from >= DAY && end - from <= 32 * DAY ? end - from : kind === "weekly" ? 7 * DAY : end - monthBefore(end);
  return { percent: Math.min(value, 100), resets: end, period: length, label: kind };
}
/** The window that will stop you first. */
function binding(...windows: (Usage | undefined)[]): Usage | Skip {
  const open = windows.filter((w): w is Usage => !!w && w.resets > Date.now());
  return open.sort((a, b) => b.percent - a.percent)[0] ?? { skip: "failed", status: "No active quota window" };
}
const share = (used: unknown, limit: unknown) => {
  const a = number(used), b = number(limit);
  return a === undefined || !b || b < 0 ? undefined : a / b * 100;
};

// Where desktop apps keep their data, per platform.
export function appData(home: string, kind: "config" | "data") {
  if (process.platform === "darwin") return join(home, "Library/Application Support");
  if (process.platform === "win32") return join(home, "AppData/Roaming");
  return kind === "config" ? join(home, ".config") : join(home, ".local/share");
}
const exists = (path: string) => access(path).then(() => true, () => false);
/** Read-only queries against another app's database. */
async function database<T>(path: string, read: (get: (sql: string, key: string) => unknown) => T): Promise<T> {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return read((sql, key) => fields(db.prepare(sql).get(key)).value); } finally { db.close(); }
}
const json = (value: unknown) => typeof value === "string" ? fields(JSON.parse(value)) : {};
function claims(token: string) {
  try { return fields(JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"))); } catch { return {}; }
}

export function cursorUsage(data: unknown): Usage | Skip {
  const root = fields(data);
  if (root.isUnlimited === true) return { skip: "failed", status: "Plan has no limit" };
  let used = number(fields(fields(root.individualUsage).plan).totalPercentUsed);
  if (used === undefined) {
    // Team accounts only describe their pools in sentences.
    const found = [root.autoModelSelectedDisplayMessage, root.namedModelSelectedDisplayMessage]
      .map((v) => number(/([\d.]+)%/.exec(text(v) ?? "")?.[1]));
    if (found.every((v) => v !== undefined)) used = Math.max(...found);
  }
  if (used === undefined) throw new Error("No Cursor plan usage");
  return binding(quota(used, root.billingCycleEnd, "monthly", root.billingCycleStart));
}

async function cursor(context: Context): Promise<Usage | Skip> {
  const config = appData(context.home, "config");
  const app = join(config, "Cursor/User/globalStorage/state.vscdb");
  let token: string | undefined;
  if (await exists(app)) {
    token = await database(app, (get) => text(get("SELECT value FROM ItemTable WHERE key = ?", "cursorAuth/accessToken")));
  } else {
    const file = await optional(process.platform === "darwin" ? join(context.home, ".cursor/auth.json")
      : join(config, process.platform === "win32" ? "Cursor" : "cursor", "auth.json"));
    if (!file) return absent("Cursor sign-in not found");
    token = text(fields(JSON.parse(file)).accessToken);
  }
  const user = token && text(claims(token).sub)?.split("|")[1];
  if (!user) return signedOut;
  return cursorUsage(await request(context, "https://cursor.com/api/usage-summary", {
    Cookie: `WorkosCursorSessionToken=${encodeURIComponent(user)}%3A%3A${token}`,
    Origin: "https://cursor.com", Referer: "https://cursor.com/dashboard",
  }));
}

export function kiroUsage(data: unknown): Usage | Skip {
  const root = fields(data);
  const rows = list(root.usageBreakdownList).map(fields);
  const row = rows.find((r) => r.resourceType === "CREDIT") ?? (rows.length === 1 && !rows[0]!.resourceType ? rows[0]! : {});
  const reset = number(root.nextDateReset);
  const used = share(row.currentUsageWithPrecision, row.usageLimitWithPrecision);
  if (used === undefined) throw new Error("No Kiro credit pool");
  return binding(quota(used, reset && Math.trunc(reset) * 1000, "monthly"));
}

async function kiro(context: Context): Promise<Usage | Skip> {
  const file = join(appData(context.home, "data"), "kiro-cli/data.sqlite3");
  if (!await exists(file)) return absent("Kiro CLI sign-in not found");
  const session = await database(file, (get) => {
    const auth = (key: string) => json(get("SELECT value FROM auth_kv WHERE key = ?", key));
    const profile = json(get("SELECT value FROM state WHERE key = ?", "api.codewhisperer.profile"));
    const oidc = auth("kirocli:odic:token"), social = auth("kirocli:social:token");
    return [
      { row: oidc, arn: profile.profile_name === "Social_Default_Profile" ? "" : text(profile.arn) ?? "" },
      { row: social, arn: text(social.profile_arn) ?? text(profile.arn) ?? "" },
    ].filter((s) => text(s.row.access_token)).sort((a, b) => (time(b.row.expires_at) ?? 0) - (time(a.row.expires_at) ?? 0))[0];
  });
  if (!session) return signedOut;
  if (expired(time(session.row.expires_at) ?? 0)) return renew("kiro-cli");
  const region = session.arn.split(":")[3] || text(session.row.region) || "";
  if (!/^[a-z]{2}(-[a-z]+)+-\d$/.test(region)) throw new Error("Unknown region");
  return kiroUsage(await request(context, `https://codewhisperer.${region}.amazonaws.com/`, {
    Authorization: `Bearer ${session.row.access_token}`, "Content-Type": "application/x-amz-json-1.0",
    "x-amz-target": "AmazonCodeWhispererService.GetUsageLimits",
  }, JSON.stringify({ origin: "AI_EDITOR", ...(session.arn && { profileArn: session.arn }), resourceType: "AGENTIC_REQUEST" })));
}

export function droidUsage(data: unknown): Usage | Skip {
  const standard = fields(fields(fields(data).limits).standard);
  return binding(...(["weekly", "monthly"] as const).map((kind) => {
    const window = fields(standard[kind]);
    return quota(window.usedPercent, window.windowEnd, kind);
  }));
}

/** Droid seals its session as iv:tag:ciphertext under a key in the Secret Service keyring. */
export function openDroid(sealed: string, key: string) {
  const [iv, tag, body] = sealed.trim().split(":").map((part) => Buffer.from(part, "base64"));
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(key.trim(), "base64"), iv!, { authTagLength: 16 });
  decipher.setAuthTag(tag!);
  return fields(JSON.parse(Buffer.concat([decipher.update(body!), decipher.final()]).toString("utf8")));
}

async function droid(context: Context): Promise<Usage | Skip> {
  const sealed = await optional(join(context.home, ".factory/auth.v2.keyring"));
  if (!sealed) return absent("Droid sign-in not found");
  const tool = await findCLI(context.home, "secret-tool", context.folders);
  if (!tool) return { skip: "failed", status: "Droid needs secret-tool (Linux only)" };
  const key = await run(context, tool, ["lookup", "service", "Factory CLI", "account", "auth-encryption-key"]);
  const token = text(openDroid(sealed, key).access_token);
  if (!token) return signedOut;
  const expiry = number(claims(token).exp);
  if (expired(expiry && expiry * 1000)) return renew("droid");
  return droidUsage(await request(context, "https://api.factory.ai/api/billing/limits", { Authorization: `Bearer ${token}` }));
}

export function opencodeUsage(data: unknown): Usage | Skip {
  const usage = fields(fields(data).usage);
  return binding(...(["weekly", "monthly"] as const).map((kind) => {
    const window = fields(usage[kind]);
    return quota(window.percent, window.resetsAt, kind);
  }));
}

async function opencode(context: Context): Promise<Usage | Skip> {
  let token = context.token;
  if (!token) {
    const root = join(context.home, ".local/share/opencode");
    const saved = await optional(join(root, "auth.json"));
    for (const id of ["opencode-go", "opencode"]) {
      const entry = fields(saved ? fields(JSON.parse(saved))[id] : undefined);
      if (!token && (entry.type === "api" || entry.type === "zen")) token = text(entry.key);
    }
    if (!token && await exists(join(root, "opencode.db"))) {
      token = await database(join(root, "opencode.db"), (get) => {
        for (const id of ["opencode-go", "opencode"]) {
          const row = json(get("SELECT value FROM credential WHERE integration_id = ? AND active = 1 ORDER BY time_updated DESC", id));
          if (row.type === "key") return text(row.key);
          if (row.type === "oauth" && (number(row.expires) ?? 0) > Date.now()) return text(row.access);
        }
      });
    }
    if (!token) return absent("OpenCode sign-in not found");
  }
  return opencodeUsage(await request(context, "https://opencode.ai/zen/go/v1/usage", { Authorization: `Bearer ${token}` }));
}

// Monthly credits included in each Command Code plan; the service reports only what is left.
const COMMAND_PLANS: Record<string, number> = { "individual-go": 10, "individual-goat": 70, "individual-pro": 30,
  "individual-pro-v1": 80, "individual-provider": 15, "individual-max": 150, "individual-ultra": 300, "teams-pro": 40 };

export function commandCodeUsage(credits: unknown, subscription: unknown): Usage | Skip {
  const root = fields(credits), ledger = fields(root.credits);
  const week = fields(fields(root.windowLimits ?? ledger.windowLimits).weekly);
  const plan = fields(fields(subscription).data);
  const pool = COMMAND_PLANS[String(plan.planId)], left = number(ledger.monthlyCredits);
  const resetAt = number(week.resetAt) ?? week.resetAt;
  return binding(quota(share(week.used, week.cap), resetAt, "weekly"),
    quota(pool && left !== undefined ? share(Math.max(0, pool - left), pool) : undefined, plan.currentPeriodEnd, "monthly"));
}

async function commandcode(context: Context): Promise<Usage | Skip> {
  let token = context.token;
  if (!token) {
    const file = await optional(join(context.home, ".commandcode/auth.json"));
    if (!file) return absent("Command Code sign-in not found");
    const saved = fields(JSON.parse(file));
    for (const entry of [saved["command-code"], saved.commandcode, saved.apiKey]) {
      const row = fields(entry);
      if (expired(number(row.expires))) continue;
      token ??= text(entry) ?? text(row.access) ?? text(row.apiKey) ?? text(row.key);
    }
    if (!token) return signedOut;
  }
  const get = (path: string) => request(context, `https://api.commandcode.ai/alpha/${path}`, { Authorization: `Bearer ${token}` });
  const org = text(fields((await get("whoami").catch(() => ({} as Record<string, unknown>))).org).id);
  const scope = org ? `?orgId=${encodeURIComponent(org)}` : "";
  return commandCodeUsage(await get(`billing/credits${scope}`), await get(`billing/subscriptions${scope}`).catch(() => undefined));
}

export function modelStudioUsage(data: unknown): Usage | Skip {
  const root = fields(data);
  if (root.success === false) {
    if (String(root.errorCode).includes("NotLogined")) throw failure(3);
    throw new Error("Gateway reported failure");
  }
  // The console wraps the figures in a varying number of envelopes.
  let payload = root;
  for (const key of ["data", "DataV2", "data", "data"]) if (payload[key]) payload = fields(payload[key]);
  const ratio = (v: unknown) => { const n = number(v); return n === undefined || n > 1 ? undefined : n * 100; };
  return binding(quota(ratio(payload.per1WeekPercentage), payload.per1WeekResetTime, "weekly"),
    quota(ratio(payload.per1MonthPercentage), payload.per1MonthResetTime, "monthly"));
}

async function modelstudio(context: Context): Promise<Usage | Skip> {
  const file = await optional(join(context.home, ".bailian/config.json"));
  if (!file) return absent("Model Studio CLI sign-in not found");
  const saved = fields(JSON.parse(file));
  const token = text(saved.access_token ?? saved.accessToken);
  if (!token) return signedOut;
  const region = String(saved.console_region).toLowerCase() === "ap-southeast-1" ? "ap-southeast-1" : "cn-beijing";
  const international = String(saved.console_site).toLowerCase() === "international";
  const host = region === "cn-beijing"
    ? international ? "bailian-cs.console.alibabacloud.com" : "bailian-cs.console.aliyun.com"
    : international ? "bailian-singapore-cs.alibabacloud.com" : "modelstudio-cs.console.aliyun.com";
  const action = region === "cn-beijing" ? "BroadScopeAspnGateway" : "IntlBroadScopeAspnGateway";
  const api = "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage";
  const params = JSON.stringify({ Api: api, V: "1.0", Data: { cornerstoneParam: { protocol: "V2", console: "ONE_CONSOLE",
    productCode: "p_efm", switchUserType: 3, consoleSite: "BAILIAN_ALIYUN" } } });
  return modelStudioUsage(await request(context,
    `https://${host}/cli/api.json?action=${action}&product=sfm_bailian&api=${encodeURIComponent(api)}`,
    { Authorization: `Bearer ${token}`, "Content-Type": "application/x-www-form-urlencoded" },
    new URLSearchParams({ region, params }).toString()));
}

export function zaiUsage(data: unknown): Usage | Skip {
  const root = fields(data);
  if (root.success !== true) throw new Error("Z.AI reported failure");
  // Unit 6 is the weekly token or credit window. The monthly one only meters MCP tools.
  const week = list(fields(root.data).limits).map(fields)
    .find((l) => (l.type === "TOKENS_LIMIT" || l.type === "CREDIT_LIMIT") && l.unit === 6);
  return binding(quota(week?.percentage, week?.nextResetTime, "weekly"));
}

export function ollamaUsage(data: unknown): Usage | Skip {
  const included = fields(fields(data).included);
  if (included.weekly) {
    const week = fields(included.weekly);
    const left = number(week.remaining_percent);
    return binding(quota(left === undefined ? undefined : Math.max(0, 100 - left), week.resets_at, "weekly"));
  }
  const period = fields(included.period);
  const allowance = number(included.allowance_usd), balance = number(included.balance_usd);
  const used = allowance && balance !== undefined ? Math.max(0, 1 - balance / allowance) * 100 : undefined;
  return binding(quota(used, period.until, "monthly", period.from));
}

export function openKodoUsage(data: unknown): Usage | Skip {
  const root = fields(data);
  return binding(quota(root.window_7d_used_pct, root.resets_7d_at, "weekly"), quota(root.plan_used_pct, root.period_end, "monthly"));
}

export function deepRelayUsage(data: unknown): Usage | Skip {
  const root = fields(data);
  if (root.subscribed !== true) return { skip: "failed", status: "No DeepRelay subscription" };
  const limits = fields(root.quota), usage = fields(root.usage);
  const shares = [share(usage.weighted_input_tokens, limits.input_tokens_monthly),
    share(usage.weighted_output_tokens, limits.output_tokens_monthly),
    share(usage.cost_micro_cents, limits.max_usage_micro_cents)].filter((v) => v !== undefined);
  return binding(quota(shares.length ? Math.max(...shares) : undefined, root.current_period_end, "monthly", root.current_period_start));
}

// Providers reached with a key the owner saves in settings.
const keyed = (url: string, parse: (data: unknown) => Usage | Skip, scheme = "Bearer ") => async (context: Context): Promise<Usage | Skip> =>
  context.token ? parse(await request(context, url, { Authorization: scheme + context.token })) : absent("No API key saved");

export const subscriptions = {
  cursor, kiro, droid, opencode, commandcode, modelstudio,
  zai: keyed("https://api.z.ai/api/monitor/usage/quota/limit", zaiUsage, ""),
  ollama: keyed("https://ollama.com/api/balance", ollamaUsage),
  openkodo: keyed("https://api.openkodo.ai/api/plugin/usage", openKodoUsage),
  deeprelay: keyed("https://api.deeprelay.ai/v1/billing/subscription", deepRelayUsage),
};
