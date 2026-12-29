import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { expandHome } from "../../roam-plugins/usage-metrics/logs.ts";
import { readPortable, writePortable } from "../../roam-plugins/usage-metrics/portable.ts";
import { DEFAULT_PATHS, EXPORT_DIR, type Source } from "../../roam-plugins/usage-metrics/sources.ts";

import { help } from "./help.ts";
class UsageError extends Error {}
function date(value: string | undefined, end = false) {
  if (value === undefined) return end ? Infinity : 0;
  const time = Date.parse(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !(time >= 0) || new Date(time).toISOString().slice(0, 10) !== value) throw new UsageError("Expected a UTC date after 1969 (YYYY-MM-DD)");
  return time + (end ? 86400000 : 0);
}
const presets = Object.keys(DEFAULT_PATHS) as Source["harness"][];
function harness(name: string) {
  const lower = name.trim().toLowerCase();
  const key = presets.find(h => lower === EXPORT_DIR[h] || lower === h.toLowerCase());
  if (!key) throw new UsageError("Unknown harness; see roam-usage export --help");
  return key;
}
async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (args.length === 1 && ["--help", "-h"].includes(args[0]!)) return console.log(help(command));
  if (command === "inspect" || command === "validate") {
    if (args.length !== 1 || !args[0]) throw new UsageError(help(command));
    const summary = await readPortable(args[0]);
    console.log(JSON.stringify(command === "inspect" ? summary : { valid: true, digest: summary.digest, records: summary.records }));
    return;
  }
  if (command !== "export") throw new UsageError(help(command));
  const { values: v } = parseArgs({ args, strict: true, options: {
    all: { type: "boolean" }, harness: { type: "string" }, home: { type: "string" }, directory: { type: "string" },
    since: { type: "string" }, until: { type: "string" }, "anonymize-projects": { type: "boolean" }, output: { type: "string", short: "o" },
  } });
  if (!!v.all === !!v.harness || !v.output || v.home === "" || v.directory === "") throw new UsageError(help(command));
  const selected = v.all ? presets : [...new Set(v.harness!.split(",").map(harness))];
  if (v.directory && selected.length !== 1) throw new UsageError("--directory requires a single --harness");
  const since = date(v.since), until = date(v.until, true);
  if (since >= until) throw new UsageError("--since cannot follow --until");
  const home = resolve(v.home ?? homedir());
  const sources: Source[] = [];
  for (const h of selected) {
    const dir = v.directory ?? DEFAULT_PATHS[h];
    const path = resolve(expandHome(home, dir));
    try {
      if (!(await stat(path)).isDirectory()) throw new Error("Expected a directory");
      sources.push({ harness: h, path });
    } catch (error) {
      if (!v.all || (error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`Cannot open ${h} directory`);
    }
  }
  if (!sources.length) throw new Error("No supported session directories found");
  const summary = await writePortable({ home, sources, output: v.output, since, until, anonymize: !!v["anonymize-projects"] });
  console.error(JSON.stringify(summary));
}
try { await main(); } catch (error) {
  const code = (error as NodeJS.ErrnoException).code;
  console.error(code === "EEXIST" ? "Output already exists; choose another filename" : code ? "Cannot process archive or arguments; check paths, permissions and --help" : (error as Error).message);
  process.exitCode = error instanceof UsageError || code?.startsWith("ERR_PARSE_ARGS") ? 2 : 1;
}
