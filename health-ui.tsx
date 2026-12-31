import type { ReactNode } from "react";
import { authNotice, type Check, isStale, names, signIn } from "./health.ts";
import css from "./web.module.css";

export function SignInAlerts({ checks, now, open }: { checks: Check[]; now: number; open: () => void }) {
  return <>{checks.map((check) => {
    // Collection is on by default: a client that never gave a reading is not nagged about.
    const notice = check.lastSuccess > 0 && authNotice(check, now);
    return notice && <button type="button" key={check.provider} className={css.signIn} onClick={open}>
      <span>{names[check.provider]} · {notice}</span><span aria-hidden="true">↗</span>
    </button>;
  })}</>;
}

export function ProviderHealth({ check, status, now, toggle }: { check: Check; status: string; now: number; toggle: ReactNode }) {
  const { provider, lastSuccess } = check;
  const found = authNotice(check, now);
  // "Again" only once it has worked here.
  const notice = found === "Sign in again" && !lastSuccess ? "Sign in required" : found;
  const command = check.kind !== "credentials" ? signIn[provider] : undefined;
  const date = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  return <div className={css.providerHealth}>
    <div className={css.line}><label className={css.switchLabel}>{toggle}<strong>{names[provider]}</strong></label><span className={notice ? css.caution : css.quiet}>
      {notice ?? (check.kind === "ok" && !isStale(check, now) ? `Healthy · ${status}` : status)}
    </span></div>
    {lastSuccess > 0 && <small className={css.quiet}>{isStale(check, now) ? "Stale · " : ""}Last reading {date(lastSuccess)}</small>}
    {!notice && check.renewBy > now && <small className={css.quiet}>Renew before {new Date(check.renewBy).toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" })}</small>}
    {notice && <div role="status" className={css.loginHelp}>
      {command ? <>Run this in a terminal on the Pi server, then choose <strong>Refresh now</strong>.
        <code>{command}</code>
        {provider === "codex" && <small>Without a local browser, use <code>codex login --device-auth</code></small>}
      </> : <>Check the key for this provider, then choose <strong>Refresh now</strong>.</>}
    </div>}
  </div>;
}
