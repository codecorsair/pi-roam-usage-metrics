import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DAY, HOUR, forecast } from "../model.ts";
import { passivePlans, weeklyReading } from "../passive.ts";

const now = Math.floor(Date.now() / 1000) * 1000;
const reset = now + DAY;
function codex(percent: number, at = now, resets = reset, minutes = 10080, id = "codex") {
  return { type: "event_msg", timestamp: new Date(at).toISOString(), payload: { type: "token_count", rate_limits: {
    limit_id: id, primary: { window_minutes: 300, used_percent: 99, resets_at: reset / 1000 },
    secondary: { window_minutes: minutes, used_percent: percent, resets_at: resets / 1000 },
  } } };
}

test("only explicit current account-wide quota events, not content or other windows", () => {
  assert.deepEqual(weeklyReading("Codex", codex(37), now), { percent: 37, at: now, resets: reset });
  for (const event of [codex(101), codex(-1), codex(20, now + 1), codex(37, now - DAY, now), codex(4, now, now + 8 * DAY),
    codex(12, now, reset, 300), codex(3, now, reset, 10080, "code_review"), { ...codex(45), type: "message" }]) {
    assert.equal(weeklyReading("Codex", event, now), undefined);
  }
  const claude = { type: "rate_limit_event", timestamp: now, rate_limit_info: { rateLimitType: "seven_day", resetsAt: reset / 1000, utilization: 0.45 } };
  assert.deepEqual(weeklyReading("Claude Code", claude, now), { percent: 45, at: now, resets: reset });
  assert.equal(weeklyReading("Claude Code", { ...claude, timestamp: undefined }, now), undefined);
  assert.equal(weeklyReading("Pi", codex(37), now), undefined);
});

test("passive scan keeps folders separate and reconstructs forecasts without returning transcripts", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "passive-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  for (const dir of ["a", "b"]) await mkdir(join(home, dir));
  await writeFile(join(home, "a", "session.jsonl"), [codex(35), codex(25, now - 8 * HOUR), codex(35), { content: "private" }].map((e) => JSON.stringify(e)).join("\n"));
  await writeFile(join(home, "b", "usage.jsonl"), JSON.stringify({ type: "quota-export-v1", harness: "Codex", timestamp: now, percent: 90, resets: reset }));
  if (process.platform !== "win32") await symlink(join(home, "b", "usage.jsonl"), join(home, "a", "linked.jsonl"));
  const result = await passivePlans(home, [{ harness: "Codex", path: "~/a" }, { harness: "Codex", path: "~/b" }], now);
  assert.equal(result.partial, false);
  assert.deepEqual(result.plans.map((p) => p.samples.map((s) => s.percent)), [[25, 35], [90]]);
  assert.deepEqual(forecast(result.plans[0]!, now), { kind: "end", stage: "Observed pace", percent: 65 });
  assert.ok(!JSON.stringify(result).includes("private"));
  assert.equal((await passivePlans(home, [], now)).plans.length, 0);
});
