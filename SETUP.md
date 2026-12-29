# Usage Metrics setup

Open **Your settings → Usage Metrics** or choose **Usage settings** in the report. You can enter a plan’s current percentage and reset date or an API budget without connecting a provider.

## Automatic Claude and Codex readings

The bundled collector runs on the Pi server. Signing in to a provider in Roam does not sign in its command-line client.

1. Install the official client for each plan you want to track on the server. As the OS user running Pi, run `claude auth login --claudeai` or `codex login` (choose ChatGPT). The collector looks in `~/.local/bin`, `~/.bun/bin` and standard system paths. It also needs system curl.

   On **macOS**, Homebrew’s `/opt/homebrew/bin` is searched too. On **Windows**, the collector looks for `claude.exe` and `codex.exe` (also on `PATH`); the `.cmd` shims that `npm install -g` creates are not used, so install the native client.
2. Run `pi-roam paths` to locate the Pi **state** directory. Inside it, create or edit `usage-metrics/credentials.json` as the server user. Set the file permissions to `0600`. Enable only the clients you use:

   ```json
   {"USE_CLAUDE_CLI": true, "USE_CODEX_CLI": true}
   ```

   On **Windows** this file is not read, because its privacy can’t be checked. Set `ROAM_USAGE_USE_CLAUDE_CLI=1` and/or `ROAM_USAGE_USE_CODEX_CLI=1` in the Pi server’s environment instead, and restart it.

3. Choose **Refresh now** in Usage Metrics settings. The default interval is two hours. Choose **Off** to stop scheduled checks.

The collector asks the signed-in clients for limits without sending a model prompt. Claude’s usage interface is experimental. If you see a sign-in reminder, sign in again on the server and refresh. Claude renewal reminders start no earlier than 24 hours before the earliest reported expiration.

For direct provider access, the server also accepts `ROAM_USAGE_CLAUDE_TOKEN`, `ROAM_USAGE_CODEX_TOKEN`, or `ROAM_USAGE_OPENROUTER_KEY` in its environment or (on Linux and macOS) the same private file. Keep secrets out of session folders and history archives.

## Other session histories

**On the Pi server:** Add a session directory for Claude Code, Codex, Pi, OMP, Meta Muse Code, Google Antigravity CLI, or Gemini CLI. The path refers to the server, not the browser. Recent Claude Code or Codex logs may also contain weekly readings. Token counts alone never determine a plan’s remaining quota.

**On another machine:** Use the separate [roam-usage CLI](https://www.npmjs.com/package/@jbcode/roam-usage) to export usage without conversation text:

```sh
npx @jbcode/roam-usage export --all --anonymize-projects -o usage.jsonl.gz
```

In **Usage imports**, choose **Import archive**, review the summary, then **Save archive**. Importing history does not change your live quotas. Each archive can be up to 64 MiB compressed and 192 MiB expanded.

Omit `--anonymize-projects` to keep the original project labels. The report’s **Anonymize projects** switch only changes what you see; the export flag replaces names in the archive itself.
