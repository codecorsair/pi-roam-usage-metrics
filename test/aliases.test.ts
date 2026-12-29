import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { projectAlias } from "../aliases.ts";
import { scanLogs } from "../logs.ts";

test("account aliases are stable, seed-specific, and do not use the project label", () => {
  assert.equal(projectAlias("aaa", "other"), "Outside projects");
  assert.match(projectAlias("aaa", "id"), /^[A-Z][a-z]+ [A-Z][a-z]+ · [0-9A-Z]+$/);
  assert.notEqual(projectAlias("aaa", "id"), projectAlias("bbb", "id"));
  assert.notEqual(projectAlias("aaa", "id"), projectAlias("aaa", "id2"));
});

test("hidden log groups retain identity across reordered sources and ranges without sending names", async t => {
  const home = await mkdtemp(join(tmpdir(), "aliases-"));
  t.after(() => rm(home, { recursive:true, force:true }));
  const now = Date.now();
  const sources = ["private-a", "private-b"].map(name => ({ harness:"Pi" as const, path:join(home, name) }));
  for (const [index, source] of sources.entries()) {
    await mkdir(source.path);
    const lines = [{ type:"session", cwd:source.path }, {type:"message",timestamp:now - 10,message:{role:"assistant",usage:{input:index+1}}}];
    await writeFile(join(source.path,"example.jsonl"),lines.map(x=>JSON.stringify(x)).join("\n"));
  }
  const shown = await scanLogs(home, sources, now, "7 days");
  const hidden = await scanLogs(home, [...sources].reverse(), now, "All time", undefined, true);
  assert.equal(hidden.items.length, 2);
  assert.match(JSON.stringify(shown), /private-a/);
  assert.doesNotMatch(JSON.stringify(hidden), /private-/);
  assert.deepEqual(hidden.items.map(i=>[projectAlias("test",i.project.id),i.report.counts]),
    shown.items.reverse().map(i=>[projectAlias("test",i.project.id),i.report.counts]));
});
