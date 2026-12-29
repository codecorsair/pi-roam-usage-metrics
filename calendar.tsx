import { Icon } from "./icons.tsx";
import { useLayoutEffect, useMemo, useRef } from "react";
import { DAY, yearActivity } from "./model.ts";
import type { Finished } from "./scan.tsx";
import css from "./web.module.css";

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const utc = (at: number) => new Date(at).toLocaleDateString(undefined, { timeZone: "UTC", day: "numeric", month: "short" });
const month = (at: number) => new Date(at).toLocaleDateString(undefined, { timeZone: "UTC", month: "short" });

const monthYear = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", month: "short", year: "numeric" });

export function Calendar({ now, reports }: { now: number; reports: Finished[] }) {
  const data = useMemo(() => yearActivity(now, reports.map(({ report }) => report)), [now, reports]);
  const { start, days, today, busiest, weeks } = data;
  const title = `Activity · ${monthYear.format(start)} – ${monthYear.format(today)}`;
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [start]);
  const offset = (new Date(start).getUTCDay() + 6) % 7;
  const columns = Math.ceil((days.length + offset) / 7);
  const max = busiest?.tokens ?? 1;
  const maxWeek = Math.max(1, ...weeks.map(({ tokens }) => tokens));
  return <section className={css.year} aria-label={title}>
    <div className={css.line}><h3 className={css.withIcon}><Icon name="year" />{title}</h3><small className={css.quiet}>Daily tokens · UTC</small></div>
    <div ref={scroll} className={css.scroll}>
      <div className={css.calendar} style={{ gridTemplateColumns: `2.5em repeat(${columns}, minmax(0, 1fr))` }}>
        {days.map(({ at, tokens }, index) => {
          const column = Math.floor((index + offset) / 7) + 2;
          const row = (index + offset) % 7 + 2;
          const level = at > today ? -1 : tokens === 0 ? 0 : Math.min(5, Math.ceil(5 * Math.sqrt(tokens / max)));
          const label = `${utc(at)} · ${at > today ? "Upcoming" : `${tokens.toLocaleString()} tokens`}`;
          return <span key={at} className={css.day} style={{ gridColumn: column, gridRow: row }}
            data-level={level} title={label} aria-label={label} />;
        })}
        {days.map(({ at }, index) => new Date(at).getUTCDate() === 1 ? <span key={at} className={css.month}
          style={{ gridRow: 1, gridColumn: Math.floor((index + offset) / 7) + 2 }}>{month(at)}</span> : null)}
        {["Mon", "Wed", "Fri"].map((day, i) => <span className={css.weekday} key={day} style={{ gridColumn: 1, gridRow: 2 + i * 2 }}>{day}</span>)}
      </div>
    </div>
    <div className={css.legend}>Less {[0, 1, 2, 3, 4, 5].map((n) => <span className={css.day} data-level={n} key={n} />)} More</div>
    <div className={css.yearStats}>
      <dl>
        <div><dt>Busiest day</dt><dd>{busiest ? `${utc(busiest.at)} · ${compact.format(busiest.tokens)}` : "—"}</dd></div>
        <div><dt>Active days</dt><dd>{data.active} of {data.elapsed}</dd></div>
        <div><dt>Longest streak</dt><dd>{data.longest} {data.longest === 1 ? "day" : "days"}</dd></div>
      </dl>
      <div className={css.weeks}><strong>Earlier weeks</strong>
        <div className={css.weekBars}>{weeks.map(({ at, tokens }) => {
          const label = `${utc(at)}–${utc(at + 6 * DAY)}: ${tokens.toLocaleString()} tokens`;
          return <div key={at} title={label} aria-label={label}><span style={{ height: `${tokens / maxWeek * 100}%` }} /></div>;
        })}</div>
        <div className={css.line}><small>{utc(weeks[0]!.at)}</small><small>Last week · {compact.format(weeks.at(-1)!.tokens)}</small></div>
      </div>
    </div>
  </section>;
}
