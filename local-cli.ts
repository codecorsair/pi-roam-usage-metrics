import { type Check, failureKind } from "./health.ts";
import { access, readFile, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
export const windows = process.platform === "win32";
export const probeName = windows ? "roam-usage.exe" : "roam-usage";
const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT;
export const systemPath = !windows ? "/usr/bin:/bin:/usr/local/bin"
  : systemRoot && isAbsolute(systemRoot) ? join(systemRoot, "System32") : "";

// Allowlist OS settings rather than forwarding the server's secrets or runtime flags.
export function childEnv(path: string, home?: string) {
  const env: NodeJS.ProcessEnv = { PATH: path };
  if (home) env.HOME = home;
  if (windows) {
    if (!systemPath) throw new Error("Windows system directory unavailable");
    env.SystemRoot = systemRoot;
    if (home) {
      env.USERPROFILE = home;
      for (const key of ["APPDATA", "LOCALAPPDATA", "TEMP", "TMP"]) env[key] = process.env[key];
    }
  }
  return env;
}

// The text form can report an earlier date than loginExpiresAt. Never retain the account line.
export function renewalDate(expires: number, text: string) {
  const date = /^Sign-in ends: between (\d{4}-\d{2}-\d{2}) and /m.exec(text)?.[1];
  const early = date ? Date.parse(`${date}T00:00:00Z`) : NaN;
  return early > 0 && early <= expires ? early : expires;
}

function loginFailure(error: unknown, claude: boolean) {
  const e = error as { code?: number; stdout?: string; stderr?: string };
  if (e.code !== 1) return false;
  if (claude) {
    try { return JSON.parse(e.stdout ?? "").loggedIn === false; } catch { return false; }
  }
  return /^Not logged in\s*$/im.test(`${e.stdout ?? ""}\n${e.stderr ?? ""}`);
}

const systemFolders = () => windows
  ? [systemPath, ...(process.env.PATH ?? "").split(delimiter).filter(isAbsolute)]
  : ["/usr/local/bin", "/usr/bin", "/bin", "/opt/homebrew/bin"];

export async function findCLI(home: string, name: string, folders = systemFolders(), extra: string[] = []) {
  for (const folder of [...extra, join(home, ".local/bin"), join(home, ".bun/bin"), ...folders]) {
    const candidate = join(folder, windows ? `${name}.exe` : name);
    if (await access(candidate, constants.X_OK).then(() => stat(candidate)).then(s => s.isFile(), () => false)) return candidate;
  }
}

// Neither commands nor arguments come from a page.
export async function localCLI(home: string, dir: string, binary: string, id: "claude" | "codex", check: Check, signal?: AbortSignal) {
  const folders = systemFolders();
  const env = childEnv(folders.join(delimiter), home);
  const options = { env, windowsHide: true, cwd: dir, timeout: 6000, maxBuffer: 8192, signal };
  const cli = await findCLI(home, id, folders);
  if (!cli) { check.kind = "missing"; return { status: "CLI not installed" }; }
  if (id === "codex") {
    try {
      const auth = await exec(cli, ["login", "status"], options);
      if (!/logged in using chatgpt/i.test(auth.stdout + auth.stderr)) {
        check.kind = /logged in using (an )?api key|not logged in/i.test(auth.stdout + auth.stderr) ? "login" : "failed";
        return { status: check.kind === "login" ? "ChatGPT login required" : "Could not verify sign-in" };
      }
    } catch (error) {
      check.kind = loginFailure(error, false) ? "login" : "failed";
      return { status: check.kind === "login" ? "Sign-in required" : "Could not verify sign-in" };
    }
    const { stdout } = await exec(binary, ["codex-cli"], { ...options, timeout: 20000,
      env: { ...env, ROAM_USAGE_CODEX_CLI: cli } });
    return { status: "Codex CLI", data: JSON.parse(stdout) };
  }
  try {
    const { stdout } = await exec(cli, ["auth", "status", "--json"], options);
    const auth = JSON.parse(stdout);
    if (auth.loggedIn === false || (auth.loggedIn === true && auth.authMethod !== "claude.ai")) {
      check.kind = "login";
      return { status: "Claude subscription login required" };
    }
    if (auth.loggedIn !== true) throw new Error();
    const expires = typeof auth.loginExpiresAt === "string" ? Date.parse(auth.loginExpiresAt) : NaN;
    if (expires > 0 && expires < 253402300799999) {
      const text = await exec(cli, ["auth", "status", "--text"], options).then((result) => result.stdout, () => "");
      check.expires = expires;
      check.renewBy = renewalDate(expires, text);
    }
  } catch (error) {
    check.kind = loginFailure(error, true) ? "login" : "failed";
    return { status: check.kind === "login" ? "Sign-in required" : "Could not verify sign-in" };
  }
  try {
    // Ask the installed client for the Agent SDK's structured usage report. No inference prompt.
    const { stdout } = await exec(binary, ["claude-cli"], { ...options, timeout: 20000,
      env: { ...env, ROAM_USAGE_CLAUDE_CLI: cli } });
    return { status: "Claude SDK", data: JSON.parse(stdout) };
  } catch (error) {
    // Older clients may not implement get_usage. Keep a manually enabled status line as fallback.
    signal?.throwIfAborted();
    if (windows || failureKind(error, true) !== "failed") throw error;
    const line = await readFile(join(dir, "claude-weekly.json"), "utf8").catch(() => undefined);
    if (!line) throw error;
    const data = JSON.parse(line);
    if (data.resets <= Date.now()) throw error;
    check.kind = "cached";
    return { status: "Claude status line", data };
  }
}

// Claude sends its status-line JSON on stdin; save only the probe's numeric output.
// Never alter a user's Claude settings or replace a pre-existing status line.
export const claudeBridge = `#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")"
tmp=$(mktemp ./claude-weekly.XXXXXX)
trap 'rm -f "$tmp"' EXIT
if ./roam-usage claude-statusline > "$tmp" 2>/dev/null; then
  mv -f "$tmp" claude-weekly.json
fi
`;
