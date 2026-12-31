import { join } from "node:path";
import { pluginFile } from "@earendil-works/chord/plugins";
import { probeName } from "./local-cli.ts";
import { createCollector } from "./collector.ts";
import { usagePlugin } from "./plugin.ts";
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { vaultKeys } from "./vault.ts";
import { admitOwner, OneThing, ServerRuntime, thingServer } from "@earendil-works/pi-roam/v1/server";
import { MAX_READINGS } from "./model.ts";
import { archivePage } from "./archives.ts";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { checkSource, scanLogs } from "./logs.ts";
import { passivePlans } from "./passive.ts";
import { createImports } from "./imports.ts";
import { ProjectPrivacyPreference, Imports, Collector, PassiveUsage, Directories, ManualMeters, LogUsage, ArchiveUsage, ProbeReadings, KeyStoreKind } from "./contract.ts";
import { readSnapshots } from "./snapshots.ts";

export default defineFacet((host, facet) => {
  const stores = new Map<string, ReturnType<typeof createImports>>();
  function importsFor(state: string, person: string) {
    const path = join(state, "usage-metrics", "imports", person);
    if (!stores.has(path)) stores.set(path, createImports(path));
    return stores.get(path)!;
  }
  host.serve(Imports, (_params, principal, _admitted, self) => {
    if (principal.kind !== "person") throw new Error("Owner required");
    const { list, start, chunk, preview, save, change, cancel } = importsFor(self.registry(ServerRuntime).value.stateDir, principal.person);
    return { list, start, chunk, preview, save, change, cancel };
  }, { admit: admitOwner });
  let collector: ReturnType<typeof createCollector> | undefined;
  function getCollector(stateDir: string) {
    return collector ??= createCollector(join(stateDir, "usage-metrics"), pluginFile(`bin/${process.platform}-${process.arch}/${probeName}`));
  }
  thingServer(host, KeyStoreKind, { implement: () => ({}) });
  contribute(host, usagePlugin.id("collection"), (self) => {
    const runtime = self.registry(ServerRuntime);
    const secrets = self.get(Secrets, {});
    const store = self.get(OneThing, { kind: KeyStoreKind.name });
    self.onLive((ctx) => getCollector(runtime.value.stateDir).start(ctx.abortSignal,
      vaultKeys(secrets, store.thing, join(runtime.value.stateDir, "usage-metrics", "keys.json"), ctx)));
  });
  host.serve(Collector, (_params, _principal, _admitted, self) => {
    const managed = getCollector(self.registry(ServerRuntime).value.stateDir);
    return { status: () => managed.detect(), refresh: managed.refresh,
      add: ({ provider, added }) => managed.add(provider, added), toggle: ({ provider, enabled }) => managed.toggle(provider, enabled),
      setKey: ({ provider, value }) => managed.setKey(provider, value), configure: ({ minutes }) => managed.configure(minutes) };
  }, { admit: admitOwner });
  facet.contribute(Preferences, [Directories, ManualMeters, ProjectPrivacyPreference]);
  host.serve(PassiveUsage, (_params, _principal, _admitted, self) => {
    const home = self.registry(ServerRuntime).value.home;
    return { read: ({ sources }, ctx) => passivePlans(home, sources, Date.now(), ctx.abortSignal) };
  }, { admit: admitOwner });
  host.serve(LogUsage, (_params, principal, _admitted, self) => {
    if (principal.kind !== "person") throw new Error("Owner required");
    const { home, stateDir } = self.registry(ServerRuntime).value;
    const imports = importsFor(stateDir, principal.person);
    return {
      check: ({ path }) => checkSource(home, path),
      scan: async ({ sources, range, now, hideNames }, ctx) => scanLogs(home, [...sources, ...await imports.sources()], now, range, ctx.abortSignal, hideNames),
    };
  }, { admit: admitOwner });
  host.serve(ArchiveUsage, (_params, principal, _admitted, self) => {
    const dir = self.registry(ServerRuntime).value.dataDir;
    return { page: async ({ range, now, after, hideNames }, ctx) => {
      if (principal.kind !== "person") throw new Error("Owner required");
      const page = await archivePage(dir, principal.person, range, now, after, ctx.abortSignal);
      if (hideNames) for (const item of page.items) item.project.name = "";
      return page;
    } };
  }, { admit: admitOwner });
  host.serve(ProbeReadings, (_params, _principal, _admitted, self) => {
    const directory = join(self.registry(ServerRuntime).value.cacheDir, "usage-metrics");
    return { read: async () => {
      const result = await readSnapshots(directory, Date.now());
      const extra = collector?.readings() ?? [];
      const snapshots = JSON.parse(result.meters) as { name: string }[];
      const names = new Set(extra.map((m) => m.name));
      return { ...result, checks: collector?.status().checks ?? [], meters: JSON.stringify([...extra, ...snapshots.filter((m) => !names.has(m.name))].slice(0, MAX_READINGS)) };
    } };
  }, { admit: admitOwner });
});
