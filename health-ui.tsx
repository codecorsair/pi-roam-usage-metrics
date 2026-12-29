import { authNotice, type Check, isStale, names, signIn } from "./health.ts";
import css from "./web.module.css";

export function SignInAlerts({ checks, now, open }: { checks: Check[]; now: number; open: () => void }) {
  return <>{checks.map((check) => {
    const notice = authNotice(check, now);
    return notice && <button type="button" key={check.provider} className={css.signIn} onClick={open}>
      <span>{names[check.provider]} · {notice}</span><span aria-hidden="true">↗</span>
    </button>;
  })}</>;
}

export function ProviderHealth({ check, status, now }: { check: Check; status: string; now: number }) {
  const notice = authNotice(check, now);
  const { provider, lastSuccess } = check;
  const command = check.kind !== "credentials" && provider !== "openrouter" ? signIn[provider] : undefined;
  const date = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  return <div className={css.providerHealth}>
    <div className={css.line}><strong>{names[provider]}</strong><span className={notice ? css.caution : css.quiet}>
      {notice ?? (check.kind === "ok" && !isStale(check, now) ? `Healthy · ${status}` : status)}
    </span></div>
    {lastSuccess > 0 && <small className={css.quiet}>{isStale(check, now) ? "Stale · " : ""}Last reading {date(lastSuccess)}</small>}
    {!notice && check.renewBy > now && <small className={css.quiet}>Renew before {new Date(check.renewBy).toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" })}</small>}
    {notice && <div role="status" className={css.loginHelp}>
      {command ? <>Run this in a terminal on the Pi server, then choose <strong>Refresh now</strong>.
        <code>{command}</code>
        {provider === "codex" && <small>Without a local browser, use <code>codex login --device-auth</code></small>}
      </> : <>Check the collector credential on the Pi server, then choose <strong>Refresh now</strong>.</>}
    </div>}
  </div>;
}
