import { useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import { KEY_PROVIDERS, names, signIn, type Check, type Provider } from "./health.ts";
import { ProviderHealth } from "./health-ui.tsx";
import { Collector } from "./contract.ts";
import css from "./web.module.css";

export const probeChanged = "jbcode.usage-metrics.probe-changed";
export function CollectorSettings() {
  const hold = useHeld(Collector, {}, []);
  const plain = hold.kind === "ready" ? hold.held.plain : undefined;
  const { run, pending, error } = useAction(plain);
  const [status, set] = useState<{ health: string; minutes: number; enabled: boolean[]; keys: boolean[]; detected: boolean[]; added: boolean[]; statuses: string[]; checks: Check[]; last: number; running: boolean }>();
  useEffect(() => {
    if (!plain) return;
    let stopped = false;
    async function update() {
      if (!plain) return;
      const result = await run((ctx) => plain.status({}, ctx));
      if (result.kind === "done" && !stopped) set(result.value);
    }
    void update();
    const timer = setInterval(update, 30_000);
    return () => { stopped = true; clearInterval(timer); };
  }, [plain, run]);
  async function change(next?: { minutes: number } | { provider: Check["provider"]; enabled: boolean } | { provider: Check["provider"]; value: string } | { provider: Check["provider"]; added: boolean }) {
    if (!plain) return;
    const result = await run((ctx) => !next ? plain.refresh({}, ctx)
      : "added" in next ? plain.add(next, ctx) : "value" in next ? plain.setKey(next, ctx) : "enabled" in next ? plain.toggle(next, ctx) : plain.configure(next, ctx));
    if (result.kind !== "done") return;
    set(result.value);
    window.dispatchEvent(new Event(probeChanged));
  }
  const [choice, choose] = useState("");
  // Detected providers lead. The rest are offered in a list until an owner adds one.
  const rows = (status?.checks ?? []).map((check, i) => ({ check, i,
    detected: status!.detected[i]! || status!.keys[i]!, added: status!.added[i]!, off: !status!.enabled[i] }));
  const found = rows.filter((r) => r.detected);
  const others = rows.filter((r) => !r.detected && (r.added || r.off));
  const offered = rows.filter((r) => !r.detected && !r.added && !r.off).sort((a, b) => names[a.check.provider].localeCompare(names[b.check.provider]));
  const picked = offered.find((r) => r.check.provider === choice);
  function row({ check, i, detected }: (typeof rows)[number]) {
    const { provider } = check;
    return <div key={provider}>
      <ProviderHealth check={check} status={status!.statuses[i] ?? "Not checked"} now={Date.now()}
        toggle={<input type="checkbox" role="switch" aria-label={`Collect ${names[provider]} usage`} disabled={pending} checked={status!.enabled[i] ?? true}
          onChange={(e) => void change({ provider, enabled: e.target.checked })} />} />
      {!detected && <Instructions provider={provider} />}
      {KEY_PROVIDERS.includes(provider) && <>
        <KeyField name={names[provider]} saved={status!.keys[i] ?? false} disabled={pending} save={(value) => change({ provider, value })} />
        {detected && !status!.keys[i] && <Instructions provider={provider} />}
      </>}
      {!detected && <button type="button" disabled={pending} aria-label={`Remove ${names[provider]}`} onClick={() => void change({ provider, added: false })}>Remove</button>}
    </div>;
  }
  return <section className={css.sources}>
    <h3>Automatic collection</h3>
    <p className={css.quiet}>Providers found on this Pi server are collected automatically. For any other, add it below: sign in with its client on the server, or save its API key in the key field, encrypted in this Pi’s vault.</p>
    <p className={css.quiet}>{status?.health ?? (hold.kind === "loading" ? "Checking collector…" : "Waiting for collector")}
      {status?.last ? ` · Last check ${new Date(status.last).toLocaleString()}` : ""}</p>
    {status && <>
      <h4>Detected on this server</h4>
      {found.length ? found.map(row) : <p className={css.quiet}>Nothing detected yet.</p>}
      {others.length > 0 && <><h4>Added by you</h4>{others.map(row)}</>}
      {offered.length > 0 && <div className={css.form}>
        <label>Other providers<select value={picked ? choice : ""} onChange={(e) => choose(e.target.value)}>
          <option value="">Choose a provider…</option>
          {offered.map(({ check }) => <option key={check.provider} value={check.provider}>{names[check.provider]}</option>)}
        </select></label>
        <button type="button" disabled={pending || !picked} onClick={() => { if (picked) { void change({ provider: picked.check.provider, added: true }); choose(""); } }}>Add provider</button>
      </div>}
      {picked && <Instructions provider={picked.check.provider} />}
      <div className={css.line}><label>Check every <select disabled={pending} value={status.minutes} onChange={(e) => void change({ minutes: Number(e.target.value) })}>
        <option value={0}>Off</option>{[15, 30, 60, 120].map((n) => <option key={n} value={n}>{n} min</option>)}
      </select></label><button type="button" disabled={pending || status.running} onClick={() => void change()}>Refresh now</button></div>
      <p className={css.quiet}>Readings, switches, keys and schedule are shared with this Pi’s owners.</p>
      <p className={css.quiet}>Saved sign-ins are read, never changed, and no prompts are sent. Perplexity reports no subscription limit: enter it as a manual meter.</p>
    </>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

function KeyField({ name, saved, disabled, save }: { name: string; saved: boolean; disabled: boolean; save: (value: string) => Promise<void> }) {
  const [value, set] = useState("");
  return <form className={css.form} onSubmit={(event) => { event.preventDefault(); void save(value.trim()); set(""); }}>
    <input type="password" autoComplete="off" aria-label={`${name} API key`} placeholder={saved ? "Key saved" : "API key"}
      minLength={8} maxLength={4096} required value={value} onChange={(event) => set(event.target.value)} />
    <button disabled={disabled}>Save key</button>
    {saved && <button type="button" disabled={disabled} onClick={() => void save("")}>Remove key</button>}
  </form>;
}

function Instructions({ provider }: { provider: Provider }) {
  return <p className={css.quiet}>
    {KEY_PROVIDERS.includes(provider) ? "Save its API key below. It is encrypted in this Pi’s vault."
      : <>Run <code>{signIn[provider]}</code> on the Pi server.</>}
  </p>;
}
