# Usage Metrics setup

Open **Your settings → Usage Metrics** or choose **Usage settings** in the report. You can enter a plan’s current percentage and reset date or an API budget without connecting a provider.

## Automatic subscription readings

The bundled collector runs on the Pi server and is on by default. Settings lists the providers it detects there (a client or a saved sign-in) and lets you add any other from a list. Signing in to a provider in Roam does not sign in its command-line client.

As the OS user running Pi, sign in to the official client for each plan you want to track:

| Provider | Sign in with | Window | What is read |
| --- | --- | --- | --- |
| Claude | `claude auth login --claudeai` | Weekly | Asks the client |
| Codex | `codex login` (choose ChatGPT) | Weekly | Asks the client |
| GitHub Copilot | `gh auth login --web` | Monthly | Token from `gh auth token`, then GitHub’s quota service |
| Grok | `grok login` | Weekly or monthly | `grok usage --json` |
| Gemini | `agy` (Antigravity CLI 1.5.22 or later) | Weekly | `agy usage --json` |
| Kimi | `kimi` (Kimi Code) | Weekly or monthly | `~/.kimi-code` sign-in, read-only |
| Mistral | `vibe --setup` (Mistral Vibe) | Monthly | `MISTRAL_API_KEY` from `~/.vibe/.env`, read-only |

| Cursor | Cursor app or `cursor-agent login` | Monthly | Saved sign-in, read-only |
| Kiro | `kiro-cli login` | Monthly | Saved sign-in, read-only |
| Droid (Factory) | `droid` (Linux only, needs `secret-tool`) | Weekly or monthly | Keyring sign-in, read-only |
| OpenCode Go | `opencode auth login` | Weekly or monthly | Saved key, read-only |
| Command Code | `commandcode` | Weekly or monthly | Saved sign-in, read-only |
| Alibaba Model Studio | `bl auth login --console` | Weekly or monthly | Saved console token, read-only |
| Z.AI | API key in settings | Weekly | Key you save |
| Ollama Cloud | API key in settings | Weekly or monthly | Key you save |
| OpenKodo | API key in settings | Weekly or monthly | Key you save |
| DeepRelay | API key with `billing:read` in settings | Monthly | Key you save |

Where a plan has both a weekly and a monthly limit, the meter shows whichever is more used.

**API keys** (Z.AI, Ollama Cloud, OpenKodo, DeepRelay, OpenRouter): add the provider in settings and save its key there. Keys are encrypted in Pi Roam’s vault and are never sent back to the browser. On Windows the vault’s own key is not yet encrypted, so your profile’s permissions are what protect them. A backup holds them encrypted; restoring them needs the vault’s recovery key.

Sign-ins for Kimi, Kiro and Droid expire and are never renewed by the collector, so use the client now and then to keep those readings current.

The collector looks in `~/.local/bin`, `~/.bun/bin` and standard system paths (and `~/.grok/bin` for Grok).

On **macOS**, Homebrew’s `/opt/homebrew/bin` is searched too. On **Windows**, the collector looks for `.exe` clients (also on `PATH`); the `.cmd` shims that `npm install -g` creates are not used, so install the native client.

Apart from Claude and Codex, these usage interfaces are undocumented or unstable and may change.

**Perplexity** offers no way to read a subscription limit. Add it under **Quotas & API budgets** as a subscription meter and update the percentage by hand.

Choose **Refresh now** in Usage Metrics settings to check right away. Each provider has its own switch there; turning one off stops its checks and drops its reading. The default interval is two hours. Choose **Off** to stop scheduled checks.

No reading sends a model prompt. Claude’s usage interface is experimental. If you see a sign-in reminder, sign in again on the server and refresh. Claude renewal reminders start no earlier than 24 hours before the earliest reported expiration.

Keep secrets out of session folders and history archives.

## Other session histories

**On the Pi server:** Add a session directory for Claude Code, Codex, Pi, OMP, Meta Muse Code, Google Antigravity CLI, or Gemini CLI. The path refers to the server, not the browser. Recent Claude Code or Codex logs may also contain weekly readings. Token counts alone never determine a plan’s remaining quota.

**On another machine:** Use the separate [roam-usage CLI](https://www.npmjs.com/package/@jbcode/roam-usage) to export usage without conversation text:

```sh
npx @jbcode/roam-usage export --all --anonymize-projects -o usage.jsonl.gz
```

In **Usage imports**, choose **Import archive**, review the summary, then **Save archive**. Importing history does not change your live quotas. Each archive can be up to 64 MiB compressed and 192 MiB expanded.

Omit `--anonymize-projects` to keep the original project labels. The report’s **Anonymize projects** switch only changes what you see; the export flag replaces names in the archive itself.
