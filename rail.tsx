import { DAY, type Report } from "./model.ts";
import css from "./web.module.css";

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const usd = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" });
export function Week({ reports, now, pending, partial }: {
  reports: { report: Report }[]; now: number; pending: boolean; partial: boolean;
}) {
  const values = Array<number>(8).fill(0);
  let tokens = 0, cost = 0;
  const today = Math.floor(now / DAY);
  for (const { report } of reports) {
    tokens += report.counts.total;
    cost += report.counts.cost;
    for (const bucket of report.buckets) {
      const i = 7 + Math.floor(bucket.at / DAY) - today;
      if (i >= 0 && i < 8) values[i] = values[i]! + bucket.counts.total;
    }
  }
  const max = Math.max(1, ...values);
  const points = values.map((value, i) => `${i * 30},${26 - value / max * 23}`).join(" ");
  return <span className={css.week}>
    <small>Last 7 days{pending ? " · updating…" : partial ? " · partial" : ""}</small>
    {reports.length || (!pending && !partial) ? <>
      <span className={css.line}><strong>{compact.format(tokens)} tokens</strong><small>{cost || !tokens ? `${usd.format(cost)} est.` : "Cost unavailable"}</small></span>
      <svg aria-hidden="true" viewBox="0 0 210 28" preserveAspectRatio="none">
        <polygon points={`0,28 ${points} 210,28`} fill="currentColor" opacity=".12" />
        <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      </svg>
    </> : <small>{pending ? "Reading sessions…" : "Session usage unavailable"}</small>}
  </span>;
}
