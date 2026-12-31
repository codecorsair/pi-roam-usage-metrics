import { strict as assert } from "node:assert";
import { test } from "node:test";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { authNotice, initialCheck, isStale } from "../health.ts";
import { renewalDate, childEnv, probeName, systemPath } from "../local-cli.ts";
import { createCollector, installProbe } from "../collector.ts";

const source = fileURLToPath(new URL(`../bin/${process.platform}-${process.arch}/${probeName}`, import.meta.url));

test("refuses to launch a modified binary", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "usage-integrity-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "source");
  await writeFile(file, "bad input");
  await writeFile(file + ".sha256", "invalid");
  await assert.rejects(installProbe(file, dir), /checksum/);
});

test("collects with server tokens, preserves last success, and stops", {
  skip: process.platform === "win32" || !existsSync(source) && "Bundle the probe first", timeout: 15000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "usage-collector-"));
  const cancel = new AbortController();
  t.after(async () => { cancel.abort(); await rm(dir, { recursive: true, force: true }); });
  const state = join(dir, "state");
  await mkdir(state);
  const file = join(state, "credentials.json");
  const fake = "mock-token-for-test";
  await writeFile(file, JSON.stringify({ USAGE_PROBE_CLAUDE_TOKEN: fake, USAGE_PROBE_CODEX_TOKEN: fake, USAGE_PROBE_OPENROUTER_KEY: fake }), {mode: 0o600});
  const reset = Math.floor(Date.now() / 1000) + 86400;
  // What the providers answer; a number is an HTTP status, undefined a network failure.
  let answer: number | undefined = 200;
  const bodies: Record<string, unknown> = {
    "api.anthropic.com": { seven_day: { utilization: 29, resets_at: new Date(reset * 1000).toISOString() } },
    "chatgpt.com": { rate_limit: { primary_window: { limit_window_seconds: 604800, reset_at: reset, used_percent: 46 } } },
    "openrouter.ai": { data: { limit: 20, usage: 3.5 } },
  };
  const serve = (async (url: string, init: RequestInit) => {
    assert.equal((init.headers as Record<string, string>).Authorization, `Bearer ${fake}`);
    if (answer === undefined) throw new Error("offline");
    return new Response(JSON.stringify(bodies[new URL(url).host]), { status: answer });
  }) as typeof fetch;
  const collector = createCollector(state, source, dir, { fetch: serve, folders: [] });
  const task = collector.start(cancel.signal);
  for (let n = 0; n < 100 && !collector.status().last; n++) await wait(25);
  assert.deepEqual(collector.status().statuses, ["Reading received", "Reading received", "CLI not installed", "CLI not installed", "Antigravity CLI not installed", "Kimi Code sign-in not found", "Vibe CLI sign-in not found", "Cursor sign-in not found", "Kiro CLI sign-in not found", "Droid sign-in not found", "OpenCode sign-in not found", "Command Code sign-in not found", "Model Studio CLI sign-in not found", ...Array(4).fill("Not configured"), "Reading received"]);
  assert.deepEqual(collector.readings().map((m) => m.kind === "api" ? m.spent : m.samples[0]?.percent), [29,46,3.5]);
  assert.equal((await stat(join(state, "roam-usage"))).mode & 0o777, 0o700);
  await collector.configure(0);
  await assert.rejects(collector.configure(1));
  answer = 500;
  await collector.refresh();
  assert.equal(collector.readings().length, 3);
  assert.match(collector.status().statuses[0]!, /Failed/);
  for (const [status, kind] of [[401, "credentials"], [429, "limited"], [undefined, "network"]] as const) {
    answer = status;
    await collector.refresh();
    assert.equal(collector.status().checks[0]?.kind, kind);
  }
  await chmod(file, 0o644);
  await collector.refresh();
  assert.match(collector.status().health, /permissions/);
  assert.ok(!(await readFile(join(state, "collector.json"), "utf8")).includes(fake));
  assert.ok(!JSON.stringify(collector.status()).includes(fake));
  cancel.abort();
  await task;
});

test("local clients use the Codex rate-limit RPC and Claude SDK control requests without a prompt", {
  skip: process.platform === "win32" || !existsSync(source) && "Bundle the probe first", timeout: 15000,
}, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "local-collector-"));
  const bin = join(home, ".local/bin");
  const dir = join(home, "state");
  const reset = Math.floor(Date.now() / 1000) + 86400;
  await mkdir(bin, { recursive: true });
  await mkdir(dir);
  const cancel = new AbortController();
  t.after(async () => { cancel.abort(); await rm(home, { recursive: true, force: true }); });
  await writeFile(join(dir, "credentials.json"), JSON.stringify({ 
    USAGE_PROBE_CLAUDE_TOKEN: "", USAGE_PROBE_CODEX_TOKEN: "", USAGE_PROBE_OPENROUTER_KEY: "" }), { mode: 0o600 });
  await writeFile(join(bin, "codex"), `#!/bin/sh
if [ -f logout ]; then echo 'Not logged in' >&2; exit 1; fi
if [ "$*" = 'login status' ]; then echo 'Logged in using ChatGPT' >&2; exit 0; fi
[ "$*" = 'app-server --listen stdio://' ] || exit 2
read -r init || exit 1
printf '%s\\n' '{"id":1,"result":{}}'
read -r ready && read -r rpc || exit 1
if [ -f limited ]; then echo '{"id":2,"error":{"message":"429 Too Many Requests"}}'; exit 0; fi
case "$rpc" in *account/rateLimits/read*) :;; *) exit 2;; esac
printf '%s\\n' '{"method":"notice"}' '{"id":2,"result":{"rateLimits":{"secondary":{"windowDurationMins":10080,"resetsAt":${reset},"usedPercent":41}}}}'
`, { mode: 0o700 });
  await writeFile(join(bin, "claude"), `#!/bin/sh
if [ -f logout ]; then echo '{"loggedIn":false}'; exit 1; fi
if [ "$*" = 'auth status --text' ]; then echo 'Sign-in ends: between 2030-01-23 and 2030-01-26'; exit 0; fi
if [ "$*" = 'auth status --json' ]; then echo '{"authMethod":"claude.ai","loggedIn":true,"loginExpiresAt":"2030-01-26T09:00:00Z","email":"private@example.org"}'; exit 0; fi
[ ! -f legacy ] || exit 2
case "$*" in *--safe-mode*--no-session-persistence*--input-format*stream-json*--output-format*stream-json*" -p") :;; *) exit 3;; esac
read -r init || exit 1
case "$init" in *control_request*initialize*) :;; *) exit 4;; esac
echo '{"type":"control_response","response":{"subtype":"success","request_id":"1"}}'
read -r req || exit 1
case "$req" in *control_request*get_usage*skip_behaviors*true*) :;; *) exit 5;; esac
echo '{"type":"control_response","response":{"subtype":"success","request_id":"2","response":{"rate_limits_available":true,"rate_limits":{"seven_day":{"utilization":17,"resets_at":"${new Date(reset*1000).toISOString()}"}}}}}'
`, { mode: 0o700 });
  const collector = createCollector(dir, source, home, { fetch: async () => { throw new Error(); }, folders: [] });
  let stored: object = {};
  const task = collector.start(cancel.signal, { load: async () => stored, save: async (next) => { stored = next; } });
  for (let i = 0; i < 160 && !collector.status().last; i++) await wait(25);
  assert.deepEqual(collector.status().statuses, ["Claude SDK", "Codex CLI", "CLI not installed", "CLI not installed", "Antigravity CLI not installed", "Kimi Code sign-in not found", "Vibe CLI sign-in not found", "Cursor sign-in not found", "Kiro CLI sign-in not found", "Droid sign-in not found", "OpenCode sign-in not found", "Command Code sign-in not found", "Model Studio CLI sign-in not found", ...Array(4).fill("Not configured"), "Not configured"]);
  assert.deepEqual(collector.readings().map((m) => m.kind === "plan" && m.samples.at(-1)?.percent), [17,41]);
  assert.equal(collector.status().checks[0]?.renewBy, Date.parse("2030-01-23"));
  assert.ok(!(await readFile(join(dir, "collector.json"), "utf8")).includes("private@example.org"));
  await writeFile(join(dir, "logout"), "");
  const loggedOut = await collector.refresh();
  assert.deepEqual(loggedOut.checks.map(c => c.kind), ["login", "login", ...Array(11).fill("missing"), ...Array(5).fill("unknown")]);
  assert.ok(isStale(loggedOut.checks[0]!, Date.now()));
  assert.equal(collector.readings().length, 2);
  await rm(join(dir, "logout"));
  await writeFile(join(dir, "limited"), "");
  const limited = await collector.refresh();
  assert.deepEqual(limited.checks.map(c => c.kind), ["ok", "limited", ...Array(11).fill("missing"), ...Array(5).fill("unknown")]);
  assert.equal(authNotice(limited.checks[1]!, Date.now()), undefined);
  await rm(join(dir, "limited"));
  await writeFile(join(dir, "legacy"), "");
  const { execFileSync } = await import("node:child_process");
  const bridge = join(dir, "claude-statusline");
  execFileSync(bridge, { input: JSON.stringify({ transcript_path: "private", rate_limits: { seven_day: { used_percentage: 32, resets_at: reset } } }) });
  execFileSync(bridge, { input: "{}" });
  assert.ok(!(await readFile(join(dir, "claude-weekly.json"), "utf8")).includes("private"));
  await collector.refresh();
  assert.deepEqual(collector.readings().map((m) => m.kind === "plan" && m.samples.at(-1)?.percent), [32,41]);
  const off = await collector.toggle("claude", false);
  assert.deepEqual([off.enabled, off.statuses[0]], [[false, ...Array(17).fill(true)], "Off"]);
  assert.equal(collector.readings().length, 1);
  assert.deepEqual(JSON.parse(await readFile(join(dir, "collector.json"), "utf8")).disabled, ["claude"]);
  assert.equal((await collector.toggle("claude", true)).statuses[0], "Claude status line");
  assert.equal(collector.readings().length, 2);
  const claudeFound = (await collector.detect()).detected;
  assert.deepEqual(claudeFound.slice(0, 3), [true, true, false]);
  assert.equal((await collector.add("kiro", true)).added.filter(Boolean).length, 1);
  assert.equal((await collector.add("kiro", false)).added.filter(Boolean).length, 0);
  const keyed = await collector.setKey("zai", "saved-zai-key");
  assert.equal(keyed.keys.filter(Boolean).length, 1);
  assert.deepEqual(stored, { zai: "saved-zai-key" });
  assert.ok(!(await readFile(join(dir, "collector.json"), "utf8")).includes("saved-zai-key"));
  assert.ok(!JSON.stringify(keyed).includes("saved-zai-key"));
  await assert.rejects(collector.setKey("claude", "saved-zai-key"));
  assert.equal((await collector.setKey("zai", "")).keys.filter(Boolean).length, 0);
  assert.deepEqual(stored, {});
  cancel.abort();
  await task;
});

test("renewal reminder uses the early date, not the last possible expiration", () => {
  const expires = Date.parse("2030-01-26T18:00:00Z");
  const renewBy = renewalDate(expires, "Sign-in ends: between 2030-01-23 and 2030-01-26");
  const check = { ...initialCheck("claude"), expires, renewBy };
  assert.equal(authNotice(check, Date.parse("2030-01-21T23:59:59Z")), undefined);
  assert.match(authNotice(check, Date.parse("2030-01-22T00:00:00Z"))!, /Renew/);
  assert.equal(authNotice(check, expires), "Sign in again");
  assert.equal(renewalDate(expires, "unknown"), expires);
  assert.equal(authNotice(initialCheck("codex"), expires), undefined);
});

test("collector uses the native probe and passes only OS settings", () => {
  const win = process.platform === "win32";
  assert.equal(probeName, win ? "roam-usage.exe" : "roam-usage");
  assert.deepEqual(Object.keys(childEnv(systemPath)).sort(), win ? ["PATH", "SystemRoot"] : ["PATH"]);
});

test("installs and runs the bundled probe on this platform", {
  skip: !existsSync(source) && "Bundle the probe first", timeout: 20000,
}, async (t) => {
  const state = await mkdtemp(join(tmpdir(), "probe-collector-"));
  const home = await mkdtemp(join(tmpdir(), "probe-home-"));
  const cancel = new AbortController();
  const collector = createCollector(state, source, home, { fetch: async () => { throw new Error(); }, folders: [] });
  const task = collector.start(cancel.signal);
  t.after(async () => {
    cancel.abort();
    await task;
    await rm(state, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  });
  for (let i = 0; i < 100 && collector.status().health === "Starting"; i++) await new Promise((r) => setTimeout(r, 100));
  assert.match(collector.status().health, /^roam-usage \d+\.\d+\.\d+$/);
});
