# Usage Metrics

A Pi Roam sidebar card and drill-down for weekly plan pacing, API budgets, and session usage by project and model. Click the card after **Places** in the coding sidebar. No separate tool is required for the session report or manually updated budget meters.

```sh
pi-roam plugin install /absolute/path/to/harness-tools/roam-plugins/usage-metrics
```

- **Session report:** 24 hours, 7 days, 30 days, and all time. Includes input, output, cache reads/writes, total tokens, estimated API value, project and model share, and usage graphs. The current UTC calendar year shows a daily heatmap, busiest day, active days, and longest streak, plus the previous eight completed Monday–Sunday weeks in tokens. The year summary is independent of the selected reporting period. Attribution uses the nearest current Roam project; sessions without one are grouped separately. The report includes readable active sessions and, for owners, their own archived sessions. Workers return numbers, not messages. The sidebar and default report share one seven-day scan. It starts on mount, then refreshes every 15 minutes while visible, on range changes, or with **Refresh sessions**, with bounded concurrency and explicit partial coverage on scan limits or refusals.
- **Weekly plans:** Enter the provider's utilization and next reset. The first current reading estimates pace from the start of the seven-day window to the reading timestamp. After 30 minutes of samples, the preliminary forecast blends this with observed usage (weight: sample span divided by six hours). At two hours it is marked early; at six hours the forecast uses only the observed rate. The 24h+ label indicates at least a full day of observations, not a statistical confidence bound. Projected exhaustion is shown only if it falls before reset. Outdated readings are not treated as current. This is an estimate, not a guarantee.
- **API budgets:** Enter the spent amount and its corresponding budget in USD. API-price estimates in the session report are separate from this provider spending figure. Roam's historical entries don't identify the exact credential used; the report doesn't guess.
- **Optional provider readings:** The [optional Blood CLI](../../services/roam-usage/README.md) emits JSON for Claude, Codex and OpenRouter. Schedule it to write to the owner-only snapshot folder (`usage-metrics/` under the Pi cache), or import an individual reading in **Your settings → Usage Metrics**. Give distinct accounts distinct labels and reuse the same label on future readings. Only explicitly configured collector credentials are used. No ai-usagebar dependency. Manual meters and session directories are personal Roam preferences. Legacy browser meters are used until the first settings save. Scheduled readings are visible to owners of that Pi.

The card is a body section, not pinned to the icon bar; the plugin doesn't replace the sidebar footer. All-time totals use Roam’s model usage ledger, including calls such as compactions that can lack a timestamped assistant entry. Date-filtered reports and charts only include timestamped assistant entries. Separate tool charges are excluded. Charts use UTC and show up to 24 months on All time.

Tests: `node --test roam-plugins/usage-metrics/test/*.test.ts` from the repository root.


The live scanner handles at most 500 workspaces per refresh, four concurrently, with a 30-second timeout per job. Each live session reads up to 20,000 entries across up to 256 conversations. Read failures and limits are flagged. The seven-day sidebar scan can wake idle workers.

Archive coverage is owner-only and limited to sessions created by that signed-in owner. Roam 1.10 stops archived workers; the server reads usage fields directly from its local SQLite stores in read-only mode in pages of eight, without restoring sessions. This depends on the 1.10 storage schema; check archive counts after upgrades. Read failures are flagged. No message bodies are returned to the page.

## Portable usage archives

Use the [standalone roam-usage CLI](../../services/roam-usage/README.md) on the machine with your sessions. Run `roam-usage export --all -o usage.jsonl.gz` or `roam-usage export --harness codex --directory ~/.codex/sessions -o codex.jsonl.gz`. Add `--anonymize-projects` to hide project labels. With SSH, run `(umask 077; set -C; ssh user@host 'roam-usage export --all --output -' > remote.jsonl.gz)` on the browser machine. Validate with `roam-usage validate remote.jsonl.gz`.

In **Your settings → Usage Metrics → Usage imports**, select **Import archive**, review the summary and name, then **Save archive**. This is different from importing a single provider reading. The owner-only service stages a private upload in Pi state, verifies the gzip, schema, counts and digest, and stores normalized usage rows per owner. Cancelled/invalid uploads are discarded; unfinished uploads expire after one idle hour or on reinitialization. The original file is not required afterwards. Use **Replace**, **Include in reports** or **Remove** to manage snapshots. Archive imports do not affect live quotas.

Up to 16 saved archives; each up to 64 MiB compressed and 192 MiB expanded. Enabled archives together may contain at most 500,000 records or 256 MiB expanded. Reports share the session directory scan budget below and flag partial results. Identical row digests are rejected; overlap with active directories and other archives is deduplicated where stable identifiers exist. If the preview warns about missing IDs, avoid overlapping sources.

## Session directories

Open **Your settings → Usage Metrics** (or **Usage settings** in the report). Owners can select Claude Code, Codex, Pi, OMP, Meta Muse Code, Google Antigravity CLI, or Google Gemini CLI. The selected harness fills in its normal session folder. Override it, choose **Restore default**, or edit/remove a saved entry. `~` is the Pi server's home, not the browser's. Codex archives can be added separately as `~/.codex/archived_sessions`. No directory is scanned until added. Use dedicated history folders only; scanning includes JSONL subfolders. Gemini also accepts legacy `session-*.json` files. Hidden entries (except Antigravity’s `.system_generated` folders) and nested symlinks are ignored. The server checks access and returns project basenames, models and numeric reports, not message contents.

For the older per-harness directory workflow, run `roam-plugins/usage-metrics/sync-logs.sh <ssh-alias>` from the repository on the Pi host (replace `<ssh-alias>` with a trusted SSH alias). Requires local Bun, Node, and SSH, and remote Node 26. It streams the bundled reader over SSH stdin without installing anything. It scans existing default folders, writing normalized usage rows only to private `~/.cache/usage-metrics/<alias>/<harness>/usage.jsonl` files on the Pi server. No transcripts, full working directories or credentials are copied. Select the corresponding harness and paste the directory printed by the script into **Directory**. The plugin does not discover hosts or automatically include snapshots. **Refresh sessions** rereads local files; rerun the sync command for new remote data. No scheduled SSH access. Empty or missing harnesses leave earlier snapshots unchanged. Check the sync summary for skips and limits.

Maximum 16 directories, 10 nested levels, 100,000 entries, 128 MiB per file, 256 MiB per dashboard scan (8 GiB per export), 500,000 deduplication keys and 1,000 project groups. Counts reflect assistant usage records, not every auxiliary call. Costs include only recorded prices. Codex uses last-request usage and ignores repeated cumulative totals. IDs help deduplicate repeated messages, not all copies or forks. Snapshot projects with identical basenames in the same harness are grouped together.

## Sign-in status and passive weekly limits

**Your settings → Usage Metrics** reads the sign-in method and status of visible built-in and compatible model providers in Global. This is Roam's reported status, not a new login or an independent authentication check. Roam 1.10 does not expose subscription limits or inference response headers to harness extensions. The plugin never calls `authorize`, reads Roam sign-in secrets, or changes how inference runs.

With the sidebar or settings mounted, an owner’s configured Codex and Claude Code directories are checked every five minutes for timestamped weekly limits. No default folder is read until added. Codex `event_msg/token_count` needs a primary or secondary `rate_limits` window of 10,080 minutes. Claude Code needs a timestamped `rate_limit_event` with `rate_limit_info.rateLimitType` of `seven_day`, fractional `utilization`, and `resetsAt` in seconds. Many histories lack these fields. Expired or missing limits do not become zero-percent meters. Use a separate directory per account: a CLI log cannot establish which Roam connection, if any, used the same subscription.

The check reads recent JSONL tails only (up to 5,000 entries, eight nested levels, 32 recently modified files, 1 MiB per tail and 8 MiB total per folder). A reading outside these bounds may be missed. Current weekly samples are also included in new optional exports; an export does not stay current by itself. The existing provider snapshot and manual reading paths remain independent.

## Managed collection on the Pi server

From the repository root, run `bun run pack:roam-usage` with Blood 0.0.26 on PATH (or `BLOOD` pointing to its binary). This builds the current platform's executable and checksum under `bin/` and stages the npm tarball. For a directory install only, `node roam-plugins/usage-metrics/bundle-probe.mjs` suffices. Build before installing/applying. No npm lifecycle scripts, compiler or global CLI install are needed on a Pi using a built tarball. Universal npm builds include the Linux x64 glibc, Apple Silicon macOS and experimental Windows x64 collectors. Verified locally on Linux x64 with system curl.

On Windows the collector ignores `credentials.json` and does not install a POSIX status-line bridge. Opt in with `ROAM_USAGE_USE_CLAUDE_CLI=1` or `ROAM_USAGE_USE_CODEX_CLI=1` in the server environment, with signed-in native `.exe` clients on PATH. Private archive uploads are disabled on Windows servers because POSIX permissions cannot verify Windows ACLs. Use local session directories, or export to a Pi on Linux or macOS instead.

No compatible executable or failed checksum? Session reports, passive and manual readings still work.

On activation Roam installs the checked executable privately under `usage-metrics` in the Pi **state** directory (`pi-roam paths`). The server starts its own collection loop, no cron or external daemon. In **Your settings → Usage Metrics → Automatic collection**, owners can select 15/30/60/120 minutes (default 120), turn off scheduled checks, or refresh now. Status and readings are shared by owners of that Pi. The schedule and latest validated readings survive restarts. A failed request can retain an earlier reading; check its timestamp and provider status. Disabling the plugin stops the polling routine but leaves the private files in place.

No provider calls are enabled until configured. In this state subfolder create `credentials.json` owned by the server's OS user with mode 0600. For the two local CLI integrations it needs only flags, not tokens:

```json
{"USE_CODEX_CLI":true,"USE_CLAUDE_CLI":true}
```

- **Codex:** use `codex login` on this machine with a ChatGPT subscription. The collector checks `codex login status`, then the Blood helper calls `account/rateLimits/read` on the local stdio app server. No prompt or model request is sent.
- **Claude Code:** use `claude auth login --claudeai`. The bundled probe calls the installed client's experimental Agent SDK `get_usage` control protocol (`skip_behaviors: true`) with tools disabled, no session persistence and no user messages. Only the account-wide `rate_limits.seven_day` percentage and reset are used. Verified with Claude Code 2.1.358 and the protocol from `@anthropic-ai/claude-agent-sdk` 0.3.358. This is not the npm SDK runtime and does not bundle a second copy of Claude. No need to keep a session open. On an older CLI without this capability the optional `claude --settings /path/to/pi/state/usage-metrics/claude-usage.json` status-line fallback still works after a normal response. The plugin never edits Claude settings.
- Both clients must use the OS user's default profile. The collector looks under `~/.local/bin`, `~/.bun/bin` and standard system binary paths. It does not use SSH, inspect login files, change sign-ins, or assign a CLI account to a particular Roam provider login.
- **Optional direct mode:** explicitly authorized `ROAM_USAGE_CLAUDE_TOKEN`, `ROAM_USAGE_CODEX_TOKEN`, or `ROAM_USAGE_OPENROUTER_KEY` values can instead be supplied to the Pi server via the same private JSON file or server environment. They take precedence over CLI mode. The last is passed to the child as `OPENROUTER_API_KEY`. Never put secrets in plugin settings or a repo. Direct Claude/Codex endpoints are undocumented and do not refresh credentials. See the Blood probe README.

### Sign-in health

With automatic collection enabled, the collector checks the opted-in CLI sessions on the same schedule as quota collection. A sidebar reminder starts **24 hours** before Claude's earliest reported renewal date (date-only values use midnight UTC), or before `loginExpiresAt` if no earlier date is available. A confirmed sign-out or authentication rejection prompts immediately at the next check. Codex has no assumed expiry. This monitors the server CLI sessions, not Roam's separate OAuth tokens.

Open the reminder for instructions. Run `claude auth login --claudeai` or `codex login` in a terminal on the Pi server, then choose **Refresh now** in Usage Metrics settings. No sign-in is launched automatically. Direct credentials get a configuration warning instead. Recognized network and rate-limit errors do not request login. Failed checks retain the previous in-window reading, label it stale, and suppress its forecast. Only normalized status codes, timestamps and meter data are saved; CLI account details and provider error text are not forwarded.

## Project names in reports

Under **Your settings → Usage Metrics → Report privacy**, turn on **Anonymize projects** to show stable random labels in place of project names across live sessions, archived sessions, session directories and imported history. The account preference stores a random seed, not a list of project names. Disabling the switch shows real labels again; re-enabling it reuses the same aliases. Grouping and totals are unchanged. This is a display setting, not access control: it does not change Roam workspaces, source files, existing archives, or exports. To suppress project names in a new portable file use `roam-usage export --all --anonymize-projects -o private.jsonl.gz`.
