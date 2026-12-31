import { strict as assert } from "node:assert";
import { test } from "node:test";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { copilotUsage, geminiUsage, grokUsage, kimiUsage, mistralUsage, readProvider, type ProviderIO } from "../providers.ts";
import { DAY, forecast, monthBefore, parseMeters, type Plan } from "../model.ts";

const at = "2030-03-31T00:00:00Z";
const resets = Date.parse(at);

test("parses each provider's own quota window", () => {
  assert.deepEqual(copilotUsage({ quota_reset_date: "2030-03-31", quota_snapshots: { premium_interactions: { entitlement: 300, percent_remaining: 15 } } }),
    { percent: 85, resets, period: resets - Date.parse("2030-02-28T00:00:00Z"), label: "monthly" });
  // Copilot Free has no premium pool, so chat stands in.
  const free = copilotUsage({ quota_reset_date_utc: at, quota_snapshots: { premium_interactions: { entitlement: 0 }, chat: { entitlement: "200", remaining: 150 } } });
  assert.equal("percent" in free && free.percent, 25);
  assert.equal("skip" in copilotUsage({ quota_snapshots: { chat: { unlimited: true } } }), true);
  assert.deepEqual(grokUsage({ status: "ok", period: "weekly", usedPercent: 12, resetsAt: at }), { percent: 12, resets, period: 7 * DAY, label: "weekly" });
  assert.equal("skip" in grokUsage({ status: "signed_out" }), true);
  assert.equal(geminiUsage({ status: "SUCCESS", command: { data: { groups: [
    { name: "Claude and GPT models", buckets: [{ window: "weekly", remaining_fraction: 0, reset_time: at }] },
    { name: "Gemini Models", buckets: [{ window: "5h", remaining_fraction: 0 }, { window: "weekly", remaining_fraction: 0.75, reset_time: at }] },
  ] } } }).percent, 25);
  assert.equal(kimiUsage({ usage: { limit: "100", remaining: "60", resetTime: at } }).percent, 40);
  assert.deepEqual([kimiUsage({ usages: { limit_month_total: { used_ratio: 0.5, reset_time: at } } })].map((u) => [u.percent, u.label]), [[50, "monthly"]]);
  assert.equal(mistralUsage({ vibe_budget: { usage_percentage: 130, reset_at: at } }).percent, 100);
  // Missing figures are errors, never a made-up zero.
  for (const parse of [geminiUsage, kimiUsage, mistralUsage]) assert.throws(() => parse({}));
});

test("reads saved sign-ins without changing them, and never sends expired ones", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "usage-providers-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const sent: [string, string][] = [];
  let status = 200;
  const io: ProviderIO = { folders: [], fetch: (async (url: string, init: RequestInit) => {
    sent.push([url, (init.headers as Record<string, string>).Authorization!]);
    return new Response(JSON.stringify({ usage: { limit: 10, used: 1, resetTime: at }, vibe_budget: { usage_percentage: 2, reset_at: at } }), { status });
  }) as typeof fetch };
  const read = (id: "kimi" | "mistral" | "copilot" | "grok" | "gemini") => readProvider(id, { ...io, home, cwd: home });
  for (const id of ["kimi", "mistral", "copilot", "grok", "gemini"] as const) {
    const result = await read(id);
    assert.equal("skip" in result && result.skip, "missing");
  }
  await mkdir(join(home, ".kimi-code/credentials"), { recursive: true });
  await mkdir(join(home, ".vibe"));
  const kimi = join(home, ".kimi-code/credentials/kimi-code.json");
  const stale = JSON.stringify({ access_token: "old", refresh_token: "keep", expires_at: 1 });
  await writeFile(kimi, stale);
  assert.deepEqual(await read("kimi"), { skip: "failed", status: "Run kimi to renew its sign-in" });
  assert.equal(sent.length, 0);
  assert.equal(await readFile(kimi, "utf8"), stale);
  await writeFile(kimi, JSON.stringify({ access_token: "fresh", expires_at: Date.now() / 1000 + 3600 }));
  await writeFile(join(home, ".kimi-code/region"), "global\n");
  await writeFile(join(home, ".vibe/.env"), "# comment\nMISTRAL_API_KEY='vibe-key'\n");
  await read("kimi");
  await read("mistral");
  assert.deepEqual(sent, [["https://api.kimi.ai/coding/v1/usages", "Bearer fresh"], ["https://api.mistral.ai/v1/billing/budget", "Bearer vibe-key"]]);
  status = 401;
  await assert.rejects(read("mistral"), { code: 3 });
});

test("runs only the usage commands, and only on clients that have them", { skip: process.platform === "win32" }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "usage-clients-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bin = join(home, ".local/bin");
  await mkdir(bin, { recursive: true });
  const script = async (name: string, body: string) => {
    await writeFile(join(bin, name), `#!/bin/sh\n${body}\n`);
    await chmod(join(bin, name), 0o700);
  };
  await script("gh", `[ "$*" = 'auth token' ] && echo gh-token`);
  await script("grok", `case "$*" in --help) printf 'Commands:\\n  usage  Show usage\\n';; 'usage --json') echo '{"status":"ok","usedPercent":7,"resetsAt":"${at}"}';; *) exit 2;; esac`);
  await script("agy", `[ "$1" = --version ] && echo 1.5.21 && exit\necho called > "$HOME/prompted"`);
  let authorization = "";
  const context = { home, cwd: home, folders: [], fetch: (async (_url: string, init: RequestInit) => {
    authorization = (init.headers as Record<string, string>).Authorization!;
    return new Response("{}", { status: 404 });
  }) as typeof fetch };
  assert.deepEqual(await readProvider("copilot", context), { skip: "failed", status: "No Copilot subscription on this account" });
  assert.equal(authorization, "token gh-token");
  const grok = await readProvider("grok", context);
  assert.equal("percent" in grok && grok.percent, 7);
  assert.deepEqual(await readProvider("gemini", context), { skip: "failed", status: "Update the Antigravity CLI" });
  await assert.rejects(readFile(join(home, "prompted")));
  await script("grok", `[ "$*" = --help ] && echo 'Usage: grok [PROMPT]' && exit\necho called > "$HOME/prompted"`);
  assert.deepEqual(await readProvider("grok", context), { skip: "failed", status: "Update the Grok CLI" });
  await assert.rejects(readFile(join(home, "prompted")));
});

test("forecasts and validates monthly windows", () => {
  assert.equal(monthBefore(Date.parse("2030-03-31T12:00:00Z")), Date.parse("2030-02-28T12:00:00Z"));
  const plan: Plan = { id: "p", name: "Copilot monthly", kind: "plan", resets, period: resets - monthBefore(resets),
    samples: [{ at: resets - 20 * DAY, percent: 10 }] };
  assert.equal(forecast(plan, resets - 20 * DAY)?.kind, "end");
  assert.equal((forecast(plan, resets - 20 * DAY) as { stage: string }).stage, "Monthly pace");
  assert.ok(parseMeters([plan]));
  assert.equal(parseMeters([{ ...plan, period: 90 * DAY }]), undefined);
});
