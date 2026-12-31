import { Icon } from "./icons.tsx";
import { defineFacet, PI_WORKSPACE, Translations } from "@earendil-works/pi-roam/v1";
import { plugin as webPlugin, SheetFrame, useAction, useHeld, usePageSlot, useSheet, useMe, MonitoringIcon } from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { useEffect, useState } from "react";
import { MeModalRoute } from "@earendil-works/pi-roam/v1/web/chrome";
import { openModalRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { preferenceSection, usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import { MeterEditor, SourceEditor } from "./settings.tsx";
import { ImportSettings } from "./import-settings.tsx";
import { Connections } from "./connections.tsx";
import { ProjectPrivacy } from "./privacy.tsx";
import { ProjectPrivacyPreference, PassiveUsage, Directories, ManualMeters, LogUsage, ProbeReadings } from "./contract.ts";
import { Dashboard, MeterRows } from "./dashboard.tsx";
import { type Meter, parseMeters, parseReadings, type Range } from "./model.ts";
import { usagePlugin } from "./plugin.ts";
import type { Check } from "./health.ts";
import { SignInAlerts } from "./health-ui.tsx";
import { Week } from "./rail.tsx";
import { probeChanged, CollectorSettings } from "./collector-settings.tsx";
import { Scan, type ScanState } from "./scan.tsx";
import css from "./web.module.css";

const Meters = webPlugin(usagePlugin.name).pageSlot<Meter[]>("meters", { initial: [], stored: { version: 1, parse: parseMeters } });

type ProbeState = { meters: Meter[]; rejected: boolean; checks: Check[] };
const noProbe: ProbeState = { meters: [], rejected: false, checks: [] };
function useProviderMeters() {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const changed = () => setRevision((n) => n + 1);
    window.addEventListener(probeChanged, changed);
    return () => window.removeEventListener(probeChanged, changed);
  }, []);
  const hold = useHeld(ProbeReadings, {}, []);
  const plain = hold.kind === "ready" ? hold.held.plain : undefined;
  const { overlap } = useAction(plain);
  const [state, setState] = useState<ProbeState>(noProbe);
  useEffect(() => {
    if (!plain) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (!plain || stopped) return;
      const result = await overlap((ctx) => plain.read({}, ctx));
      if (stopped) return;
      const meters = result.kind === "done" ? parseReadings(JSON.parse(result.value.meters)) : undefined;
      setState({ meters: meters ?? [], checks: result.kind === "done" ? result.value.checks : [], rejected: result.kind !== "done" || result.value.rejected || !meters });
      timer = setTimeout(poll, 5 * 60_000);
    }
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [plain, overlap, revision]);
  return plain ? state : noProbe;
}

const emptyPassive = { plans: [] as Meter[], partial: false, checked: false };
function usePassiveUsage() {
  const [sources] = usePreference(Directories);
  const hold = useHeld(PassiveUsage, {}, []);
  const plain = hold.kind === "ready" ? hold.held.plain : undefined;
  const { overlap } = useAction(plain);
  const [state, set] = useState(emptyPassive);
  const enabled = sources.some(({ harness }) => harness === "Codex" || harness === "Claude Code");
  useEffect(() => {
    set(emptyPassive);
    if (!plain || !enabled) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (!plain || stopped) return;
      const result = await overlap((ctx) => plain.read({ sources }, ctx));
      if (stopped) return;
      set(result.kind === "done" ? { ...result.value, checked: true } : { ...emptyPassive, partial: true });
      timer = setTimeout(poll, 5 * 60_000);
    }
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [enabled, sources, plain, overlap]);
  return !enabled ? emptyPassive : plain ? state : { ...emptyPassive, partial: hold.kind !== "loading" };
}

function UsageSection() {
  const sheet = useSheet();
  const [weekAt, setWeekAt] = useState(Date.now);
  const [manual] = useMeters();
  const probe = useProviderMeters();
  const passive = usePassiveUsage();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => {
      const time = Date.now();
      setNow(time);
      if (!document.hidden) setWeekAt((at) => time - at >= 15 * 60_000 ? time : at);
    }, 60_000);
    return () => clearInterval(timer);
  }, []);
  const plans = passive.plans.filter((meter) => meter.kind === "plan" && meter.resets > now);
  const meters = [...probe.meters, ...plans, ...manual];
  return <Scan key={weekAt} root={PI_WORKSPACE} now={weekAt} range="7 days">{(week) => <div className={css.sidebar}>
    <button type="button" className={css.open} onClick={() => sheet.open("usage-metrics")}>
      <span className={css.line}><strong className={css.withIcon}><Icon name="usage" />Usage metrics</strong><span aria-hidden="true">↗</span></span>
      <Week reports={week.reports} now={weekAt} pending={week.pending > 0} partial={!!(week.skipped || week.maxed || week.archiveError || week.logs.skipped || week.logs.error || week.logs.limited || week.reports.some((r) => r.report.limited))} />
      {meters.length > 0 && <MeterRows meters={meters.slice(0, 3)} checks={probe.checks} now={now} />}
      <Connections meters={meters} />
      {meters.length > 3 && <small>+ {meters.length - 3} more meters</small>}
    </button>
    <SignInAlerts checks={probe.checks} now={now} open={() => openModalRoute(MeModalRoute, ["usage-metrics"])} />
    {sheet.isOpen("usage-metrics") && <SheetFrame title="Usage metrics" onClose={sheet.close}>
      <UsageReport week={week} weekAt={weekAt} refresh={setWeekAt} passive={{ ...passive, plans }} meters={manual} probe={probe} close={sheet.close} />
    </SheetFrame>}
  </div>}</Scan>;
}

function UsageReport({ week, weekAt, refresh, meters, passive, probe, close }: { week: ScanState; weekAt: number; refresh: (at: number) => void; passive: typeof emptyPassive; meters: Meter[]; probe: ProbeState; close: () => void }) {
  const [range, setRange] = useState<Range>("7 days");
  const [now, setNow] = useState(Date.now);
  return <div className={`${css.main} ${css.metricsPopup}`}>
    <div className={css.line}><button type="button" onClick={() => { close(); openModalRoute(MeModalRoute, ["usage-metrics"]); }}>Usage settings</button><button type="button" onClick={() => { const at = Date.now(); if (range === "7 days") refresh(at); else setNow(at); }}>Refresh sessions</button></div>
    {probe.meters.length > 0 && <><p className={css.quiet}>Provider snapshots · read-only</p><MeterRows meters={probe.meters} checks={probe.checks} now={Date.now()} full /></>}
    {probe.rejected && <p role="alert">Some provider snapshots could not be read.</p>}
    {passive.plans.length > 0 && <><p className={css.quiet}>Weekly limits from CLI logs · read-only</p><MeterRows meters={passive.plans} now={Date.now()} full /></>}
    {passive.partial && <p role="alert">Some CLI quota sources could not be read.</p>}
    {meters.length > 0 && <MeterRows meters={meters} now={now} full />}

    {range === "7 days" ? <Dashboard {...week} now={weekAt} range={range} select={(value) => { setRange(value); setNow(Date.now()); }} /> :
    <Scan key={`${now}:${range}`} root={PI_WORKSPACE} range={range} now={now}>
      {(state) => <Dashboard {...state} now={now} range={range} select={(value) => { if (range !== value) { setRange(value); setNow(Date.now()); } }} />}
    </Scan>}
  </div>;
}

function useMeters() {
  const [legacy] = usePageSlot(Meters);
  const [saved, save] = usePreference(ManualMeters);
  return [saved === null ? legacy : parseMeters(saved) ?? [], save] as const;
}

function Settings() {
  const me = useMe();
  const [meters, save] = useMeters();
  const [sources, write] = usePreference(Directories);
  const [privacy, setPrivacy] = usePreference(ProjectPrivacyPreference);
  const passive = usePassiveUsage();
  const hold = useHeld(LogUsage, {}, []);
  const plain = hold.kind === "ready" ? hold.held.plain : undefined;
  const action = useAction();
  const saveMeters = async (next: Meter[]) => (await action.run((ctx) => save(next, ctx))).kind === "done";
  return <fieldset className={`${css.main} ${css.settings}`} disabled={action.pending}>
    <ProjectPrivacy enabled={privacy.enabled} change={(enabled) => {
      void action.run((ctx) => setPrivacy({ enabled, seed: privacy.seed || crypto.randomUUID() }, ctx));
    }} />
    <Connections />
    {me?.kind === "person" && me.owner && <CollectorSettings />}
    <ImportSettings owner={me?.kind === "person" && me.owner} meters={meters} save={saveMeters} />
    {me?.kind === "person" && me.owner && <section className={css.sources}>
      <h3>Passive weekly readings</h3>
      {passive.plans.length > 0 && <MeterRows meters={passive.plans} now={Date.now()} full />}
      {passive.partial ? <p role="alert">Some quota sources could not be read. Check the directories below.</p>
        : !sources.some((s) => s.harness === "Codex" || s.harness === "Claude Code")
          ? <p className={css.quiet}>Add a Codex or Claude Code directory below to check its recent logs for weekly limits.</p>
          : !passive.checked ? <p className={css.quiet}>Checking recent logs…</p>
          : !passive.plans.length && <p className={css.quiet}>No current weekly limit found in recent logs. Not all CLI versions record limits.</p>}
    </section>}
    {me?.kind === "person" && me.owner && <SourceEditor sources={sources} save={async (next, check) => {
      const result = await action.run(async (ctx) => {
        if (check) {
          if (!plain) return "Directory checks unavailable. Try again.";
          const { status } = await plain.check(check, ctx);
          if (status !== "ok") return { missing: "Folder not found on the Pi server.", invalid: "Choose a session folder, not a file, home or root.", unreadable: "The Pi server cannot read this folder." }[status];
        }
        await write(next, ctx);
        return "";
      });
      return result.kind === "done" ? result.value : "Could not save directories.";
    }} />}
    <MeterEditor meters={meters} save={saveMeters} />
    {action.error && <p role="alert">{action.error}</p>}
  </fieldset>;
}

const messages = usagePlugin.messages({ en: { title: "Usage Metrics" } });
export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  preferenceSection(self, { name: "usage-metrics", title: messages.message("title"), icon: MonitoringIcon, component: Settings });
  self.contribute(CodingRailSections, [{ part: usagePlugin.id("rail"), slot: "body", order: 60, component: UsageSection }]);
});
