# Usage Metrics

See how many tokens you used this week and whether your Claude or Codex plan might run out before it resets. Click **Usage metrics** in Pi Roam’s coding sidebar to open the report.

![Example sidebar with weekly quota forecasts beside a seven-day token chart](media/overview.png)

## Install

```sh
pi-roam plugin install npm:@jbcode/pi-roam-usage-metrics
```

The npm release supports **Linux x64 with glibc**. Roam session reports work immediately. The quota collector is included; you don’t need a separate CLI.

Open **Your settings → Usage Metrics** to add a weekly plan, set an API budget, or [set up automatic quota readings](SETUP.md).

## Where did the tokens go?

Choose **24 hours**, **7 days**, **30 days**, or **All time**. Sort by project or model to compare input, output, and cache usage. **Estimated API value** uses recorded prices, not your subscription bill.

![Example project and model tables sorted by total tokens, with trends and estimated API values](media/breakdown.png)

## Your year in coding

Spot busy days, check your longest streak, and compare the last eight full weeks. The calendar shows the last 12 months, ending with the current month, regardless of the report’s date range.

![Example daily token heatmap with activity streaks and weekly totals](media/activity.png)

## Bring in other sessions

Pi owners can add local session folders or import history from another machine with [roam-usage](https://www.npmjs.com/package/@jbcode/roam-usage). Archives contain usage records, not conversations. Turn on **Anonymize projects** before sharing your report to hide project names.
