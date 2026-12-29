import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { version } from "./help.ts";

// Never ask a shell to interpret a command, or let Windows search the current directory.
export function clientPath(name: string) {
  const variable = name.toUpperCase() + "_CLI";
  const value = process.env[`ROAM_USAGE_${variable}`] ?? process.env[`USAGE_PROBE_${variable}`] ?? name;
  const explicit = value.includes("/") || (process.platform === "win32" && value.includes("\\"));
  if (process.platform !== "win32") return explicit ? resolve(value) : value;
  const exe = /\.exe$/i.test(value) ? value : `${value}.exe`;
  if (explicit) return resolve(exe);
  for (const folder of (process.env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(folder)) continue;
    const path = join(folder, exe);
    if (statSync(path, { throwIfNoEntry: false })?.isFile()) return path;
  }
}

// Never expose tool output, paths, account IDs or credentials in diagnostics.
export function doctor(core: string, json: boolean) {
  const cwd = mkdtempSync(join(tmpdir(), "roam-usage-doctor-"));
  try {
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, LANG: "C.UTF-8" };
    if (process.platform === "win32") {
      env.SystemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT;
      for (const key of ["USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP"]) env[key] = process.env[key];
    }
    const check = (program: string, args: string[]) => spawnSync(program, args, {
      encoding: "utf8", timeout: 8000, killSignal: "SIGKILL", maxBuffer: 32768, cwd,
      env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    });
    function client(name: "claude" | "codex") {
      const path = clientPath(name);
      if (!path) return "not installed";
      const result = check(path, name === "claude" ? ["auth", "status", "--json"] : ["login", "status"]);
      if (result.error) return (result.error as NodeJS.ErrnoException).code === "ENOENT" ? "not installed" : "check failed";
      if (name === "codex") {
        const text = result.stdout + "\n" + result.stderr;
        if (result.status === 0 && /logged in using chatgpt/i.test(text)) return "signed in";
        if (/not logged in|logged in using (an )?api key/i.test(text)) return "sign in with ChatGPT";
      } else {
        try {
          const auth = JSON.parse(result.stdout);
          if (auth?.loggedIn === false) return "sign in";
          if (result.status === 0 && auth?.loggedIn === true) {
            if (auth.authMethod !== "claude.ai") return "subscription login required";
            if (Date.parse(auth.loginExpiresAt) <= Date.now()) return "sign in";
            return "signed in";
          }
        } catch { /* An unsupported status command is not proof of a sign-out. */ }
      }
      return "check failed";
    }
    const curl = process.platform !== "win32" ? "curl"
      : env.SystemRoot && isAbsolute(env.SystemRoot) ? join(env.SystemRoot, "System32", "curl.exe") : undefined;
    const binary = check(core, ["--version"]);
    const result = {
      collector: binary.status !== 0 ? "unavailable" : binary.stdout.trim() !== version ? "version mismatch" : "installed",
      curl: curl && check(curl, ["--disable", "--version"]).status === 0 ? "installed" : "unavailable",
      claude: client("claude"), codex: client("codex"),
      openrouter: process.env.OPENROUTER_API_KEY ? "configured (not verified)" : "not configured",
    };
    if (json) console.log(JSON.stringify(result));
    else {
      console.log(`${version}  ·  Installation check\n`);
      for (const [k, v] of Object.entries(result)) console.log(`  ${k.padEnd(14)}${v}`);
      if (result.claude.includes("sign in") || result.claude.includes("required")) console.log("\n  Claude login: claude auth login --claudeai");
      if (result.codex.includes("sign in")) console.log("\n  Codex login: codex login");
      if (result.collector !== "installed") console.log("\n  Reinstall the package or place the matching roam-usage-core beside the CLI.");
      console.log("\nHistory exports work offline. Provider connections are optional.");
    }
    if (result.collector !== "installed") process.exitCode = 1;
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}
