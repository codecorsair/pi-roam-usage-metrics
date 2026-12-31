import { type FormEvent, useState } from "react";
import { DAY, MAX_METERS, type Meter, monthBefore, parseMeters, updatePlan } from "./model.ts";
import { DEFAULT_PATHS, type Source } from "./sources.ts";
import css from "./web.module.css";

export function SourceEditor({ sources, save }: {
  sources: Source[]; save: (next: Source[], check?: Source) => Promise<string>;
}) {
  const [harness, select] = useState<Source["harness"]>("Pi");
  const [path, setPath] = useState(DEFAULT_PATHS.Pi);
  const [editing, edit] = useState("");
  const [error, setError] = useState("");
  const suggested = DEFAULT_PATHS[harness];
  function choose(next: Source["harness"], custom?: string) {
    select(next);
    setPath(custom ?? DEFAULT_PATHS[next]);
    setError("");
  }
  function reset() {
    edit("");
    choose(harness);
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    const source = { harness, path: path.trim().replace(/\/+$/, "") };
    if (!source.path.startsWith("/") && !source.path.startsWith("~/")) return setError("Use an absolute path or a folder under ~/.");
    if (sources.some((s) => s.path !== editing && s.path === source.path)) return setError("This folder is already listed.");
    const next = editing ? sources.map((s) => s.path === editing ? source : s) : [...sources, source];
    const problem = await save(next, source);
    if (problem) setError(problem);
    else reset();
  }
  return <section className={css.sources}>
    <h3>Session directories</h3>
    <p className={css.quiet}>Roam sessions are included automatically. Choose a harness and use its default folder or enter a different path on the Pi server.</p>
    {sources.map((s) => <div className={css.line} key={s.path}>
      <div><strong>{s.harness}</strong><code>{s.path}</code></div>
      <div className={css.buttons}>
        <button type="button" aria-label={`Edit ${s.path}`} onClick={() => {
          edit(s.path);
          choose(s.harness, s.path);
        }}>Edit</button>
        <button type="button" aria-label={`Remove ${s.path}`} onClick={async () => {
          const problem = await save(sources.filter((item) => item !== s));
          if (!problem && s.path === editing) reset();
          setError(problem);
        }}>Remove</button>
      </div>
    </div>)}
    <form className={css.form} onSubmit={submit}>
      <label>Harness<select value={harness} onChange={(event) => choose(event.target.value as Source["harness"])}>
        {Object.keys(DEFAULT_PATHS).map((key) => <option key={key}>{key}</option>)}
      </select></label>
      <label className={css.path}>Directory<input required value={path} maxLength={1024} onChange={(event) => setPath(event.target.value)} /></label>
      <button disabled={!editing && sources.length >= 16}>{editing ? "Save changes" : "Add harness"}</button>
      {path !== suggested && <button type="button" onClick={() => choose(harness)}>Restore default</button>}
      {editing && <button type="button" onClick={reset}>Cancel</button>}
    </form>
    {error && <p role="alert">{error}</p>}
  </section>;
}

function localInput(at: number) {
  const date = new Date(at);
  return new Date(at - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function MeterEditor({ meters, save }: { meters: Meter[]; save: (meters: Meter[]) => Promise<boolean> }) {
  const [selected, select] = useState("");
  const [newKind, setKind] = useState<Meter["kind"]>("plan");
  const [error, setError] = useState("");
  const [length, setLength] = useState("");
  const meter = meters.find(({ id }) => id === selected);
  const monthly = length ? length === "month" : meter?.kind === "plan" && (meter.period ?? 0) > 8 * DAY;
  const kind = meter?.kind ?? newKind;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name") ?? "").trim();
    const at = Date.now();
    const id = meter?.id ?? crypto.randomUUID();
    const resets = new Date(String(form.get("reset"))).getTime();
    const row: Meter = kind === "plan"
      ? updatePlan(meter?.kind === "plan" ? meter : undefined,
        { kind, id, name, resets, samples: [], ...(monthly && Number.isFinite(resets) && { period: resets - monthBefore(resets) }) },
        { at, percent: Number(form.get("percent")) })
      : { kind, id, name, at, spent: Number(form.get("spent")), budget: Number(form.get("budget")) };
    if (meter?.provider) row.provider = meter.provider;
    const next = meter ? meters.map((entry) => entry.id === meter.id ? row : entry) : [...meters, row];
    if (!parseMeters(next)) { setError("Check the figures, meter limit, and that the reset is in the future."); return; }
    if (!await save(next)) return;
    select(id);
    setError("");
  }
  return <section className={css.editor}>
    <h3>Quotas &amp; API budgets</h3>
    <p className={css.quiet}>Enter a reading manually or edit an imported meter. Forecasts start with the window’s average pace and shift to observed usage over six hours. Saved meters follow your Roam account.</p>
    <label>Meter <select value={selected} onChange={(event) => { select(event.target.value); setLength(""); setError(""); }}>
      <option value="">New meter</option>{meters.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </select></label>
    {!meter && <label>Type <select value={kind} onChange={(event) => setKind(event.target.value === "api" ? "api" : "plan")}>
      <option value="plan">Subscription plan</option><option value="api">API budget (USD)</option>
    </select></label>}
    <form key={`${meter?.id}:${kind}:${meter?.kind === "plan" ? meter.samples.at(-1)?.at : meter?.at}`} className={css.form} onSubmit={submit}>
      <label>Label <input name="name" placeholder={kind === "plan" ? "Perplexity Pro" : "OpenRouter work"} maxLength={64} defaultValue={meter?.name} required /></label>
      {kind === "plan" ? <>
        <label>Resets every <select value={monthly ? "month" : "week"} onChange={(event) => setLength(event.target.value)}>
          <option value="week">Week</option><option value="month">Month</option>
        </select></label>
        <label>% used <input name="percent" type="number" min="0" max="100" step="any" defaultValue={meter?.kind === "plan" ? meter.samples.at(-1)?.percent : undefined} required /></label>
        <label>Next reset <input name="reset" type="datetime-local" defaultValue={meter?.kind === "plan" ? localInput(meter.resets) : undefined} required /></label>
      </> : <>
        <label>Spent ($) <input name="spent" type="number" min="0" step="any" defaultValue={meter?.kind === "api" ? meter.spent : undefined} required /></label>
        <label>Budget ($) <input name="budget" type="number" min="0.01" step="any" defaultValue={meter?.kind === "api" ? meter.budget : undefined} required /></label>
      </>}
      <div className={css.buttons}><button type="submit" disabled={!meter && meters.length >= MAX_METERS}>Save reading</button>
        {meter && <button type="button" onClick={async () => { if (!await save(meters.filter(({ id }) => id !== meter.id))) return; select(""); setError(""); }}>Remove meter</button>}</div>
    </form>
    {error && <p role="alert">{error}</p>}
  </section>;
}
