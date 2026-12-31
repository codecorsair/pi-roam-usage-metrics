#!/usr/bin/env bash
# Run on Linux x64: builds, tests and packs. Needs Blood (BLOOD) and Bun.
# With the macOS core (from `node cli/release.mjs --native` on a Mac) it cross-builds Windows and
# assembles the released packages; without it, Linux-only packages.
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
out=${1:?usage: check.sh OUTPUT_DIRECTORY [MACOS_CORE_DIRECTORY]}
mkdir -p -- "$out"
out=$(cd -- "$out" && pwd)
mac=${2:+$(cd -- "$2" && pwd)}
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
if [[ $mac ]]; then
  node cli/cross-windows.mjs "$work/native"
  cp -r -- "$mac" "$work/native/darwin-arm64"
  node cli/release.mjs --universal "$work/native" "$work/packed"
else
  node cli/release.mjs --linux "$work/native" "$work/packed"
fi
cp "$work"/packed/*.tgz "$out"/
