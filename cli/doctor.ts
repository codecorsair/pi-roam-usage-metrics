import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { version } from "./help.ts";

// Never expose tool output, paths, account IDs or credentials in diagnostics.
export function doctor(core: string, json: boolean) {
  const cwd = mkdtempSync(join(tmpdir(), "roam-usage-doctor-"));
  try {
    const check = (program: string, args: string[]) => spawnSync(program, args, {
      encoding: "utf8", timeout: 8000, killSignal: "SIGKILL", maxBuffer: 32768, cwd,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: "C.UTF-8" }, stdio: ["ignore", "pipe", "pipe"],
    });
    function client(name: "claude" | "codex") {
      const variable = name.toUpperCase() + "_CLI";
      const path = process.env[`ROAM_USAGE_${variable}`] ?? process.env[`USAGE_PROBE_${variable}`] ?? name;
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
    const binary = check(core, ["--version"]);
    const result = {
      collector: binary.status !== 0 ? "unavailable" : binary.stdout.trim() !== version ? "version mismatch" : "installed",
      curl: check("curl", ["--disable", "--version"]).status === 0 ? "installed" : "unavailable",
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
