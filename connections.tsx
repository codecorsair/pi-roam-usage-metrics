import { idOf, PI_WORKSPACE, type IdOf } from "@earendil-works/pi-roam/v1";
import { builtInModelProviders, CompatibleKind, ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { useThing, useThings } from "@earendil-works/pi-roam/v1/web";
import { providerAlias, type Meter } from "./model.ts";
import { Brand } from "./icons.tsx";
import css from "./web.module.css";

const INFO = ["info", "source"] as const;
type Kind = ReturnType<typeof builtInModelProviders>[number] | typeof CompatibleKind;
function Connection({ kind, id, name, meters }: { meters?: Meter[]; kind: Kind; id: IdOf<Kind>; name: string }) {
  const hold = useThing(kind, PI_WORKSPACE, id, INFO);
  if (hold.kind !== "ready") return meters ? null : <p className={css.quiet}>{name} · {hold.kind === "loading" ? "Checking…" : "Unavailable"}</p>;
  const { info, source } = hold.held.data;
  if (meters) {
    const claude = info.providerType === "anthropic";
    const openai = ["openai", "openai-codex"].includes(info.providerType);
    if ((!claude && !openai) || source.kind === "none" || info.method !== "oauth") return null;
    if (info.status !== "signInAgain" && meters.some((m) => {
      const key = m.provider ?? providerAlias(m.name);
      return m.kind === "plan" && (claude ? key === "anthropic" : key === "openai" || key === "openai-codex");
    })) return null;
    return <span className={css.missing}><span className={css.withIcon}><Brand provider={info.providerType} label={name} />{name}</span>
      <small>{info.status === "signInAgain" ? "Sign in again in Roam" : "Weekly quota unavailable"}</small></span>;
  }
  const status = source.kind === "none" ? "Not signed in" : info.status === "signInAgain" ? "Sign in again" : "Signed in";
  return <div className={css.line}>
    <strong className={css.withIcon}><Brand provider={info.providerType} label={name} />{name}</strong>
    <span className={css.quiet}>{source.kind !== "none" && (info.method === "oauth" ? "OAuth · " : "API key · ")}{status}</span>
  </div>;
}

export function Connections({ meters }: { meters?: Meter[] }) {
  const listed = useThings(PI_WORKSPACE, { from: "here" });
  const rows = listed.kind === "ready" ? listed.rows.flatMap((row) => {
    if (!row.letIn || row.hidden || row.implements !== ModelProvider.name) return [];
    const kind = [...builtInModelProviders(), CompatibleKind].find((item) => item.name === row.kind);
    const id = kind && idOf(kind, row);
    return kind && id ? [<Connection meters={meters} key={id} id={id} kind={kind} name={row.name} />] : [];
  }) : [];
  if (meters) return <>{rows}</>;
  return <section className={css.sources}>
    <h3>Roam connections</h3>
    {rows.length ? rows : <p className={css.quiet}>{listed.kind === "loading" ? "Checking sign-ins…" : listed.kind === "ready" ? "No visible global providers." : "Provider status unavailable."}</p>}
    <p className={css.quiet}>Roam shares sign-in status, not subscription limits. CLI readings may belong to a different account.</p>
  </section>;
}

// Usage records name an added provider by its thing id. Show the name it has here instead.
export function useProviderName() {
  const listed = useThings(PI_WORKSPACE, { from: "here" });
  const names = new Map<string, string>(listed.kind === "ready" ? listed.rows.flatMap((row) => {
    if (row.implements !== ModelProvider.name) return [];
    const kind = [...builtInModelProviders(), CompatibleKind].find((item) => item.name === row.kind);
    const id = kind && idOf(kind, row);
    return id ? [[id, row.name] as const] : [];
  }) : []);
  // Imported or removed providers have no name here; an opaque id tells the reader nothing.
  return (provider: string) => names.get(provider) ?? (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(provider) ? "Custom provider" : provider);
}
