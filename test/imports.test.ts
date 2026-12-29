import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createImports } from "../imports.ts";
import { writePortable } from "../portable.ts";
import { visitLogs } from "../logs.ts";

async function setup(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "usage-import-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const path = join(home, "logs"), output = join(home, "test.gz"), dir = join(home, "private");
  await mkdir(path);
  const message = { type: "message", timestamp: Date.now() - 1000,
    message: { role: "assistant", content: "private message", model: "test", provider: "provider", usage: { input: 1, output: 3 } } };
  await writeFile(join(path, "pi.jsonl"), JSON.stringify(message) + "\n");
  await writePortable({ home, sources: [{ harness: "Pi", path }], output });
  const bytes = await readFile(output);
  const store = createImports(dir);
  async function upload(data = bytes) {
    const { id } = await store.start({});
    for (let offset = 0; offset < data.length; offset += 60) {
      const chunk = data.subarray(offset, offset + 60);
      assert.deepEqual(await store.chunk({ id, offset, data: chunk.toString("base64") }), { offset: offset + chunk.length });
    }
    return { id, name: "History", replace: "", enabled: true };
  }
  return { home, dir, store, upload, bytes };
}

test("preview stays private, save publishes sanitized sources, and replacements are atomic", { skip: process.platform === "win32" }, async (t) => {
  const { home, dir, store, upload } = await setup(t);
  const first = await upload();
  await assert.rejects(store.save(first));
  const summary = await store.preview(first);
  assert.equal(summary.tokens, 4);
  assert.deepEqual(await store.sources(), []);
  await assert.rejects(store.chunk({ ...first, offset: 0, data: "eA==" }));
  const saved = await store.save(first);
  assert.equal(saved.items[0]?.digest, summary.digest);
  const sources = await store.sources();
  assert.equal(sources[0]?.harness, "Pi");
  const file = join(sources[0]!.path, "0", "usage.jsonl");
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal((await stat(dir)).mode & 0o777, 0o700);
  assert.ok(!(await readFile(file, "utf8")).includes("private message"));
  let total = 0;
  await visitLogs(home, sources, Date.now(), (_, row) => { total += row.counts.total; return true; });
  assert.equal(total, 4);
  const second = await upload();
  await store.preview(second);
  await assert.rejects(store.save(second), /already imported/);
  await assert.rejects(store.save({ ...second, replace: "../../unknown" }));
  assert.deepEqual(await store.list(), saved);
  await store.save({ ...second, name: "Backup", enabled: false, replace: first.id });
  await assert.rejects(stat(file));
  const reopened = createImports(dir);
  assert.deepEqual(await reopened.sources(), []);
  assert.equal((await reopened.list()).items[0]?.name, "Backup");
  await reopened.change({ id: second.id, action: "enable" });
  assert.equal((await reopened.sources()).length, 1);
  await reopened.change({ id: second.id, action: "disable" });
  assert.deepEqual(await reopened.sources(), []);
  assert.deepEqual(await reopened.change({ id: second.id, action: "remove" }), { items: [] });
  assert.deepEqual(await readdir(dir), ["index.json"]);
});

test("rejects corruption and invalid chunks, bounds uploads, and cleans abandoned files", { skip: process.platform === "win32" }, async (t) => {
  const { dir, store, upload, bytes, home } = await setup(t);
  const broken = await upload(bytes.subarray(0, -4));
  await assert.rejects(store.preview(broken));
  assert.deepEqual(await readdir(dir), []);
  const active = await store.start();
  await assert.rejects(store.chunk({ ...active, data: "???", offset: 0 }));
  await assert.rejects(store.chunk({ ...active, data: "eA==", offset: 1 }));
  await assert.rejects(store.chunk({ ...active, data: Buffer.alloc(1024 ** 2 + 1).toString("base64"), offset: 0 }));
  const write = () => store.chunk({ ...active, data: "eA==", offset: 0 });
  assert.deepEqual((await Promise.allSettled([write(), write()])).map(r => r.status), ["fulfilled", "rejected"]);
  await store.start(); await store.start();
  await assert.rejects(store.start());
  await store.cancel(active);
  await assert.rejects(write());
  assert.deepEqual(await createImports(dir).list(), { items: [] });
  assert.deepEqual(await readdir(dir), []);
  const link = join(home, "alias");
  await symlink(dir, link);
  await assert.rejects(createImports(link).start());
});

test("overlapping live directories and imported snapshots count stable IDs once", { skip: process.platform === "win32" }, async (t) => {
  const { home, store } = await setup(t);
  const path = join(home, "keyed");
  await mkdir(path);
  const source = { harness: "Pi" as const, path };
  const output = join(home, "keyed.gz");
  await writeFile(join(path, "session.jsonl"), JSON.stringify({ type: "message", timestamp: Date.now() - 100,
    message: { role: "assistant", responseId: "stable", usage: { input: 12, output: 3 } } }));
  await writePortable({ home, sources: [source], output });
  const { id } = await store.start();
  await store.chunk({ id, offset: 0, data: (await readFile(output)).toString("base64") });
  await store.preview({ id });
  await store.save({ id, replace: "", name: "Remote", enabled: true });
  for (const sources of [[source, ...await store.sources()], [...await store.sources(), source]]) {
    let total = 0;
    await visitLogs(home, sources, Date.now(), (_, row) => { total += row.counts.total; return true; });
    assert.equal(total, 15);
  }
});

test("Windows disables private uploads without disabling directory scans", { skip: process.platform !== "win32" }, async t => {
  const home = await mkdtemp(join(tmpdir(), "usage-import-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = createImports(join(home, "private"));
  assert.deepEqual(await store.sources(), []);
  assert.deepEqual(await store.list(), { items: [] });
  await assert.rejects(store.start(), /unavailable on Windows/);
  assert.deepEqual(await readdir(home), []);
});
