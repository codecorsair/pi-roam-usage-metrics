import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import { add, countsOf, type Counts, type Range, type Report, track, useLedger, zero } from "./model.ts";

// Roam 1.10 stops archived workers. Only use the owner's own archived sessions,
// never an arbitrary session or filesystem path supplied by a page.
const workspaces = '"pi.things.store:pi.things.workspaces"';
const pageSize = 8;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const fields = (path: string) => ["input", "output", "cacheRead", "cacheWrite", "totalTokens", "cost.total"]
  .map((key) => `json_extract(m.value, '${path}.${key}') AS "${key}"`).join(", ");

function measured(row: Record<string, unknown>): Counts {
  function value(key: string) {
    const n = row[key];
    if (typeof n !== "number" || !Number.isFinite(n) || n < 0) throw new Error("Unknown usage schema");
    return n;
  }
  return countsOf({ input: value("input"), output: value("output"), cacheRead: value("cacheRead"),
    cacheWrite: value("cacheWrite"), totalTokens: value("totalTokens"), cost: { total: value("cost.total") } });
}

async function summarize(path: string, now: number, range: Range, signal?: AbortSignal) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA query_only=ON; BEGIN");
    const aggregate = track(range, now);
    // Entries are stored once globally, even if a fork inherits the same history.
    const entries = db.prepare(`SELECT json_extract(m.value, '$.timestamp') AS at,
      json_extract(m.value, '$.provider') AS provider, json_extract(m.value, '$.model') AS model,
      ${fields("$.usage")} FROM "pi.harness.durable:entries" e, json_each(e.record, '$.model') m
      WHERE json_extract(m.value, '$.role') = 'assistant'`);
    let rows = 0;
    for (const item of entries.iterate()) {
      if (++rows % 50 === 0) await setImmediate(undefined, { signal });
      aggregate.record(Number(item.at), measured(item), String(item.provider), String(item.model));
    }
    const report = aggregate.report();
    if (range !== "All time") return report;
    const ledger = new Map<string, Counts>();
    const query = db.prepare(`SELECT m.key AS model, ${fields("$")}
      FROM chord_documents d JOIN chord_revisions r ON r.document_id=d.id,
      json_each(r.content, '$.models') m WHERE d.kind='pi.usage' AND d.retired_at IS NULL AND r.kind='base'`);
    for (const item of query.iterate()) {
      const key = String(item.model);
      const sum = ledger.get(key) ?? zero();
      add(sum, measured(item));
      ledger.set(key, sum);
    }
    if (!ledger.size && report.counts.total) return { ...report, limited: true };
    return useLedger(report, ledger);
  } finally { db.close(); }
}

export type ArchivedSummary = { session: string; project: { id: string; name: string }; report: Report };
export async function archivePage(dir: string, person: string, range: Range, now: number, after: string, signal?: AbortSignal) {
  const index = new DatabaseSync(join(dir, "server", "store.sqlite"), { readOnly: true });
  const items: ArchivedSummary[] = [];
  let skipped = 0;
  try {
    const sessions = index.prepare(`SELECT workspace, parent FROM ${workspaces}
      WHERE archived=1 AND kind='pi.sessions.session' AND madeByKey=? AND workspace>? ORDER BY workspace LIMIT ?`)
      .all(`person/${person}`, after, pageSize + 1);
    const parent = index.prepare(`SELECT workspace, parent, kind, name FROM ${workspaces} WHERE workspace=?`);
    for (const session of sessions.slice(0, pageSize)) {
      await setImmediate(undefined, { signal });
      const id = String(session.workspace);
      if (!uuid.test(id)) { skipped++; continue; }
      let project = { id: "other", name: "Outside projects" };
      let next = session.parent;
      const seen = new Set<string>();
      while (typeof next === "string" && !seen.has(next)) {
        seen.add(next);
        const place = parent.get(next);
        if (place?.kind === "pi.coding.project") { project = { id: next, name: String(place.name) }; break; }
        next = place?.parent;
      }
      try {
        const report = await summarize(join(dir, "workers", id, "store.sqlite"), now, range, signal);
        items.push({ session: id, project, report });
      } catch { signal?.throwIfAborted(); skipped++; }
    }
    return { items, skipped, next: sessions.length > pageSize ? String(sessions[pageSize - 1]!.workspace) : "" };
  } finally { index.close(); }
}
