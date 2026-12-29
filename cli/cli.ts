#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { clientPath, doctor } from "./doctor.ts";
import { help, providers, version } from "./help.ts";

// npm runs a JS bundle via Node, while the standalone entry lives in Bun's virtual filesystem.
// Bun's virtual drive can arrive percent-encoded (B:/%7EBUN) on Windows.
const compiled = /^\/(?:[a-z]:\/)?(?:\$bunfs|~bun)\//i.test(decodeURIComponent(new URL(import.meta.url).pathname));
const location = realpathSync(compiled ? process.execPath : fileURLToPath(import.meta.url));
const dir = dirname(location);
const platformDir = join(dir, `${process.platform}-${process.arch}`);
const core = join(!compiled && existsSync(platformDir) ? platformDir : dir,
  process.platform === "win32" ? "roam-usage-core.exe" : "roam-usage-core");
const [command, ...args] = process.argv.slice(2);
const flag = (arg: string) => arg === "--help" || arg === "-h";
function invalid() {
  console.error("Invalid command or arguments. Run 'roam-usage --help' for usage.");
  process.exitCode = 2;
}
if (!command || ((flag(command) || command === "help") && args.length <= 1) || (args.length === 1 && flag(args[0]))) {
  const text = help(!command || flag(command) || command === "help" ? args[0] : command);
  if (text) console.log(text); else invalid();
} else if (["-v", "--version"].includes(command) && !args.length) {
  console.log(version);
} else if (["export", "inspect", "validate"].includes(command)) {
  await import("./history.ts");
} else if (command === "doctor" && (!args.length || (args.length === 1 && args[0] === "--json"))) {
  try { doctor(core, !!args.length); }
  catch { console.error("Unable to run diagnostics. Check temporary directory permissions."); process.exitCode = 1; }
} else if (providers.has(command) && args.length <= 1 && !args[0]?.startsWith("-")) {
  if (process.platform === "win32" && (command === "claude-cli" || command === "codex-cli")) {
    const name = command === "claude-cli" ? "claude" : "codex";
    const path = clientPath(name);
    if (!path) {
      console.error(`Install ${name}.exe and add it to PATH.`);
      process.exit(1);
    }
    process.env[`ROAM_USAGE_${name.toUpperCase()}_CLI`] = path;
  }
  const proc = spawnSync(core, [command, ...args], { stdio: "inherit" });
  if (proc.error) console.error("Cannot run roam-usage-core. Reinstall the package for this OS and architecture.");
  process.exitCode = proc.status ?? 1;
} else invalid();
