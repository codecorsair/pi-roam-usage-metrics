import { strict as assert } from "node:assert";
import { test } from "node:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_PATHS, type Source } from "../sources.ts";
import { checkSource, scanLogs } from "../logs.ts";

test("harness presets use standard session directories", () => {
  assert.equal(DEFAULT_PATHS["Codex"], "~/.codex/sessions");
  assert.equal(DEFAULT_PATHS["Claude Code"], "~/.claude/projects");
  assert.equal(DEFAULT_PATHS["Pi"], "~/.pi/agent/sessions");
  assert.equal(DEFAULT_PATHS["OMP"], "~/.omp/agent/sessions");
});

test("scan deduplicates streamed records, excludes linked files, and returns aggregates only", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "metrics-logs-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const sources: Source[] = [];
  const timestamp = Date.now() - 1000;
  const add = async (harness: Source["harness"], rows: object[]) => {
    const path = DEFAULT_PATHS[harness];
    sources.push({ harness, path });
    const dir = join(home, path.slice(2));
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "example.jsonl"), rows.map((row) => JSON.stringify({ timestamp, ...row })).join("\n"));
    return dir;
  };
  const claude = { type: "assistant", cwd: "/secret/work", message: { id: "id", content: "secret\u2028text\u2029more", usage: {
    input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 7, cache_creation_input_tokens: 3,
  } } };
  const folder = await add("Claude Code", [claude, claude]);
  const event = { type: "event_msg", payload: { type: "token_count", info: { last_token_usage: {
    input_tokens: 12, cached_input_tokens: 10, output_tokens: 2, reasoning_output_tokens: 1,
  }, total_token_usage: { total_tokens: 500 } } } };
  await add("Codex", [{ type: "turn_context", payload: { model: "test" } }, event, event]);
  const assistant = { type: "message", message: { role: "assistant", content: "secret", usage: { input: 1, output: 2, cost: { total: 4 } } } };
  await add("Pi", [assistant]);
  await add("OMP", [assistant, { type: "model_usage", usage: { totalTokens: 300 } }]);
  await writeFile(join(home, "outside"), JSON.stringify({ ...claude, requestId: "other", timestamp }));
  if (process.platform !== "win32") await symlink(join(home, "outside"), join(folder, "link.jsonl"));
  assert.equal((await checkSource(home, "~/missing")).status, "missing");
  assert.equal((await checkSource(home, "~/")).status, "invalid");
  assert.equal((await checkSource(home, folder)).status, "ok");
  const result = await scanLogs(home, [...sources, ...sources], Date.now(), "7 days");
  assert.equal(result.files, 4);
  assert.equal(result.skipped, 0);
  assert.deepEqual(result.items.map(({ report }) => report.counts.total), [17, 14, 3, 3]);
  assert.equal(result.items[1]?.report.counts.input, 2);
  assert.equal(result.items[3]?.report.counts.cost, 4);
  assert.ok(!JSON.stringify(result).includes("secret"));
});

test("Meta Muse and Google CLI presets read native histories without double counting", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "metrics-presets-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const timestamp = new Date(Date.now() - 5000).toISOString();
  const gemini = { type: "gemini", id: "g1", timestamp, tokens: { input: 15, cached: 10, output: 3, thoughts: 2, total: 20 } };
  const sources: Source[] = [];
  async function file(harness: Source["harness"], name: string, record: object) {
    const path = DEFAULT_PATHS[harness];
    sources.push({ harness, path });
    const target = join(home, path.slice(2), name);
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, JSON.stringify(record));
  }
  await file("Meta Muse Code", "2026/12/17/example/session.jsonl", { recorded_at: timestamp, payload: { event: {
    kind: "model_completed", model: "muse", usage: { input_tokens: 20, cache_read_tokens: 15, output_tokens: 3, reasoning_tokens: 1 },
  } } });
  await file("Google Antigravity CLI", "example/.system_generated/logs/transcript.jsonl", {
    type: "PLANNER_RESPONSE", created_at: timestamp, input_tokens: 10, cache_read_tokens: 50, output_tokens: 5,
  });
  await file("Google Gemini CLI", "work/chats/session-example.jsonl", gemini);
  await file("Google Gemini CLI", "work/chats/session-example.json", { messages: [gemini, { ...gemini, id: "g2" }] });
  const result = await scanLogs(home, sources, Date.now(), "All time");
  assert.equal(result.skipped, 0);
  assert.deepEqual(result.items.map(({ report }) => [report.counts.input, report.counts.total]), [[5, 23], [10, 65], [10, 40]]);
});

test("a usage export works in any explicitly configured directory", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "metrics-custom-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, "old-history"));
  const now = Date.now();
  await writeFile(join(home, "old-history", "usage.jsonl"), JSON.stringify({
    type: "usage-export-v1", timestamp: now, harness: "Pi", project: "sample", counts: { input: 3, output: 2, total: 5 },
  }));
  assert.equal((await scanLogs(home, [], now, "All time")).items.length, 0);
  const result = await scanLogs(home, [{ harness: "Pi", path: "~/old-history" }], now, "All time");
  assert.equal(result.items[0]?.report.counts.total, 5);
});

test("home aliases cannot turn a scan into a home-directory scan", async t => {
  const dir = await mkdtemp(join(tmpdir(), "usage-paths-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const home = join(dir, "real home"), alias = join(dir, "linked home");
  await mkdir(join(home, "logs"), { recursive: true });
  await symlink(home, alias, process.platform === "win32" ? "junction" : "dir");
  assert.equal((await checkSource(alias, "~/")).status, "invalid");
  assert.equal((await checkSource(alias, join("~", "logs"))).status, "ok");
  assert.equal((await checkSource(alias, home)).status, "invalid");
});
