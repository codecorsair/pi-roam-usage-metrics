#!/usr/bin/env bash
# Linux x64. Builds, tests and packs Linux-only packages; releases are assembled from all
# three platforms' cores by .github/workflows/publish.yml. Needs Blood (BLOOD) and Bun.
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
out=${1:?usage: check.sh OUTPUT_DIRECTORY}
mkdir -p -- "$out"
out=$(cd -- "$out" && pwd)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/plugin"
git -C "$root" ls-files -z | tar -C "$root" --null -T - -cf - | tar -C "$work/plugin" -xf -
npm install --prefix "$work" --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org/ \
  @earendil-works/pi-roam@1.12.0
cd -- "$work/plugin"
node cli/release.mjs --native "$work/native"
node bundle-probe.mjs
node --test --experimental-strip-types test/*.test.ts
node cli/release.mjs --linux "$work/native" "$work/packed"
cp "$work"/packed/*.tgz "$out"/
