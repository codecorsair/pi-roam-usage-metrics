import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import pkg from './package.json' with {type:'json'};

export const host = `${process.platform}-${process.arch}`;
export const targets = ['linux-x64', 'darwin-arm64', 'win32-x64'];
export const suffix = target => target.startsWith('win32-') ? '.exe' : '';
export const stamp = `roam-usage ${pkg.version}`;
export const digest = data => createHash('sha256').update(data).digest('hex');

export function checkHost() {
  if (!targets.includes(host) || (host === 'linux-x64' && !process.report.getReport().header.glibcVersionRuntime)) {
    throw new Error('Expected Linux x64 glibc, macOS arm64 or Windows x64');
  }
}

export function checkVersion(file) {
  if (execFileSync(file, ['--version'], {encoding:'utf8'}).trim() !== stamp) throw new Error(`Unexpected version: ${file}`);
}

// Artifact transport may strip executable modes. Validate the actual bytes before staging.
export function readCore(path, target) {
  const data = readFileSync(path);
  if (readFileSync(path + '.sha256', 'utf8').trim() !== digest(data)) throw new Error(`Checksum mismatch: ${path}`);
  const pe = target === 'win32-x64' ? data.readUInt32LE(60) : 0;
  const matches = {
    'linux-x64': () => data.subarray(0,6).toString('hex') === '7f454c460201' && data.readUInt16LE(18) === 62,
    'darwin-arm64': () => data.readUInt32LE(0) === 0xfeedfacf && data.readUInt32LE(4) === 0x0100000c,
    'win32-x64': () => data.readUInt16LE(0) === 0x5a4d && data.readUInt32LE(pe) === 0x4550 && data.readUInt16LE(pe + 4) === 0x8664,
  };
  if (!matches[target]()) throw new Error(`Expected ${target} executable: ${path}`);
  return data;
}

export function writeCore(path, data, checksum = true) {
  mkdirSync(dirname(path), {recursive:true});
  writeFileSync(path, data);
  chmodSync(path, 0o755);
  if (checksum) writeFileSync(path + '.sha256', digest(data) + '\n');
}

export function pack(stage, out, {private: _private, ...manifest}) {
  writeFileSync(join(stage,'package.json'), JSON.stringify(manifest, null, 2)+'\n');
  const args = ['pack','--ignore-scripts','--json','--pack-destination',out];
  const [packed] = JSON.parse(runNpm(args, {cwd:stage}));
  if (packed.name !== manifest.name || packed.version !== manifest.version || basename(packed.filename) !== packed.filename) throw new Error('Unexpected npm tarball');
  return join(out, packed.filename);
}

// npm.cmd cannot be spawned directly without a shell. Use Node's bundled npm on Windows.
export function runNpm(args, options) {
  const opts = {...options, encoding:'utf8'};
  if (process.platform !== 'win32') return execFileSync('npm', args, opts);
  const cli = join(dirname(process.execPath),'node_modules/npm/bin/npm-cli.js');
  return execFileSync(process.execPath, [cli,...args], opts);
}
