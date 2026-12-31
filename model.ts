export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const RANGES = ["24 hours", "7 days", "30 days", "All time"] as const;
export type Range = (typeof RANGES)[number];
const durations = { "24 hours": DAY, "7 days": 7 * DAY, "30 days": 30 * DAY, "All time": Infinity };
export const FIELDS = ["input", "output", "cacheRead", "cacheWrite", "total", "cost"] as const;
export type Metric = (typeof FIELDS)[number];
export type Counts = Record<Metric, number>;
export type Bucket = { at: number; counts: Counts };
export type ModelUsage = { provider: string; model: string; counts: Counts; buckets: Bucket[] };
export type Activity = { at: number; tokens: number };
export type Report = { counts: Counts; buckets: Bucket[]; limited: boolean; models: ModelUsage[]; days: Activity[] };
export const zero = (): Counts => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 });
export function add(to: Counts, from: Counts) {
  for (const key of FIELDS) to[key] += from[key];
}
export function countsOf(usage: { input: number; output: number; cacheRead: number; cacheWrite: number; totalTokens: number; cost: { total: number } }): Counts {
  const { input, output, cacheRead, cacheWrite } = usage;
  return { input, output, cacheRead, cacheWrite, total: usage.totalTokens || input + output + cacheRead + cacheWrite, cost: usage.cost.total };
}
export function bucketOf(range: Range, at: number) {
  if (range === "All time") {
    const date = new Date(at);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  }
  const step = range === "24 hours" ? HOUR : DAY;
  return Math.floor(at / step) * step;
}
function recordBucket(buckets: Map<number, Counts>, at: number, usage: Counts) {
  const bucket = buckets.get(at) ?? zero();
  add(bucket, usage);
  buckets.set(at, bucket);
}
function sorted(buckets: Map<number, Counts>) {
  return [...buckets].sort(([a], [b]) => a - b).map(([at, counts]) => ({ at, counts }));
}
// Eleven complete UTC months followed by the current calendar month.
function activityStart(now: number) {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 11, 1);
}

export function track(range: Range, now: number) {
  const counts = zero();
  const buckets = new Map<number, Counts>();
  const models = new Map<string, { provider: string; model: string; counts: Counts; buckets: Map<number, Counts> }>();
  const days = new Map<number, number>();
  const start = activityStart(now);
  return {
    record(at: number, usage: Counts, provider = "Unknown", model = "Unknown") {
      if (!Number.isFinite(at) || at < 0 || at > now) return;
      const day = Math.floor(at / DAY) * DAY;
      // Activity is independent of the selected report range.
      if (day >= start && usage.total > 0) {
        days.set(day, (days.get(day) ?? 0) + usage.total);
      }
      if (at <= now - durations[range]) return;
      add(counts, usage);
      const time = bucketOf(range, at);
      recordBucket(buckets, time, usage);
      const id = JSON.stringify([provider, model]);
      const row = models.get(id) ?? { provider, model, counts: zero(), buckets: new Map() };
      add(row.counts, usage);
      recordBucket(row.buckets, time, usage);
      models.set(id, row);
    },
    report(limited = false): Report {
      return {
        counts, limited, buckets: sorted(buckets),
        models: [...models.values()].map((row) => ({ ...row, buckets: sorted(row.buckets) })),
        days: [...days].map(([at, tokens]) => ({ at, tokens })),
      };
    },
  };
}

export function yearActivity(now: number, reports: readonly Pick<Report, "days">[]) {
  const start = activityStart(now);
  const date = new Date(now);
  const end = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  const today = Math.floor(now / DAY) * DAY;
  const history = new Map<number, number>();
  for (const { days } of reports) for (const { at, tokens } of days) {
    if (at >= start && at <= today) history.set(at, (history.get(at) ?? 0) + tokens);
  }
  let active = 0;
  let streak = 0;
  let longest = 0;
  let busiest: Activity | undefined;
  const days: Activity[] = [];
  for (let at = start; at < end; at += DAY) {
    const tokens = history.get(at) ?? 0;
    days.push({ at, tokens });
    if (tokens > 0) {
      active++;
      longest = Math.max(longest, ++streak);
      if (!busiest || tokens > busiest.tokens) busiest = { at, tokens };
    } else streak = 0;
  }
  const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * DAY;
  const weeks: Activity[] = [];
  for (let at = monday - 56 * DAY; at < monday; at += 7 * DAY) {
    let tokens = 0;
    for (let d = 0; d < 7; d++) tokens += history.get(at + d * DAY) ?? 0;
    weeks.push({ at, tokens });
  }
  return { start, days, today, active, elapsed: (today - start) / DAY + 1, longest, busiest, weeks };
}

export function timeline(range: Range, now: number, reports: readonly Report[]) {
  const step = range === "24 hours" ? HOUR : DAY;
  const last = bucketOf(range, now);
  // Cap the all-time chart at the latest 24 months; summary totals still include older history.
  const first = range === "All time" ? Math.max(
    Date.UTC(new Date(last).getUTCFullYear(), new Date(last).getUTCMonth() - 23, 1),
    Math.min(last, ...reports.flatMap(({ buckets }) => buckets.map(({ at }) => at))),
  ) : bucketOf(range, now - durations[range] + 1);
  const times: number[] = [];
  for (let at = first; at <= last; at = range === "All time"
    ? Date.UTC(new Date(at).getUTCFullYear(), new Date(at).getUTCMonth() + 1, 1) : at + step) times.push(at);
  return times;
}

export type Sample = { at: number; percent: number };
export type Plan = { id: string; name: string; provider?: string; kind: "plan"; resets: number; samples: Sample[]; period?: number };
export type Budget = { id: string; name: string; provider?: string; kind: "api"; spent: number; budget: number; at: number };
export type Meter = Plan | Budget;
export const MAX_METERS = 12;
/** Collected readings: one per provider, plus probe snapshots. */
export const MAX_READINGS = 32;
export const parseReadings = (value: unknown) => parseMeters(value, MAX_READINGS);
export function updatePlan(old: Plan | undefined, next: Plan, sample: Sample): Plan {
  const history = old?.resets === next.resets ? old.samples.filter(({ at }) => at < sample.at) : [];
  // Preserve the earliest observation, even under frequent scheduled polling.
  const samples = [...history, sample];
  return { ...next, samples: samples.length > 28 ? [samples[0]!, ...samples.slice(-27)] : samples };
}
/** The same UTC time one calendar month earlier, clamped to that month's length. */
export function monthBefore(at: number) {
  const date = new Date(at);
  const days = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 0)).getUTCDate();
  date.setUTCMonth(date.getUTCMonth() - 1, Math.min(date.getUTCDate(), days));
  return date.getTime();
}
export function forecast(plan: Plan, now: number) {
  const latest = plan.samples.at(-1);
  if (!latest || now >= plan.resets || now - latest.at > 2 * DAY || latest.at > now) return undefined;
  const length = plan.period ?? 7 * DAY;
  const windowStart = plan.resets - length;
  const monthly = length > 8 * DAY;
  if (latest.at < windowStart || latest.at >= plan.resets) return undefined;
  if (latest.percent >= 100) return { kind: "exhausted" } as const;
  // Estimate at the sample time, not the display time: idle polling must not change the rate.
  const start = plan.samples.find(({ at }) => at >= windowStart);
  const elapsed = latest.at - windowStart;
  if (!start || !elapsed || latest.percent < start.percent) return undefined;
  const span = latest.at - start.at;
  const stage = span < HOUR / 2 ? (monthly ? "Monthly pace" : "Weekly pace") : span < 2 * HOUR ? "Preliminary"
    : span < 6 * HOUR ? "Early estimate" : span < DAY ? "Observed pace" : "24h+ trend";
  // Usage in a window starts at zero. Blend in observed changes gradually to damp short bursts
  // and percentage rounding, then use only observed pace after six hours of samples.
  const weight = span < HOUR / 2 ? 0 : Math.min(1, span / (6 * HOUR));
  const weekly = latest.percent / elapsed;
  const observed = span > 0 ? (latest.percent - start.percent) / span : 0;
  const rate = weekly * (1 - weight) + observed * weight;
  const end = latest.percent + rate * (plan.resets - latest.at);
  if (end > 100 && rate > 0) return { kind: "runout", stage, at: latest.at + (100 - latest.percent) / rate } as const;
  return { kind: "end", stage, percent: Math.round(end) } as const;
}
export function meterPercent(meter: Meter) {
  return meter.kind === "plan" ? (meter.samples.at(-1)?.percent ?? 0) : 100 * meter.spent / meter.budget;
}
export function parseMeters(value: unknown, max = MAX_METERS): Meter[] | undefined {
  const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0;
  if (!Array.isArray(value) || value.length > max) return;
  for (const row of value) {
    if (!row || typeof row.id !== "string" || typeof row.name !== "string" || !row.name.trim() || row.name.length > 64) return;
    if (row.provider !== undefined && typeof row.provider !== "string") return;
    if (row.kind === "api") {
      if (!finite(row.at) || !finite(row.spent) || !finite(row.budget) || row.budget === 0 || !Number.isFinite(meterPercent(row))) return;
    } else if (row.kind === "plan") {
      if (row.period !== undefined && !(finite(row.period) && row.period >= DAY && row.period <= 32 * DAY)) return;
      if (!finite(row.resets) || !Array.isArray(row.samples) || !row.samples.length || row.samples.length > 28) return;
      let previous = -1;
      for (const sample of row.samples) {
        if (!sample || !finite(sample.at) || sample.at <= previous || sample.at >= row.resets || !finite(sample.percent) || sample.percent > 100) return;
        previous = sample.at;
      }
    } else return;
  }
  if (new Set(value.map((row) => row.id)).size !== value.length) return;
  return value as Meter[];
}

const PROVIDER_KEYS = ["anthropic", "openai-codex", "openrouter", "github-copilot", "xai", "google", "kimi", "mistral", "perplexity",
  "cursor", "kiro", "factory", "opencode-go", "command-code", "modelstudio", "zai", "ollama", "openkodo", "deeprelay"];

/** Import the secret-free v1 output from the optional Blood probe; account labels are user-chosen. */
export function importReading(meters: Meter[], input: unknown, now: number, newId: string): Meter[] | undefined {
  if (!input || typeof input !== "object") return;
  const data = input as { version?: unknown; provider?: unknown; kind?: unknown; name?: unknown; at?: unknown; resets?: unknown; percent?: unknown; spent?: unknown; budget?: unknown; period?: unknown };
  if (data.version !== 1 || typeof data.name !== "string" || !data.name.trim() || typeof data.at !== "number" ||
    !Number.isSafeInteger(data.at) || data.at < 0 || data.at > now + 60_000) return;
  const matching = meters.filter((row) => row.kind === data.kind && row.name === data.name);
  if (matching.length > 1) return;
  const old = matching[0];
  const { name, at } = data;
  const id = old?.id ?? newId;
  let next: Meter;
  if (data.kind === "plan" && typeof data.resets === "number" && typeof data.percent === "number") {
    if (data.resets <= now || (old?.kind === "plan" && at <= (old.samples.at(-1)?.at ?? 0))) return;
    next = updatePlan(old?.kind === "plan" ? old : undefined,
      { kind: "plan", id, name, resets: data.resets, samples: [], ...(typeof data.period === "number" && { period: data.period }) },
      { at, percent: data.percent });
  } else if (data.kind === "api" && typeof data.spent === "number" && typeof data.budget === "number") {
    if (old?.kind === "api" && at <= old.at) return;
    next = { kind: "api", id, name, at, spent: data.spent, budget: data.budget };
  } else return;
  if (typeof data.provider === "string" && PROVIDER_KEYS.includes(data.provider)) next.provider = data.provider;
  return parseMeters(old ? meters.map((row) => row.id === old.id ? next : row) : [...meters, next]);
}

/** Fallback for older readings and hand-named meters without provider metadata. */
export function providerAlias(label: string) {
  const words = label.toLowerCase().split(/[^a-z0-9]+/);
  if (words.includes("openrouter")) return "openrouter";
  if (words.includes("claude") || words.includes("anthropic")) return "anthropic";
  if (words.includes("codex")) return "openai-codex";
  if (words.some((word) => ["openai", "chatgpt", "gpt"].includes(word))) return "openai";
  if (words.includes("gemini") || words.includes("antigravity")) return "google";
  if (words.includes("copilot")) return "github-copilot";
  if (words.includes("grok") || words.includes("supergrok")) return "xai";
  if (words.includes("kimi") || words.includes("moonshot")) return "kimi";
  if (words.includes("mistral") || words.includes("vibe")) return "mistral";
  if (words.includes("perplexity")) return "perplexity";
  if (words.includes("droid") || words.includes("factory")) return "factory";
  const own = ["cursor", "kiro", "zai", "ollama", "openkodo", "deeprelay"].find((word) => words.includes(word));
  if (own) return own;
  return undefined;
}

/** The ledger includes requests without an assistant entry (e.g. compactions).
 * Replace totals, never add them to the entries or invent timestamps for the difference. */
export function withModelLedger(report: Report, ledger: Readonly<Record<string, Parameters<typeof countsOf>[0]>>): Report {
  return useLedger(report, new Map(Object.entries(ledger).map(([key, usage]) => [key, countsOf(usage)])));
}

export function useLedger(report: Report, ledger: ReadonlyMap<string, Counts>): Report {
  const counts = zero();
  const history = new Map(report.models.map((row) => [`${row.provider}/${row.model}`, row]));
  const models = [...ledger].map(([key, measured]) => {
    const row = history.get(key);
    const split = key.indexOf("/");
    const provider = row?.provider ?? (split < 0 ? "Unknown" : key.slice(0, split));
    const model = row?.model ?? key.slice(split + 1);
    add(counts, measured);
    return { provider, model, counts: measured, buckets: row?.buckets ?? [] };
  });
  return { ...report, counts, models };
}
