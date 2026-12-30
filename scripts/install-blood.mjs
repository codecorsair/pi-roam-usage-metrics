// Install the verified native compiler and matching standard library in runner temp.
import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const releases = {
  'linux-x64': ['linux-x86_64.tar.gz', '48d8559540831112ae35d5699db990eec5176566eee8e3ac29505fd34e62c1e6'],
  'darwin-arm64': ['macos-arm64.tar.gz', 'd057a989731a975d68da322a5cee546b72dff5a0553ae9a7df0bf3cdbe2bf028'],
  'win32-x64': ['windows-x86_64.zip', '99ce754484151e748bb0a02d67c5e2889c25ba56f1b1a805a28bc4d96d3f3cbb'],
};
const target = `${process.platform}-${process.arch}`;
if (target !== process.argv[2] || !Object.hasOwn(releases, target)) throw new Error(`Unexpected runner: ${target}`);
const [file, hash] = releases[target];
const version = '0.0.26';
const windows = process.platform === 'win32';
const dir = mkdtempSync(join(process.env.RUNNER_TEMP, 'blood-'));
const archive = join(dir, file);
const url = `https://github.com/anomalyco/blood/releases/download/v${version}/blood-${version}-${file}`;
execFileSync(windows ? 'curl.exe' : 'curl', ['-fsSL', '--retry', '3', '--max-time', '120', url, '-o', archive]);
if (createHash('sha256').update(readFileSync(archive)).digest('hex') !== hash) throw new Error('Blood download checksum mismatch');
execFileSync(windows ? 'tar.exe' : 'tar', ['-xf', file], {cwd: dir});
const bin = join(dir, windows ? 'bin/blood.exe' : 'blood');
execFileSync(bin, ['--version'], {stdio:'inherit'});
appendFileSync(process.env.GITHUB_ENV, `BLOOD=${bin}\n`);
