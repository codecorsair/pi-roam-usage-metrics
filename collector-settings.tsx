import { useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import type { Check } from "./health.ts";
import { ProviderHealth } from "./health-ui.tsx";
import { Collector } from "./contract.ts";
import css from "./web.module.css";

export const probeChanged = "jbcode.usage-metrics.probe-changed";
export function CollectorSettings() {
  const hold = useHeld(Collector, {}, []);
  const plain = hold.kind === "ready" ? hold.held.plain : undefined;
  const { run, pending, error } = useAction(plain);
  const [status, set] = useState<{ health: string; minutes: number; statuses: string[]; checks: Check[]; last: number; running: boolean }>();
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
  async function change(minutes?: number) {
    if (!plain) return;
    const result = await run((ctx) => minutes === undefined ? plain.refresh({}, ctx) : plain.configure({ minutes }, ctx));
    if (result.kind !== "done") return;
    set(result.value);
    window.dispatchEvent(new Event(probeChanged));
  }
  return <section className={css.sources}>
    <h3>Automatic collection</h3>
    <p className={css.quiet}>{status?.health ?? (hold.kind === "loading" ? "Checking collector…" : "Waiting for collector")}
      {status?.last ? ` · Last check ${new Date(status.last).toLocaleString()}` : ""}</p>
    {status && <>
      {status.checks.map((check, i) => <ProviderHealth check={check} key={check.provider} status={status.statuses[i] ?? "Not checked"} now={Date.now()} />)}
      <div className={css.line}><label>Check every <select disabled={pending} value={status.minutes} onChange={(e) => void change(Number(e.target.value))}>
        <option value={0}>Off</option>{[15, 30, 60, 120].map((n) => <option key={n} value={n}>{n} min</option>)}
      </select></label><button type="button" disabled={pending || status.running} onClick={() => void change()}>Refresh now</button></div>
      <p className={css.quiet}>Only checks providers configured on this Pi server. Readings and schedule are shared with its owners.</p>
      <details><summary>Set up provider access</summary><p className={css.quiet}>On the Pi server, set USE_CODEX_CLI or USE_CLAUDE_CLI to true in usage-metrics/credentials.json under Pi state (mode 0600). Sign in to the local clients. Claude uses the Agent SDK usage protocol; Codex uses its app server. No prompts are sent. See the README for setup and direct provider options.</p></details>
    </>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
