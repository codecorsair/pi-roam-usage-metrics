// Bundle and run via SSH stdin. No installation, remote writes or transcript copies.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename } from "node:path";
import { passivePlans } from "./passive.ts";
import { visitLogs } from "./logs.ts";
import { DEFAULT_PATHS, type Source } from "./sources.ts";

const sources = Object.entries(DEFAULT_PATHS).map(([harness, path]) => ({ harness, path })) as Source[];
const present = sources.filter(({ path }) => existsSync(homedir() + path.slice(1)));
const now = Date.now();
const stats = await visitLogs(homedir(), present, now, (harness, usage) => {
  const { at, provider, model, counts, cwd, key } = usage;
  process.stdout.write(JSON.stringify({ type: "usage-export-v1", harness, timestamp: at, provider, model, counts,
    project: basename(cwd), key }) + "\n");
  return true;
}, undefined, 8 * 1024 ** 3);
// Write validated readings last so a bounded tail scan of a large export can find them.
const passive = await passivePlans(homedir(), present, now);
for (const plan of passive.plans) {
  const harness = plan.provider === "anthropic" ? "Claude Code" : "Codex";
  for (const { at, percent } of plan.samples) {
    process.stdout.write(JSON.stringify({ type: "quota-export-v1", harness, timestamp: at, percent, resets: plan.resets }) + "\n");
  }
}
console.error(JSON.stringify({ ...stats, activeWeeklyPlans: passive.plans.length, partialQuotaScan: passive.partial }));
if (stats.limited) process.exitCode = 1;
