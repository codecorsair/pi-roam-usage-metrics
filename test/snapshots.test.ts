import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtemp, rm, writeFile, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DAY, forecast, parseMeters, type Plan } from "../model.ts";
import { readSnapshots } from "../snapshots.ts";

test("snapshot folder accepts only normalized records, ignores links, and never returns arbitrary fields", async () => {
  const dir = await mkdtemp(join(tmpdir(), "usage-metrics-"));
  const now = Date.now();
  try {
    const sample = { version: 1, kind: "plan", name: "Claude", at: now, resets: now + DAY, percent: 63, extra: "private" };
    await writeFile(join(dir, "1.json"), JSON.stringify(sample));
    await writeFile(join(dir, "2.json"), JSON.stringify({ ...sample, at: now - DAY, percent: 47 }));
    await writeFile(join(dir, "garbage.json"), "broken");
    if (process.platform !== "win32") await symlink(join(dir, "1.json"), join(dir, "3.json"));
    const { meters, rejected } = await readSnapshots(dir, now);
    assert.equal(rejected, true);
    assert.equal(meters.includes("private"), false);
    const result = parseMeters(JSON.parse(meters))!;
    assert.equal(result.length, 1);
    assert.deepEqual(forecast(result[0] as Plan, now), { kind: "end", stage: "24h+ trend", percent: 79 });
  } finally { await rm(dir, { recursive: true, force: true }); }
});
