import { sessionOf, type WorkspaceId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { useAction, useHeld, useMe, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useState } from "react";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import { projectAlias } from "./aliases.ts";
import { ProjectPrivacyPreference, Directories, LogUsage, ArchiveUsage, SessionUsage } from "./contract.ts";
import { type Range, type Report } from "./model.ts";

export type Project = { id: string; name: string };
type Job = { id: WorkspaceId; kind: "place" | "session"; project: Project };
type Result = { job: Job; children?: Job[]; report?: Report };
export type Finished = { project: Project; report: Report };
const READ = ["children"] as const;
const PROJECT_KIND = "pi.coding.project";
const BATCH = 4;
const MAX_JOBS = 500;

/** Traverse readable workspaces in small batches, releasing their holds as each job completes. */
export type ScanState = { logs: LogState; reports: Finished[]; archived: number; archiveError: boolean; pending: number; skipped: number; maxed: boolean };
export function Scan({ root, now, range, children }: {
  root: WorkspaceId; now: number; range: Range;
  children: (state: ScanState) => React.ReactNode;
}) {
  // usePreference defaults to off while connecting. Do not flash real names during that gap.
  const hold = useHeld(MyPreferences, { key: ProjectPrivacyPreference.name }, ["current"] as const);
  const privacy = hold.kind === "ready" ? readPreferenceValue(ProjectPrivacyPreference, hold.held.data.current) : undefined;
  const hideNames = privacy?.enabled ?? true;
  const logs = useLogs(now, range, hideNames);
  const archive = useArchive(now, range, hideNames);
  const [state, set] = useState(() => ({
    pending: [{ id: root, kind: "place", project: { id: "other", name: "Outside projects" } }] as Job[],
    reports: [] as Finished[], skipped: 0, seen: new Set([root]), maxed: false,
  }));
  const finish = useCallback(({ job, children, report }: Result) => set((before) => {
    if (!before.pending.some(({ id }) => id === job.id)) return before;
    const pending = before.pending.filter(({ id }) => id !== job.id);
    const seen = new Set(before.seen);
    let maxed = before.maxed;
    for (const next of children ?? []) {
      if (seen.has(next.id)) continue;
      if (seen.size >= MAX_JOBS) { maxed = true; break; }
      seen.add(next.id);
      pending.push(next);
    }
    return { pending, seen, maxed, reports: report ? [...before.reports, { project: job.project, report }] : before.reports,
      skipped: before.skipped + Number(!report && !children) };
  }), []);
  const archived = archive.items.filter(({ session }) => !state.seen.has(session as WorkspaceId));
  const reports = [...state.reports, ...archived, ...logs.items];
  const visible = hideNames ? reports.map(({ project, report }) => ({
    project: { id: project.id, name: privacy ? projectAlias(privacy.seed, project.id) : "Project" }, report,
  })) : reports;
  return <>{state.pending.slice(0, BATCH).map((job) => job.kind === "place"
    ? <Place key={job.id} job={job} finish={finish} />
    : <Session key={job.id} job={job} finish={finish} range={range} now={now} />)}
    {children({ ...state, logs, reports: visible, archived: archived.length,
      skipped: state.skipped + archive.skipped, archiveError: archive.error, pending: state.pending.length + Number(archive.loading) + Number(logs.loading) })}</>;
}

function useTimeout(job: Job, finish: (result: Result) => void) {
  useEffect(() => {
    const timeout = setTimeout(() => finish({ job }), 30_000);
    return () => clearTimeout(timeout);
  }, [job, finish]);
}

function Place({ job, finish }: { job: Job; finish: (result: Result) => void }) {
  const hold = useWorkspace(job.id, READ);
  useTimeout(job, finish);
  useEffect(() => {
    if (hold.kind === "loading") return;
    if (hold.kind !== "ready") { finish({ job }); return; }
    finish({ job, children: hold.held.data.children.rows.flatMap((row): Job[] => {
      if (row.kind === SessionWorkspace.name) return row.presence.kind === "present"
        ? [{ id: row.workspace, kind: "session", project: job.project }] : [];
      if (row.leaf) return [];
      const project = row.kind === PROJECT_KIND ? { id: row.workspace, name: row.name } : job.project;
      return [{ id: row.workspace, kind: "place", project }];
    }) });
  }, [hold, job, finish]);
  return null;
}

function Session({ job, finish, now, range }: { job: Job; finish: (result: Result) => void; now: number; range: Range }) {
  const hold = useHeld(SessionUsage, { session: sessionOf(job.id) }, []);
  const read = hold.kind === "ready" ? hold.held.can.read : undefined;
  const { overlap } = useAction(read);
  useTimeout(job, finish);
  useEffect(() => {
    if (hold.kind === "loading") return;
    if (!read) { finish({ job }); return; }
    const abort = new AbortController();
    void overlap((ctx) => read.summarize({ now, range }, withAbortSignal(abort.signal, ctx))).then((result) => {
      if (!abort.signal.aborted) finish(result.kind === "done" ? { job, report: result.value } : { job });
    });
    return () => abort.abort();
  }, [hold.kind, read, overlap, job, finish, now, range]);
  return null;
}

function useArchive(now: number, range: Range, hideNames: boolean) {
  const hold = useHeld(ArchiveUsage, {}, []);
  const plain = hold.kind === "ready" ? hold.held.plain : undefined;
  const { overlap } = useAction(plain);
  const empty = { items: [] as (Finished & { session: string })[], skipped: 0, error: false, loading: true };
  const [state, set] = useState(empty);
  useEffect(() => {
    if (!plain) return;
    const abort = new AbortController();
    void overlap(async (ctx) => {
      const context = withAbortSignal(abort.signal, ctx);
      let after = "";
      const items: (Finished & { session: string })[] = [];
      let skipped = 0;
      do {
        const page = await plain.page({ range, now, after, hideNames }, context);
        items.push(...page.items);
        skipped += page.skipped;
        after = page.next;
      } while (after && !abort.signal.aborted);
      return { items, skipped };
    }).then((result) => {
      if (!abort.signal.aborted) set({ ...(result.kind === "done" ? result.value : { items: [], skipped: 0 }),
        loading: false, error: result.kind !== "done" });
    });
    return () => abort.abort();
  }, [plain, overlap, now, range, hideNames]);
  return plain ? state : { ...empty, loading: hold.kind === "loading", error: hold.kind === "failed" };
}

export type LogState = { items: Finished[]; files: number; skipped: number; limited: boolean; loading: boolean; error: boolean; empty: boolean };
const noLogs: LogState = { items: [], files: 0, skipped: 0, limited: false, loading: false, error: false, empty: false };
function useLogs(now: number, range: Range, hideNames: boolean): LogState {
  const [sources] = usePreference(Directories);
  const hold = useHeld(LogUsage, {}, []);
  const plain = hold.kind === "ready" ? hold.held.plain : undefined;
  const { overlap } = useAction(plain);
  const me = useMe();
  const owner = me?.kind === "person" && me.owner;
  const [revision, bump] = useState(0);
  useEffect(() => {
    const changed = () => bump((n) => n + 1);
    window.addEventListener("jbcode.usage-metrics.imports-changed", changed);
    return () => window.removeEventListener("jbcode.usage-metrics.imports-changed", changed);
  }, []);
  const [state, set] = useState(noLogs);
  useEffect(() => {
    if (!plain || !owner) return;
    const abort = new AbortController();
    set({ ...noLogs, loading: true });
    void overlap((ctx) => plain.scan({ now, range, sources, hideNames }, withAbortSignal(abort.signal, ctx))).then((result) => {
      if (!abort.signal.aborted) set(result.kind === "done" ? { ...noLogs, ...result.value, empty: sources.length > 0 && !result.value.files } : { ...noLogs, error: true });
    });
    return () => abort.abort();
  }, [plain, sources, overlap, now, range, revision, owner, hideNames]);
  if (!owner) return noLogs;
  return plain ? state : { ...noLogs, loading: hold.kind === "loading", error: hold.kind !== "loading" };
}
