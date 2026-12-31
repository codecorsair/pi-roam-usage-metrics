# Releasing

The origin is `git.jb.codes/jb/pi-roam-usage-metrics`; [`codecorsair/pi-roam-usage-metrics`](https://github.com/codecorsair/pi-roam-usage-metrics) on GitHub is its push mirror. Commit and push to Gitea only.

1. Bump `package.json` and `plugin.json` for the plugin; for the CLI also `cli/package.json`, `cli/package.blood`, `cli/main.blood` and the version `collector.ts` expects. Bump the plugin whenever the CLI it embeds changes. Push to `main`.
2. Gitea CI (`.gitea/workflows/ci.yml`) builds macOS on the `mac-vm` runner, then builds and tests Linux, cross-builds Windows and assembles the packages on the Linux runner. If npm lacks a version, it pushes the tag `v<plugin>+cli.<cli>` and attaches the packages to a Gitea release.
3. The mirror carries the tag to GitHub, where `.github/workflows/publish.yml` downloads those packages and stages them on npm through trusted publishing. GitHub builds nothing.
4. Approve the staged package on npmjs.com with 2FA.

If staging fails, fix the cause and rerun the GitHub run, or run **Publish** by hand with the tag. If the tag itself is wrong, delete it and its release on Gitea and push again.

## Builders

- **macOS:** a Gitea runner (label `macos-arm64`) in `~/gitea-runner` on the `mac-vm` virtual machine, started by the LaunchAgent `codes.jb.gitea-runner`. It is registered to this repository only and runs jobs directly on the VM, so pull requests skip it. The VM must be running; a push to `main` waits for it. Reverting the VM to an older snapshot removes the runner.
- **Windows:** `cli/cross-windows.mjs` links on Linux against Microsoft's libraries fetched by [xwin](https://github.com/Jake-Shadle/xwin), which accepts Microsoft's license. CI cannot run the result. Before approving a release, run the Windows binary once on Windows: Defender's heuristics have quarantined one build of it.

## One-time npm setup

For each package this repository publishes, its trusted publisher on npmjs.com is: GitHub Actions, user `codecorsair`, repository `pi-roam-usage-metrics`, workflow `publish.yml`, no environment, **stage only**. npm expects a first publish within two days of setting it up.
