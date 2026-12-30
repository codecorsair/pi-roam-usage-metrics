#!/usr/bin/env bash
set -euo pipefail
# Blood needs Clang 16+ and LLD. Prefer the runner's existing toolchain.
for version in 22 21 20 19 18 17 16; do
  if command -v "clang-$version" >/dev/null && command -v "ld.lld-$version" >/dev/null; then
    echo "BLOOD_CC=$(command -v "clang-$version")" >> "${GITHUB_ENV:?}"
    exit 0
  fi
done
apt=(apt-get)
if [[ $(id -u) != 0 ]]; then apt=(sudo apt-get); fi
"${apt[@]}" update
for version in 21 20 19 18 17 16; do
  if apt-cache show "clang-$version" >/dev/null 2>&1; then
    "${apt[@]}" install --yes --no-install-recommends "clang-$version" "lld-$version" libc6-dev
    echo "BLOOD_CC=$(command -v "clang-$version")" >> "${GITHUB_ENV:?}"
    exit 0
  fi
done
echo 'Install Clang and LLD 16+ on the Linux runner.' >&2
exit 1
