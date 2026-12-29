#!/usr/bin/env bash
# Only a trusted local operator chooses the SSH destination. The browser never makes SSH calls.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
host=${1:?Usage: sync-logs.sh SSH-alias}
[[ $host =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]*$ ]] || exit 2
root="$HOME/.cache/usage-metrics/$host"
mkdir -p "$root"
stage=$(mktemp -d "$root/.stage.XXXXXX")
trap 'rm -rf "$stage"' EXIT
bun build ./export-logs.ts --target=node --format=esm | ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" 'node --input-type=module -' > "$stage/export"
node --input-type=module - "$stage" "$root" <<'JS'
import { createReadStream, appendFileSync, mkdirSync, renameSync } from 'node:fs';
import { createInterface } from 'node:readline';
const stage = process.argv[2];
import { EXPORT_DIR } from './sources.ts';
const dirs = new Map(Object.entries(EXPORT_DIR));
const counts = new Map();
for await (const line of createInterface({input:createReadStream(`${stage}/export`)})) {
  const row = JSON.parse(line);
  const dir = dirs.get(row.harness);
  if (!dir || !['usage-export-v1', 'quota-export-v1'].includes(row.type)) throw new Error('Invalid usage export');
  appendFileSync(`${stage}/${dir}`, line+'\n');
  counts.set(dir,(counts.get(dir) || 0)+1);
}
if (!counts.size) throw new Error('No usage records found');
for (const [dir,n] of counts) {
  mkdirSync(`${stage}/../${dir}`,{recursive:true});
  renameSync(`${stage}/${dir}`,`${stage}/../${dir}/usage.jsonl`);
  console.log(`${dir}: ${n} usage records in ${process.argv[3]}/${dir}`);
}
JS
