# Releasing

The origin is `git.jb.codes/jb/pi-roam-usage-metrics`; [`codecorsair/pi-roam-usage-metrics`](https://github.com/codecorsair/pi-roam-usage-metrics) on GitHub is its push mirror. Commit and push to Gitea only.

1. Bump `package.json` and `plugin.json` for the plugin; for the CLI also `cli/package.json`, `cli/package.blood`, `cli/main.blood` and the version `collector.ts` expects. Bump the plugin whenever the CLI it embeds changes. Push to `main`.
2. Gitea CI (`.gitea/workflows/ci.yml`) tests and packs. If npm lacks the version, it pushes the tag `v<plugin>+cli.<cli>`.
3. The mirror carries the tag to GitHub, where `.github/workflows/publish.yml` builds it again and stages it on npm through trusted publishing.
4. Approve the staged package on npmjs.com with 2FA.

If staging fails, fix the cause and rerun the GitHub run. If the tag itself is wrong, delete it on Gitea and push again. A manual run of **Publish** builds and packs without staging.

The Gitea runner builds Linux only. GitHub builds each core on Linux, macOS and Windows and assembles the released packages.

## One-time npm setup

For each package this repository publishes, its trusted publisher on npmjs.com is: GitHub Actions, user `codecorsair`, repository `pi-roam-usage-metrics`, workflow `publish.yml`, no environment, **stage only**. npm expects a first publish within two days of setting it up.
