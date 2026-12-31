import { strict as assert } from "node:assert";
import { createCipheriv, randomBytes } from "node:crypto";
import { test } from "node:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { detected } from "../detect.ts";
import { claudeDirect, codexDirect, openRouterDirect } from "../direct.ts";
import { readProvider } from "../providers.ts";
import * as s from "../subscriptions.ts";
import { MAX_READINGS, parseMeters, parseReadings } from "../model.ts";

const at = "2030-03-31T00:00:00Z";
const end = Date.parse(at);
const used = (value: ReturnType<typeof s.zaiUsage>) => "percent" in value ? [value.percent, value.label, value.resets] : value.skip;

test("parses each subscription's windows and shows the most used one", () => {
  assert.deepEqual(used(s.cursorUsage({ billingCycleEnd: at, individualUsage: { plan: { totalPercentUsed: 31 } } })), [31, "monthly", end]);
  assert.deepEqual(used(s.cursorUsage({ billingCycleEnd: at, autoModelSelectedDisplayMessage: "used 4% of x", namedModelSelectedDisplayMessage: "used 9% of y" })), [9, "monthly", end]);
  assert.deepEqual(used(s.kiroUsage({ nextDateReset: end / 1000, usageBreakdownList: [{ resourceType: "CREDIT", currentUsageWithPrecision: 5, usageLimitWithPrecision: 50 }] })), [10, "monthly", end]);
  assert.deepEqual(used(s.droidUsage({ limits: { standard: { weekly: { usedPercent: 80, windowEnd: at }, monthly: { usedPercent: 20, windowEnd: at } } } })), [80, "weekly", end]);
  assert.deepEqual(used(s.opencodeUsage({ usage: { monthly: { percent: 12, resetsAt: at } } })), [12, "monthly", end]);
  assert.deepEqual(used(s.commandCodeUsage({ credits: { monthlyCredits: 15 } }, { data: { planId: "individual-pro", currentPeriodEnd: at } })), [50, "monthly", end]);
  assert.deepEqual(used(s.modelStudioUsage({ data: { DataV2: { data: { data: { per1MonthPercentage: 0.25, per1MonthResetTime: end } } } } })), [25, "monthly", end]);
  assert.throws(() => s.modelStudioUsage({ success: false, errorCode: "NotLogined" }), { code: 3 });
  assert.deepEqual(used(s.zaiUsage({ success: true, data: { limits: [{ type: "TIME_LIMIT", percentage: 90 }, { type: "TOKENS_LIMIT", unit: 6, percentage: 7, nextResetTime: end }] } })), [7, "weekly", end]);
  assert.deepEqual(used(s.ollamaUsage({ included: { balance_usd: 15, allowance_usd: 20, period: { from: "2030-03-01T00:00:00Z", until: at } } })), [25, "monthly", end]);
  assert.deepEqual(used(s.openKodoUsage({ window_7d_used_pct: 1, resets_7d_at: at, plan_used_pct: 2, period_end: at })), [2, "monthly", end]);
  assert.deepEqual(used(s.deepRelayUsage({ subscribed: true, current_period_end: at, quota: { input_tokens_monthly: 100, output_tokens_monthly: 10 }, usage: { weighted_input_tokens: 10, weighted_output_tokens: 4 } })), [40, "monthly", end]);
  // Nothing reported, or a window already over, is not a zero reading.
  for (const value of [s.droidUsage({}), s.opencodeUsage({}), s.openKodoUsage({ plan_used_pct: 1, period_end: "2000-01-01T00:00:00Z" })]) assert.equal(used(value), "failed");
});

test("reads other clients' stores without changing them", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "usage-subscriptions-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const sent: { url: string; headers: Record<string, string> }[] = [];
  const context = { home, cwd: home, folders: [], fetch: (async (url: string, init: RequestInit) => {
    sent.push({ url, headers: init.headers as Record<string, string> });
    return new Response(JSON.stringify({ billingCycleEnd: at, individualUsage: { plan: { totalPercentUsed: 1 } },
      nextDateReset: end / 1000, usageBreakdownList: [{ currentUsageWithPrecision: 1, usageLimitWithPrecision: 2 }],
      limits: { standard: { monthly: { usedPercent: 3, windowEnd: at } } } }));
  }) as typeof fetch };
  const jwt = `x.${Buffer.from(JSON.stringify({ sub: "auth0|user1", exp: end / 1000 })).toString("base64url")}.y`;
  const cursorDir = join(s.appData(home, "config"), "Cursor/User/globalStorage");
  const kiroDir = join(s.appData(home, "data"), "kiro-cli");
  await mkdir(cursorDir, { recursive: true });
  await mkdir(kiroDir, { recursive: true });
  const cursorFile = join(cursorDir, "state.vscdb");
  const cursor = new DatabaseSync(cursorFile);
  cursor.exec("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT)");
  cursor.prepare("INSERT INTO ItemTable VALUES (?, ?)").run("cursorAuth/accessToken", jwt);
  cursor.close();
  const before = await readFile(cursorFile);
  await readProvider("cursor", context);
  assert.equal(sent[0]!.headers.Cookie, `WorkosCursorSessionToken=user1%3A%3A${jwt}`);
  assert.deepEqual(await readFile(cursorFile), before);

  const kiro = new DatabaseSync(join(kiroDir, "data.sqlite3"));
  kiro.exec("CREATE TABLE auth_kv (key TEXT, value TEXT); CREATE TABLE state (key TEXT, value TEXT)");
  const put = kiro.prepare("INSERT INTO auth_kv VALUES ('kirocli:odic:token', ?)");
  put.run(JSON.stringify({ access_token: "old", expires_at: "2000-01-01T00:00:00Z", region: "us-east-1" }));
  assert.deepEqual(await readProvider("kiro", context), { skip: "failed", status: "Run kiro-cli to renew its sign-in" });
  assert.equal(sent.length, 1);
  kiro.exec("DELETE FROM auth_kv");
  put.run(JSON.stringify({ access_token: "new", expires_at: at, region: "us-east-1" }));
  kiro.close();
  await readProvider("kiro", context);
  assert.equal(sent[1]!.url, "https://codewhisperer.us-east-1.amazonaws.com/");

  for (const id of ["cursor", "kiro"] as const) assert.equal(await detected(id, home, []), true);
  assert.equal(await detected("modelstudio", home, []), false);
  // Droid's keyring sign-in is Linux only.
  if (process.platform !== "linux") return;
  const key = randomBytes(32), iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify({ access_token: jwt })), cipher.final()]);
  await mkdir(join(home, ".factory"));
  await writeFile(join(home, ".factory/auth.v2.keyring"), [iv, cipher.getAuthTag(), body].map((b) => b.toString("base64")).join(":"));
  await mkdir(join(home, ".local/bin"), { recursive: true });
  await writeFile(join(home, ".local/bin/secret-tool"), `#!/bin/sh\necho ${key.toString("base64")}\n`, { mode: 0o700 });
  await readProvider("droid", context);
  assert.equal(sent[2]!.headers.Authorization, `Bearer ${jwt}`);
});

test("keeps every collected reading beyond the manual meter limit", () => {
  const meters = Array.from({ length: 20 }, (_, i) => ({ id: `${i}`, name: `m${i}`, kind: "api", spent: 0, budget: 1, at: 0 }));
  assert.equal(parseMeters(meters), undefined);
  assert.equal(parseReadings(meters)?.length, 20);
  assert.ok(MAX_READINGS >= 20);
});

test("parses the direct weekly and budget answers", () => {
  const now = end - 1000;
  assert.deepEqual(claudeDirect({ seven_day: { utilization: 6.5, resets_at: at } }, now), { percent: 6.5, resets: end });
  assert.deepEqual(codexDirect({ rate_limit: { primary_window: { limit_window_seconds: 18000 },
    secondary_window: { limit_window_seconds: 604800, used_percent: 43, reset_at: end / 1000 } } }, now), { percent: 43, resets: end });
  assert.deepEqual(openRouterDirect({ data: { limit: 10, usage: 25, limit_reset: "weekly", usage_weekly: 2.5 } }), { spent: 2.5, budget: 10 });
  for (const bad of [() => claudeDirect({}, now), () => codexDirect({}, now), () => openRouterDirect({ data: { limit: null, usage: 1 } })]) assert.throws(bad);
});
