// Shared plumbing for the readers: credentials stay in memory and only fixed hosts are called.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { childEnv } from "./local-cli.ts";

const exec = promisify(execFile);
export type Usage = { percent: number; resets: number; period: number; label: string };
/** No reading, but nothing went wrong that a retry would explain. */
export type Skip = { skip: "missing" | "login" | "failed"; status: string };
export type ProviderIO = { fetch: typeof fetch; folders?: string[] };
export type Context = ProviderIO & { home: string; cwd: string; signal?: AbortSignal; token?: string };

export const fields = (v: unknown): Record<string, unknown> => v && typeof v === "object" ? v as Record<string, unknown> : {};
// Exit codes shared with the native collector: 3 sign-in, 4 rate limit, 5 network.
export const failure = (code: number) => Object.assign(new Error("Provider request failed"), { code });
export const missing: Skip = { skip: "missing", status: "CLI not installed" };
export const signedOut: Skip = { skip: "login", status: "Sign-in required" };

export function number(value: unknown) {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
}
export async function request(context: Context, url: string, headers: Record<string, string>, body?: string) {
  if (!Object.values(headers).every((value) => /^[ -~]{1,8192}$/.test(value))) throw new Error("Unsafe credential");
  const timeout = AbortSignal.timeout(12_000);
  let response: Response;
  try {
    response = await context.fetch(url, { ...(body !== undefined && { method: "POST", body }), headers: { Accept: "application/json", ...headers }, redirect: "error",
      signal: context.signal ? AbortSignal.any([context.signal, timeout]) : timeout });
  } catch { throw failure(5); }
  if (response.status === 401) throw failure(3);
  if (response.status === 429) throw failure(4);
  if (!response.ok) throw Object.assign(new Error("Provider request failed"), { status: response.status });
  const reply = await response.text();
  if (reply.length > 65536) throw new Error("Oversized response");
  return fields(JSON.parse(reply));
}

export async function run(context: Context, cli: string, args: string[], env: Record<string, string> = {}) {
  const base = childEnv(process.env.PATH ?? "", context.home);
  // Clients keep sign-ins in the desktop keyring or a moved config directory.
  for (const key of ["XDG_CONFIG_HOME", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "GH_CONFIG_DIR"]) {
    if (process.env[key]) base[key] = process.env[key];
  }
  const { stdout } = await exec(cli, args, { env: { ...base, ...env }, cwd: context.cwd, windowsHide: true,
    timeout: 30_000, maxBuffer: 65536, signal: context.signal });
  return stdout;
}

export const optional = (path: string) => readFile(path, "utf8").catch((e: NodeJS.ErrnoException) => {
  if (e.code === "ENOENT") return undefined;
  throw e;
});
