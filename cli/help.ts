import manifest from "./package.json" with { type: "json" };
export const version = `roam-usage ${manifest.version}`;
export const providers = new Map([
  ["claude-cli", "Read Claude's all-model weekly limit. Sign in with: claude auth login --claudeai\nOverride the executable with ROAM_USAGE_CLAUDE_CLI."],
  ["codex-cli", "Read the Codex weekly limit. Sign in with ChatGPT using: codex login\nOverride the executable with ROAM_USAGE_CODEX_CLI."],
  ["claude-statusline", "Read Claude Code status-line JSON from stdin (up to 1 MiB). No network request."],
  ["claude", "Read Claude weekly limits via curl. Requires ROAM_USAGE_CLAUDE_TOKEN (OAuth)."],
  ["codex", "Read Codex weekly limits via curl. Requires ROAM_USAGE_CODEX_TOKEN (OAuth)."],
  ["openrouter", "Read the configured key budget via curl. Requires OPENROUTER_API_KEY."],
]);
const topics = new Map([
  ["export", `Usage: roam-usage export (--all | --harness LIST) -o FILE [options]

  --all                   Scan existing standard session folders
  --harness LIST          Comma-separated: pi, omp, claude, codex, muse,
                          gemini, antigravity
  --home DIR              Read standard folders under a backup home
  --directory DIR         Override the folder for one harness
  --since YYYY-MM-DD      First day (inclusive, UTC)
  --until YYYY-MM-DD      Last day (inclusive, UTC)
  --anonymize-projects    Use fresh readable aliases, e.g. Fern Badger-12A0G
  -o, --output FILE       New .jsonl.gz file, or - for binary stdout

Summary goes to stderr. Existing files are never overwritten.
  roam-usage export --all -o usage.jsonl.gz
  roam-usage export --harness codex --directory ./sessions -o codex.jsonl.gz`],
  ["inspect", "Usage: roam-usage inspect FILE.jsonl.gz\n\nValidate the entire archive and print JSON totals, UTC millisecond timestamps,\nharnesses and digest. No transcripts or project labels are printed."],
  ["validate", "Usage: roam-usage validate FILE.jsonl.gz\n\nCheck gzip integrity, version, schema, totals and digest. Print a JSON receipt\non success. Exit 1 for an unreadable or invalid archive."],
  ["doctor", `Usage: roam-usage doctor [--json]

Check the collector version, curl and local client sign-ins. No quota requests
or model prompts. Optional integrations can be absent. Use --json for scripts.
Exit 1 if the bundled collector is missing or incompatible.`],
]);
export function help(topic?: string) {
  if (!topic) return `${version}  ·  Coding history and subscription usage

Usage: roam-usage <command> [options]

History  (offline)
  export      Save session usage to a portable .jsonl.gz archive
  inspect     Print totals, date range and harnesses as JSON
  validate    Verify an archive without importing it

Provider readings  (one JSON object on stdout)
  claude-cli, codex-cli    Weekly quota via a signed-in client
  claude-statusline        Claude status-line JSON from stdin
  claude, codex            Direct OAuth requests via curl
  openrouter               API key budget via curl

Diagnostics
  doctor [--json]          Check installation and sign-in status
  -v, --version            Show version
  -h, --help               Show help; try roam-usage help export

Examples
  roam-usage export --all -o usage.jsonl.gz
  roam-usage inspect usage.jsonl.gz
  roam-usage claude-cli`;
  if (providers.has(topic)) return `Usage: roam-usage ${topic} [label]\n\n${providers.get(topic)}\nPrints a single JSON reading. Use only a non-secret display label.`;
  return topics.get(topic);
}
