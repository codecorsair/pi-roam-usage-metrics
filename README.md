# Usage Metrics

See how many tokens you used this week and whether a subscription plan might run out before it resets. Click **Usage metrics** in Pi Roam’s coding sidebar to open the report.

![Example sidebar with weekly quota forecasts beside a seven-day token chart](media/overview.png)

## Install

```sh
pi-roam plugin install npm:@jbcode/pi-roam-usage-metrics
```

Roam session reports work immediately. The quota collector is included and on by default; you don’t need a separate CLI. It reads subscription limits for Claude, Codex, GitHub Copilot, Cursor, Gemini, Grok and [many others](SETUP.md) from their clients signed in on the server, or from an API key you save in settings.

| Pi server | Collector needs |
| --- | --- |
| Linux x64 | glibc 2.34 or later |
| macOS on Apple silicon | macOS 15 or later |
| Windows x64 | The [Microsoft Visual C++ Redistributable](https://aka.ms/vs/17/release/vc_redist.x64.exe) |

On Windows, **Import archive** is not available yet; session folders on the server still work. Pi Roam’s own Windows support is still in progress, and its vault keeps the encryption key for saved API keys unprotected beside its data, guarded only by your Windows profile’s permissions. On other systems the Roam session reports work, but the collector does not run.

Open **Your settings → Usage Metrics** to add a weekly plan, set an API budget, or switch automatic collection on or off per provider. [Setup details](SETUP.md).

## What’s new in 0.2.0

- **Collection is on by default.** The server finds the provider clients and saved sign-ins on it and reads their limits, sending each sign-in only to that provider’s own usage service. Switch any provider off in settings.
- **More providers:** GitHub Copilot, Cursor, Gemini, Grok, Kimi, Kiro, Mistral, Droid, OpenCode Go, Command Code, Alibaba Model Studio, Z.AI, Ollama Cloud, OpenKodo and DeepRelay join Claude, Codex and OpenRouter. Most are tested only against sample answers, and their interfaces may change.
- **Monthly plans** are forecast alongside weekly ones.
- **API keys** are saved in settings and kept in Pi Roam’s vault.
- **If you set `USE_CLAUDE_CLI` or `USE_CODEX_CLI`:** they are no longer read. Use the switches.
- Fixes OpenRouter readings on Windows. `curl` is no longer needed by the plugin.
- Requires Pi Roam 1.11.0 or later.

## Where did the tokens go?

Choose **24 hours**, **7 days**, **30 days**, or **All time**. Sort by project or model to compare input, output, and cache usage. **Estimated API value** uses recorded prices, not your subscription bill.

![Example project and model tables sorted by total tokens, with trends and estimated API values](media/breakdown.png)

## Your year in coding

Spot busy days, check your longest streak, and compare the last eight full weeks. The calendar shows the last 12 months, ending with the current month, regardless of the report’s date range.

![Example daily token heatmap with activity streaks and weekly totals](media/activity.png)

## Bring in other sessions

Pi owners can add local session folders or import history from another machine with [roam-usage](https://www.npmjs.com/package/@jbcode/roam-usage). Archives contain usage records, not conversations. Turn on **Anonymize projects** before sharing your report to hide project names.

## Credits

The subscription readers were inspired by [ai-usagebar](https://github.com/akitaonrails/ai-usagebar) by AkitaOnRails, and follow its research into each provider’s usage interface. Its MIT license ships with this package in `notices/`.
