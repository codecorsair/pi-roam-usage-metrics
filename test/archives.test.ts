import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { archivePage } from "../archives.ts";

test("archive usage is scoped to owner-created archived sessions and returns no transcript", async () => {
  const dir = await mkdtemp(join(tmpdir(), "usage-archive-"));
  const id = "11111111-1111-1111-1111-111111111111";
  try {
    await mkdir(join(dir, "server"));
    await mkdir(join(dir, "workers", id), { recursive: true });
    const index = new DatabaseSync(join(dir, "server", "store.sqlite"));
    index.exec(`CREATE TABLE "pi.things.store:pi.things.workspaces" (workspace, parent, kind, name, madeByKey, archived);
      INSERT INTO "pi.things.store:pi.things.workspaces" VALUES
      ('project',NULL,'pi.coding.project','Test project','person/me',0),
      ('${id}','project','pi.sessions.session','Private title','person/me',1),
      ('other','project','pi.sessions.session','Other owner','person/other',1),
      ('active','project','pi.sessions.session','Not archived','person/me',0);`);
    index.close();
    const db = new DatabaseSync(join(dir, "workers", id, "store.sqlite"));
    db.exec(`CREATE TABLE "pi.harness.durable:entries"(record);
      CREATE TABLE chord_documents(id,kind,retired_at); CREATE TABLE chord_revisions(document_id,kind,content);
      INSERT INTO chord_documents VALUES (1,'pi.usage',NULL);`);
    const now = Date.now();
    const usage = { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12, cost: { total: 0.1 } };
    const message = { role: "assistant", timestamp: now, model: "b", provider: "a", usage, content: "Private message" };
    db.prepare('INSERT INTO "pi.harness.durable:entries" VALUES (?)').run(JSON.stringify({ model: [message] }));
    db.prepare("INSERT INTO chord_revisions VALUES (1,'base',?)").run(JSON.stringify({ models: { "a/b": { ...usage, input: 13, totalTokens: 15 } } }));
    db.close();
    const all = await archivePage(dir, "me", "All time", now, "");
    assert.equal(all.items.length, 1);
    assert.equal(all.skipped, 0);
    assert.equal(all.items[0]?.project.name, "Test project");
    assert.equal(all.items[0]?.report.counts.total, 15);
    assert.equal(all.items[0]?.report.days[0]?.tokens, 12);
    assert.equal(JSON.stringify(all).includes("Private"), false);
    assert.equal((await archivePage(dir, "me", "24 hours", now, "")).items[0]?.report.counts.total, 12);
    assert.deepEqual((await archivePage(dir, "guest", "All time", now, "")).items, []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
