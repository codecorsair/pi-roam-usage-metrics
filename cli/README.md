# roam-usage

**Carry your coding history between machines without copying conversations.** `roam-usage` exports token counts and recorded costs from seven coding tools. It can also check Claude and Codex weekly quotas and OpenRouter key budgets. Use it in a shell, in scripts, or with Usage Metrics in Pi Roam.

History commands run offline. They don't need a provider account, an API key, or a running Roam server.

## Install

**Linux x64** with glibc 2.34 or later, **macOS 15 or later on Apple silicon**, or **Windows x64** with the [Microsoft Visual C++ Redistributable](https://aka.ms/vs/17/release/vc_redist.x64.exe). The npm package requires Node.js 22.19 or newer. It includes the native quota collector, has no runtime npm dependencies, and needs no install scripts.

```sh
npm install --global @jbcode/roam-usage
roam-usage --help
roam-usage doctor
```

For a one-off export, use `npx @jbcode/roam-usage export --all -o usage.jsonl.gz`. For machines without Node, see [standalone installation](#standalone-installation).

![Example terminal output of roam-usage doctor showing the collector, curl, Claude, Codex and OpenRouter status](media/doctor.png)

`doctor` checks the collector version, curl availability, and the local clients' sign-in status. It checks only whether an OpenRouter key is set. It doesn't fetch quotas or make model requests. Missing optional clients are fine. Use `roam-usage doctor --json` in scripts.

## Export your first archive

Run these commands **on the machine with the session logs**:

```sh
roam-usage export --all -o workstation.jsonl.gz
roam-usage inspect workstation.jsonl.gz
roam-usage validate workstation.jsonl.gz
```

`export` writes a new, private gzip file and reports totals and skipped files on stderr. It won't overwrite a file. `inspect` prints a JSON summary with dates, harnesses, and counts. `validate` checks the whole archive and prints a JSON receipt. You can use either without importing anything.

| Tool | `--harness` | Default directory |
| --- | --- | --- |
| Claude Code | `claude` | `~/.claude/projects` |
| Codex | `codex` | `~/.codex/sessions` |
| Pi | `pi` | `~/.pi/agent/sessions` |
| OMP | `omp` | `~/.omp/agent/sessions` |
| Meta Muse Code | `muse` | `~/.local/share/muse/sessions` |
| Gemini CLI | `gemini` | `~/.gemini/tmp` |
| Antigravity CLI | `antigravity` | `~/.gemini/antigravity-cli/brain` |

`--all` checks the existing directories above, not your entire disk or Roam databases. Select a single custom folder, a mounted backup, or a date range:

```sh
roam-usage export --harness codex --directory ~/.codex/archived_sessions -o older.jsonl.gz
roam-usage export --all --home /mnt/backup/home/me -o backup.jsonl.gz
roam-usage export --harness pi,omp,claude --since 2026-01-01 --until 2026-01-31 \
  --anonymize-projects -o january.jsonl.gz
```

Dates are inclusive, in UTC. Costs come from recorded prices, not estimates of your subscription bill. Many harnesses record token counts but no price.

### From another machine

Install `roam-usage` on the remote host, then run this **on the computer with your browser**. Replace `user@host` with your SSH destination. Only the archive goes to stdout; the progress summary stays on stderr.

```sh
(umask 077; set -C; ssh user@host 'roam-usage export --all -o -' > remote.jsonl.gz) &&
roam-usage validate remote.jsonl.gz
```

If SSH can't find the command, use its absolute path on the remote host. Alternatively, create the archive there and copy it using `scp`.

## Import into Pi Roam

With the Usage Metrics plugin installed, open **Your settings → Usage Metrics → Usage imports**.

- **History archive** (`.jsonl.gz`): choose **Import archive**, review the totals and dates, give it a name, then **Save archive**. Use **Replace** after a fresh export. Archives don't change live quotas.
- **Provider reading** (`.json`): choose **Import reading** to save one quota or budget reading to your account. This does not add session history.

![Usage imports in Pi Roam, with a three-tool archive preview and the separate provider reading action](media/imports.png)

Use **Include in reports** to compare totals with and without an archive. Stable record IDs help deduplicate overlapping sources. If `inspect` reports `unkeyed` records, avoid importing overlapping histories for those sessions.

## Check a quota or budget

Sign in with the official clients first: `claude auth login --claudeai` or `codex login` using ChatGPT. Then run:

```sh
roam-usage claude-cli
roam-usage codex-cli
roam-usage openrouter 'Work budget'
```

Each successful command prints one JSON object. To save a reading for import, run `roam-usage codex-cli > codex.json` in a private directory. Example weekly reading (timestamps are Unix milliseconds):

```json
{"version":1,"provider":"openai-codex","kind":"plan","name":"Codex weekly","at":1767225600000,"percent":24,"resets":1767571200000}
```

| Command | What it uses |
| --- | --- |
| `claude-cli` | Claude Code's experimental Agent SDK `get_usage` protocol. Reports the all-model seven-day window. Override the client path with `ROAM_USAGE_CLAUDE_CLI`. |
| `codex-cli` | Codex app-server `account/rateLimits/read`. Override the client path with `ROAM_USAGE_CODEX_CLI`. |
| `claude-statusline` | Claude status-line JSON on stdin, up to 1 MiB. No network call. A weekly window must be present. |
| `openrouter` | `OPENROUTER_API_KEY` with a configured spending limit. Requires curl. |
| `claude` / `codex` | Optional direct OAuth access via curl using `ROAM_USAGE_CLAUDE_TOKEN` or `ROAM_USAGE_CODEX_TOKEN`, **not** API keys. These endpoints are undocumented. Prefer the signed-in clients. |

Client commands send no model prompts. The official clients manage their own sign-in and refresh. Direct commands don't refresh credentials. Use a secret manager, never a token as a command argument or display label. Legacy `USAGE_PROBE_` variables remain accepted. The [ai-usagebar endpoint notes](https://github.com/akitaonrails/ai-usagebar/blob/main/docs/vendor-endpoints.md) informed the direct integration; no `ai-usagebar` installation is needed.

## Privacy and limits

Archives contain timestamps, provider and model labels, token and cost figures, project basenames, and hashed identifiers where available. They omit conversation text, tool arguments, credentials and full working directories. `--anonymize-projects` gives each project directory a readable random name such as `Fern Badger-12A0G`. It stays consistent within the archive, including across tools that record the same directory. Each new export generates fresh names. The mapping is never written to disk. **Gzip isn't encryption.** Keep archives private.

Format: UTF-8 JSON Lines in gzip, with a v1 manifest, `usage-export-v1` rows and a summary. Validation checks the schema, row count, total tokens, gzip integrity and SHA-256 over the rows including LF delimiters. It cannot verify who produced a file. Limits: 64 MiB compressed, 192 MiB expanded, 500,000 records. Split larger histories by date or directory. Check `skipped` in the export summary for unreadable, malformed or oversized inputs.

## Help and exit codes

Use `roam-usage help export` or `roam-usage <command> --help`. Commands return `0` on success. Errors go to stderr.

| Code | Meaning |
| --- | --- |
| 1 | Invalid archive, unavailable reading, collector problem, or other failure |
| 2 | Invalid arguments or missing provider configuration |
| 3 | Provider explicitly rejected authentication |
| 4 | Provider rate limited the request |
| 5 | Recognized network failure |

## Standalone installation

Download the archive for your platform (`linux-x64`, `darwin-arm64` or `win32-x64`) and its `.sha256` file into one folder. Keep the two executables together. The standalone CLI embeds a Bun runtime and needs no Node, Bun or Blood installation. The npm package uses your existing Node runtime instead. Both include the same Blood collector.

Linux (on macOS, use `shasum -a 256 -c` and `darwin-arm64`):

```sh
sha256sum -c roam-usage-v0.1.1-linux-x64.tar.gz.sha256 &&
tar -xzf roam-usage-v0.1.1-linux-x64.tar.gz &&
mkdir -p "$HOME/.local/bin" &&
install -m755 roam-usage-v0.1.1-linux-x64/roam-usage roam-usage-v0.1.1-linux-x64/roam-usage-core "$HOME/.local/bin/"
export PATH="$HOME/.local/bin:$PATH"
roam-usage doctor
```

The macOS executables are not notarized. If Gatekeeper blocks a downloaded copy, check its checksum, then run `xattr -d com.apple.quarantine` on both files.

Windows, in PowerShell (compare the hash with the `.sha256` file):

```powershell
(Get-FileHash roam-usage-v0.1.1-win32-x64.tar.gz).Hash
tar -xzf roam-usage-v0.1.1-win32-x64.tar.gz
.\roam-usage-v0.1.1-win32-x64\roam-usage.exe doctor
```

The shell examples above use POSIX quoting and `umask`. In PowerShell, write output with `-o` rather than redirecting, and give full paths instead of `~`. On Windows, set `ROAM_USAGE_CODEX_CLI` or `ROAM_USAGE_CLAUDE_CLI` if `doctor` doesn't find a client; `.cmd` shims from `npm install -g` aren't used.

## License

MIT. Third-party notices are included in the distribution.
