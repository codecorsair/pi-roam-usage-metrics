import { useId, useMemo, useState } from "react";
import { add, type Counts, type Meter, type Metric, forecast, meterPercent, type Range, RANGES, timeline, zero } from "./model.ts";
import { type Check, isStale } from "./health.ts";
import { Brand, Icon } from "./icons.tsx";
import { useProviderName } from "./connections.tsx";
import { Calendar } from "./calendar.tsx";
import type { LogState, Finished } from "./scan.tsx";
import css from "./web.module.css";

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const money = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" });
const date = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const shortDate = (at: number) => new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const period = (at: number, range: Range) => new Date(at).toLocaleString(undefined, range === "All time"
  ? { month: "short", year: "2-digit", timeZone: "UTC" }
  : range === "24 hours" ? { hour: "numeric", timeZone: "UTC" } : { month: "short", day: "numeric", timeZone: "UTC" });
const labels: Record<Metric, string> = { total: "Total tokens", input: "Input", output: "Output", cacheRead: "Cache read", cacheWrite: "Cache write", cost: "Est. API value" };
const metrics = ["total", "input", "output", "cacheRead", "cacheWrite", "cost"] as const;
const number = (metric: Metric, n: number) => metric === "cost" ? money.format(n) : compact.format(n);

export function MeterRows({ meters, now, checks = [], full = false }: { checks?: Check[]; meters: readonly Meter[]; now: number; full?: boolean }) {
  return <div className={css.meters}>{meters.map((meter) => {
    const used = meterPercent(meter);
    const outdated = checks.some((c) => meter.id === `managed-${c.provider}` && isStale(c, now));
    const projection = !outdated && meter.kind === "plan" ? forecast(meter, now) : undefined;
    const note = meter.kind === "api" ? `${money.format(meter.spent)} of ${money.format(meter.budget)}`
      : now >= meter.resets ? "Window reset · update needed"
      : projection?.kind === "exhausted" ? "Quota used"
      : projection?.kind === "runout" ? `${projection.stage} · ${projection.at <= now ? "may be out now" : `may run out ${shortDate(projection.at)}`}`
      : projection?.kind === "end" ? `${projection.stage} · ~${projection.percent}% by reset`
      : "Waiting for a current weekly reading";
    const measured = meter.kind === "plan" ? meter.samples.at(-1)?.at : meter.at;
    const stale = meter.kind === "plan" && now >= meter.resets;
    return <div className={css.meter} key={meter.id}>
      <div className={css.line}><strong className={css.withIcon}><Brand label={meter.name} provider={meter.provider} />{meter.name}</strong><b>{stale ? "—" : `${Math.round(used)}%`}</b></div>
      <div className={css.track} role="meter" aria-label={meter.name} aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={stale ? undefined : Math.min(used, 100)} aria-valuetext={stale ? "Requires update" : `${Math.round(used)}% used`}>
        <span className={!stale && (used >= 90 || projection?.kind === "runout") ? css.warn : undefined} style={{ width: `${stale ? 0 : Math.min(used, 100)}%` }} />
      </div>
      <small>{outdated && !stale ? <span className={css.caution}>Stale · last reading {measured ? date(measured) : "unavailable"}</span> : note}</small>
      {full && <small>{meter.kind === "plan" ? `Resets ${date(meter.resets)} · ` : ""}{measured !== undefined && `Reading ${date(measured)}`}</small>}
    </div>;
  })}</div>;
}

type Row = { id: string; name: string; provider?: string; counts: Counts; daily: Map<number, Counts> };

export function Dashboard({ now, range, select, reports, logs, archived, archiveError, pending, skipped, maxed }: {
  now: number; range: Range; select: (range: Range) => void; reports: Finished[]; logs: LogState; archived: number; archiveError: boolean; pending: number; skipped: number; maxed: boolean;
}) {
  const [metric, setMetric] = useState<Metric>("total");
  const metricId = useId();
  const { totals, projects, models, times, byTime, limited } = useMemo(() => {
    const totals = zero();
    const projects = new Map<string, Row>();
    const models = new Map<string, Row>();
    const byTime = new Map<number, Counts>();
    let limited = false;
    for (const { project, report } of reports) {
      limited ||= report.limited;
      if (report.counts.total === 0 && report.counts.cost === 0) continue;
      add(totals, report.counts);
      const row = projects.get(project.id) ?? { ...project, counts: zero(), daily: new Map() };
      add(row.counts, report.counts);
      for (const { at, counts } of report.buckets) for (const map of [byTime, row.daily]) {
        const bucket = map.get(at) ?? zero();
        add(bucket, counts);
        map.set(at, bucket);
      }
      projects.set(project.id, row);
      for (const model of report.models) {
        const id = JSON.stringify([model.provider, model.model]);
        const entry = models.get(id) ?? { id, name: model.model, provider: model.provider, counts: zero(), daily: new Map() };
        add(entry.counts, model.counts);
        for (const { at, counts } of model.buckets) {
          const bucket = entry.daily.get(at) ?? zero();
          add(bucket, counts);
          entry.daily.set(at, bucket);
        }
        models.set(id, entry);
      }
    }
    return { totals, models: [...models.values()], projects: [...projects.values()], byTime, limited,
      times: timeline(range, now, reports.map(({ report }) => report)) };
  }, [reports, range, now]);
  return <section className={css.report} aria-label="Session usage">
    <div className={css.ranges} role="group" aria-label="Date range">{RANGES.map((value) =>
      <button type="button" key={value} aria-pressed={value === range} onClick={() => select(value)}>{value}</button>)}</div>
    <p className={css.quiet} role="status">{pending ? `Reading usage… ${reports.length - logs.items.length} sessions read` : `${reports.length - logs.items.length} sessions read`}
      {archived > 0 && ` · ${archived} archived`}
      {logs.files > 0 && ` · ${logs.files} JSONL files`}
      {logs.empty && " · no matching log usage found"}
      {logs.error && " · log scan unavailable; totals are partial"}
      {logs.skipped > 0 && ` · ${logs.skipped} log files or directories incomplete`}
      {logs.limited && " · log scan limit reached"}{archiveError && " · archive unavailable; totals are partial"}
      {skipped > 0 && ` · ${skipped} unavailable or timed out`}{(maxed || limited) && " · scan limit reached; totals are partial"}</p>
    {logs.files > 0 && <p className={css.quiet}>Costs exclude log entries without a recorded price, including most Claude Code and Codex usage.</p>}
    <dl className={css.stats}>{metrics.map((key) => <div key={key}><dt>{labels[key]}</dt><dd>{number(key, totals[key])}</dd></div>)}</dl>
    {projects.length === 0 ? <p className={css.quiet}>{pending ? "Looking for recorded usage…" : "No recorded usage in this range."}</p> : <>
      <div className={css.line}><h3 className={css.withIcon}><Icon name="usage" />Usage over time</h3><label htmlFor={metricId} className={css.quiet}>Metric <select id={metricId} value={metric} onChange={(event) => setMetric(event.target.value as Metric)}>
        {metrics.map((key) => <option key={key} value={key}>{labels[key]}</option>)}
      </select></label></div>
      <Bars times={times} range={range} values={times.map((at) => byTime.get(at)?.[metric] ?? 0)} metric={metric} />
      <Breakdown key={`projects-${range}`} type="Project" rows={projects} times={times} metric={metric} totals={totals} />
      <Breakdown key={`models-${range}`} type="Model" rows={models} times={times} metric={metric} totals={totals} />
    </>}
    <Calendar now={now} reports={reports} />
    <p className={css.quiet}>Readable sessions plus your own archived sessions when signed in as owner. All-time totals use the model ledger. Date filters and charts only count timestamped responses. Estimates use recorded API prices, not subscription charges or invoices. Charts use UTC{range === "All time" ? " and show up to 24 months" : ""}.</p>
  </section>;
}

function Bars({ times, range, values, metric }: { times: number[]; range: Range; values: number[]; metric: Metric }) {
  const max = Math.max(1, ...values);
  return <figure className={css.figure} aria-label={`${labels[metric]} by time`}>
    <div className={css.bars}>{values.map((n, index) => <div key={times[index]} title={`${period(times[index]!, range)} · ${number(metric, n)}`}>
      <span style={{ height: `${100 * n / max}%` }} /><span className={css.visuallyHidden}>{period(times[index]!, range)}: {number(metric, n)}</span>
    </div>)}</div>
    <figcaption className={css.line}><span>{period(times[0]!, range)}</span><span>{period(times.at(-1)!, range)}</span></figcaption>
  </figure>;
}

function Spark({ values }: { values: number[] }) {
  const max = Math.max(1, ...values);
  const points = values.map((value, index) => `${values.length <= 1 ? 32 : 2 + 60 * index / (values.length - 1)},${18 - 16 * value / max}`).join(" ");
  return <svg className={css.spark} aria-hidden="true" viewBox="0 0 64 20"><polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" />
    {values.length === 1 && <circle cx="32" cy={18 - 16 * values[0]! / max} r="2" fill="currentColor" />}</svg>;
}

type Column = "name" | "trend" | "share" | Metric;
const alphabetical = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function Breakdown({ type, rows, times, metric, totals }: {
  type: "Project" | "Model"; rows: Row[]; times: number[]; metric: Metric; totals: Counts;
}) {
  const providerName = useProviderName();
  const [sort, setSort] = useState<{ column: Column; ascending: boolean }>({ column: "total", ascending: false });
  const latest = times.at(-1);
  const ordered = useMemo(() => {
    const { column, ascending } = sort;
    const value = (row: Row) => column === "trend" ? (latest === undefined ? 0 : row.daily.get(latest)?.[metric] ?? 0)
      : row.counts[column === "share" || column === "name" ? "total" : column];
    return [...rows].sort((a, b) => {
      const names = alphabetical.compare(a.name, b.name) || alphabetical.compare(a.provider ?? "", b.provider ?? "");
      const order = column === "name" ? names : value(a) - value(b);
      return (ascending ? order : -order) || names || alphabetical.compare(a.id, b.id);
    });
  }, [rows, sort, latest, metric]);
  const [size, setSize] = useState(10);
  const [requested, setPage] = useState(0);
  const last = Math.max(0, Math.ceil(rows.length / size) - 1);
  const page = Math.min(requested, last);
  const start = page * size;
  const end = Math.min(start + size, rows.length);
  function header(column: Column, label: string) {
    const active = sort.column === column;
    const ascending = active ? !sort.ascending : column === "name";
    const by = column === "trend" ? `${labels[metric]} in the latest chart interval` : label;
    const hint = `Sort by ${by}, ${ascending ? "ascending" : "descending"}`;
    return <th key={column} scope="col" aria-sort={active ? (sort.ascending ? "ascending" : "descending") : undefined}>
      <button type="button" className={css.sortColumn} title={hint} aria-label={`${label}. ${hint}`} onClick={() => {
        setSort({ column, ascending });
        setPage(0);
      }}>{label}<span aria-hidden="true">{active ? (sort.ascending ? "↑" : "↓") : "↕"}</span></button>
    </th>;
  }
  function move(target: number, label: string, glyph: string) {
    return <button type="button" aria-label={label} title={label} disabled={target < 0 || target > last || target === page}
      onClick={() => setPage(target)}>{glyph}</button>;
  }
  return <>
      <div className={css.line}><h3 className={css.withIcon}><Icon name={type === "Project" ? "project" : "model"} />By {type.toLowerCase()}</h3><small className={css.quiet}>Share of reported tokens</small></div>
      <div className={css.table} tabIndex={0} role="region" aria-label={`${type} usage table`}>
        <table><thead><tr>{header("name", type)}{header("trend", "Trend")}{header("share", "Share")}
          {metrics.map((key) => header(key, labels[key]))}</tr></thead>
          <tbody>{ordered.slice(start, end).map((row) => <tr key={row.id}>
            <th scope="row">{row.provider ? <span className={css.withIcon}>
              <Brand provider={row.provider} label={row.name} /><span>{row.name}<small className={css.provider}>{providerName(row.provider)}</small></span>
            </span> : row.name}</th><td><Spark values={times.map((at) => row.daily.get(at)?.[metric] ?? 0)} /></td>
            <td>{totals.total > 0 ? `${(100 * row.counts.total / totals.total).toFixed(1)}%` : "—"}</td>
            {metrics.map((key) => <td key={key} title={key === "cost" ? undefined : row.counts[key].toLocaleString()}>{number(key, row.counts[key])}</td>)}
          </tr>)}</tbody>
        </table>
      </div>
      {rows.length > 10 && <nav className={css.pager} aria-label={`${type} pagination`}>
        <span aria-live="polite" aria-atomic="true">{start + 1}–{end} of {rows.length} {type.toLowerCase()}s</span>
        <label>Rows per page <select value={size} onChange={(e) => { setSize(Number(e.target.value)); setPage(0); }}>
          {[10, 25, 50, 100].map((n) => <option key={n}>{n}</option>)}
        </select></label>
        <div>
          {move(0, "First page", "«")}{move(page - 1, "Previous page", "‹")}
          <span>Page {page + 1} of {last + 1}</span>
          {move(page + 1, "Next page", "›")}{move(last, "Last page", "»")}
        </div>
      </nav>}
  </>;
}
