import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";
import { readPortable, writePortable, type Row } from "../portable.ts";

const cli = fileURLToPath(new URL("../../../services/roam-usage/history.ts", import.meta.url));
const run = promisify(execFile);
async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "roam-archive-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const path = join(home, ".pi/agent/sessions");
  await mkdir(path, { recursive: true });
  const timestamp = Date.parse("2025-02-03T23:59:59.999Z");
  const entry = { type: "message", id: "private-id", timestamp, message: { role: "assistant", content: "private text", usage: { input: 12, output: 4 } } };
  const rows = [{ type: "session", cwd: "/private/folder", id: "private-session" }, entry, entry, { ...entry, timestamp: timestamp + 1, id: "another" }];
  await writeFile(join(path, "test.jsonl"), rows.map(r => JSON.stringify(r)).join("\n"));
  return { home, sources: [{ harness: "Pi" as const, path }], output: join(home, "export.gz") };
}

test("portable exports deduplicate, omit private fields and never overwrite", async t => {
  const options = await fixture(t);
  const result = await writePortable(options);
  const rows: Row[] = [];
  const summary = await readPortable(options.output, row => rows.push(row));
  assert.equal(summary.digest, result.digest);
  assert.equal(summary.records, 2);
  assert.equal(summary.tokens, 32);
  assert.equal(summary.unkeyed, 0);
  assert.equal(rows[0]?.project, "folder");
  if (process.platform !== "win32") assert.equal((await stat(options.output)).mode & 0o777, 0o600);
  const bytes = await readFile(options.output);
  assert.doesNotMatch(gunzipSync(bytes).toString(), /private/);
  await assert.rejects(writePortable(options), { code: "EEXIST" });
  assert.deepEqual(await readFile(options.output), bytes);
});

test("portable rejects extra fields, unsafe labels, invalid counts, tampering and truncated input", async t => {
  const options = await fixture(t);
  await writePortable(options);
  const file = options.output;
  const data = await readFile(file);
  const [head, first, second, footer] = gunzipSync(data).toString().split("\n") as [string, string, string, string];
  for (const invalid of [data.subarray(0, -5), gzipSync(`${head}\n${first}\n${second}\n`), gzipSync(`${head}\n${second}\n${first}\n${footer}\n`)]) {
    await writeFile(file, invalid);
    await assert.rejects(readPortable(file));
  }
  const row = JSON.parse(first);
  for (const change of [{ text: "private" }, { key: "private" }, { project: "/path/to/project" }, { harness: "unknown" }, { counts: { ...row.counts, input: -1 } }]) {
    const body = `${JSON.stringify({ ...row, ...change })}\n${second}\n`;
    const digest = createHash("sha256").update(body).digest("hex");
    await writeFile(file, gzipSync(`${head}\n${body}${JSON.stringify({ ...JSON.parse(footer), digest })}\n`));
    await assert.rejects(readPortable(file));
  }
});

test("history CLI streams gzip only, includes whole UTC dates, anonymizes and validates", async t => {
  const { home, output, sources } = await fixture(t);
  const { stdout, stderr } = await run(process.execPath, [cli, "export", "--all", "--home", home, "--since", "2025-02-03", "--until", "2025-02-03", "--anonymize-projects", "-o", "-"], { encoding: "buffer" });
  assert.equal(JSON.parse(stderr.toString()).records, 1);
  assert.doesNotMatch(gunzipSync(stdout).toString(), /folder|private/);
  await writeFile(output, stdout);
  assert.equal(JSON.parse((await run(process.execPath, [cli, "inspect", output])).stdout).tokens, 16);
  assert.equal(JSON.parse((await run(process.execPath, [cli, "validate", output])).stdout).valid, true);
  await assert.rejects(run(process.execPath, [cli, "export", "--directory", sources[0]!.path, "--harness", "pi,codex", "-o", "-"]));
});

test("readable export aliases group by directory, not basename, and are not persisted", async t => {
  const options = await fixture(t);
  const path = options.sources[0]!.path;
  const message = (id: string) => ({ type: "message", id, timestamp: 1700000000000,
    message: { role: "assistant", usage: { input: 1 } } });
  const source = ["/private/one/shared", "/private/two/shared", "/private/one/shared"].flatMap((cwd, i) =>
    [{ type: "session", cwd, id: String(i) }, message(String(i))]);
  await writeFile(join(path, "test.jsonl"), source.map(row => JSON.stringify(row)).join("\n"));
  async function labels(output: string) {
    await writePortable({ ...options, output, anonymize: true });
    const names: string[] = [];
    const summary = await readPortable(output, row => names.push(row.project));
    assert.equal(summary.projects, 2);
    assert.equal(names[0], names[2]);
    assert.notEqual(names[0], names[1]);
    for (const name of names) assert.match(name, /^[A-Z][a-z]+ [A-Z][a-z]+-[0-9A-Z]{4,5}$/);
    assert.doesNotMatch(gunzipSync(await readFile(output)).toString(), /private|shared/);
    return names;
  }
  assert.notDeepEqual(await labels(options.output), await labels(options.output + ".second"));
});
