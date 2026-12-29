import { arr, bool, int, method, num, obj, oneOf, opt, lit, union, nullable, Server, Session, SessionId, str } from "@earendil-works/pi-roam/v1";
import { HEALTH, PROVIDERS } from "./health.ts";
import { MAX_METERS, RANGES, type Meter } from "./model.ts";
import { DEFAULT_PATHS, type Source } from "./sources.ts";
import { usagePlugin } from "./plugin.ts";

const Counts = obj({ input: int(), output: int(), cacheRead: int(), cacheWrite: int(), total: int(), cost: num() });
const Buckets = arr(obj({ at: int(), counts: Counts }));
const Report = obj({
  counts: Counts, buckets: Buckets, limited: bool(),
  models: arr(obj({ provider: str(), model: str(), counts: Counts, buckets: Buckets })),
  days: arr(obj({ at: int(), tokens: int() })),
});

export const SessionUsage = usagePlugin.remote("session-usage", {
  version: 2,
  params: { session: SessionId },
  hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  methods: { summarize: method(obj({ range: oneOf(...RANGES), now: int({ min: 0, max: 253_402_300_799_999 }) }), Report) },
  ticks: { read: { gives: ["summarize"] } },
});

const Checks = arr(obj({ provider: oneOf(...PROVIDERS), kind: oneOf(...HEALTH), expires: int(), renewBy: int(), lastSuccess: int() }));

// Serialized, whitelisted meter data only. Raw files never cross the wire.
export const ProbeReadings = usagePlugin.remote("probe-readings", {
  version: 2,
  params: {},
  hostAddress: () => Server(),
  admission: obj({}),
  methods: { read: method(obj({}), obj({ meters: str({ max: 65536 }), rejected: bool(), checks: Checks })) },
});

export const ArchiveUsage = usagePlugin.remote("archive-usage", {
  version: 2, params: {}, hostAddress: () => Server(), admission: obj({}),
  methods: { page: method(obj({ hideNames: bool(), range: oneOf(...RANGES), now: int({ min: 0, max: 253_402_300_799_999 }), after: str({ max: 64 }) }),
    obj({ items: arr(obj({ session: str(), project: obj({ id: str(), name: str() }), report: Report })), skipped: int(), next: str() })) },
});


const SourceSchema = obj({ harness: oneOf(...Object.keys(DEFAULT_PATHS) as [Source["harness"], ...Source["harness"][]]), path: str({ min: 1, max: 1024 }) });
const Sources = arr(SourceSchema, { max: 16 });
export const ProjectPrivacyPreference = usagePlugin.preference<{ enabled: boolean; seed: string }>("project-privacy", {
  version: 1, schema: obj({ enabled: bool(), seed: str({ max: 64 }) }), default: { enabled: false, seed: "" },
});
export const Directories = usagePlugin.preference<Source[]>("directories", { version: 1, schema: Sources, default: [] });
const identity = { id: str({ max: 100 }), name: str({ min: 1, max: 64 }), provider: opt(str({ max: 100 })) };
const MeterSchema = union([
  obj({ ...identity, kind: lit("plan"), resets: int(), samples: arr(obj({ at: int(), percent: num() }), { min: 1, max: 28 }) }),
  obj({ ...identity, kind: lit("api"), spent: num(), budget: num(), at: int() }),
]);
// Null means this person hasn't saved a Roam preference yet. Keep their existing browser meters until then.
export const ManualMeters = usagePlugin.preference<Meter[] | null>("manual-meters", {
  version: 1, schema: nullable(arr(MeterSchema, { max: MAX_METERS })), default: null,
});
export const LogUsage = usagePlugin.remote("log-usage", {
  version: 3, params: {}, hostAddress: () => Server(), admission: obj({}),
  methods: {
    check: method(SourceSchema, obj({ status: oneOf("ok", "missing", "invalid", "unreadable") })),
    scan: method(obj({ hideNames: bool(), sources: Sources, range: oneOf(...RANGES), now: int({ min: 0, max: 253_402_300_799_999 }) }),
      obj({ items: arr(obj({ project: obj({ id: str(), name: str() }), report: Report })), files: int(), skipped: int(), limited: bool() })),
  },
});

export const PassiveUsage = usagePlugin.remote("passive-usage", {
  version: 1, params: {}, hostAddress: () => Server(), admission: obj({}),
  methods: { read: method(obj({ sources: Sources }), obj({ plans: arr(MeterSchema, { max: 16 }), partial: bool() })) },
});

const CollectorStatus = obj({ minutes: int(), last: int(), health: str(), statuses: arr(str()), checks: Checks, running: bool() });
export const Collector = usagePlugin.remote("collector", {
  version: 2, params: {}, hostAddress: () => Server(), admission: obj({}),
  methods: {
    status: method(obj({}), CollectorStatus), refresh: method(obj({}), CollectorStatus),
    configure: method(obj({ minutes: int({ min: 0, max: 120 }) }), CollectorStatus),
  },
});

const SummaryFields = {
  records: int(), tokens: int(), projects: int(), first: int(), last: int(), harnesses: arr(str()), unkeyed: int(), digest: str(),
};
const ImportItems = obj({ items: arr(obj({ ...SummaryFields, id: str(), name: str(), enabled: bool(), added: int() })) });
const Upload = obj({ id: str({ max: 64 }) });
export const Imports = usagePlugin.remote("imports", {
  version: 1, params: {}, hostAddress: () => Server(), admission: obj({}),
  methods: {
    list: method(obj({}), ImportItems), start: method(obj({}), Upload),
    chunk: method(obj({ id: str({ max: 64 }), offset: int({ min: 0 }), data: str({ max: 131072 }) }), obj({ offset: int() })),
    preview: method(Upload, obj(SummaryFields)),
    save: method(obj({ id: str({ max: 64 }), name: str({ min: 1, max: 80 }), replace: str({ max: 64 }), enabled: bool() }), ImportItems),
    change: method(obj({ id: str({ max: 64 }), action: oneOf("enable", "disable", "remove") }), ImportItems),
    cancel: method(Upload, obj({})),
  },
});
