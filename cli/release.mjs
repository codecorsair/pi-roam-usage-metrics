import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import pkg from './package.json' with { type: 'json' };
import { packPlugin } from '../../roam-plugins/usage-metrics/bundle-probe.mjs';
import { checkHost, checkVersion, digest, host, pack, readCore, suffix, targets, writeCore } from './release-lib.mjs';

const root = import.meta.dirname;
const [mode, ...args] = process.argv.slice(2);
const universal = mode === '--universal';
const assemble = universal || mode === '--linux';
if (mode && !((mode === '--native' && args.length === 1) || (assemble && args.length === 2 && host === 'linux-x64'))) {
  throw new Error('Usage: node release.mjs [--native <out> | --linux|--universal <nativeRoot> <out> (Linux x64)]');
}
checkHost();
const version = pkg.version;
if (!/^\d+\.\d+\.\d+$/.test(version) || !readFileSync(join(root, 'package.blood'), 'utf8').includes(`version: "${version}"`)) throw new Error('Check package.blood and package.json versions');
const out = mode ? resolve(args.at(-1)) : join(root, 'dist');
const label = `roam-usage-v${version}-${host}`;
const run = (command, args, cwd = root) => execFileSync(command, args, {cwd, stdio:'inherit'});
const core = (dir, target) => join(dir, target, 'roam-usage-core' + suffix(target));
const copy = (from, to) => cpSync(from, to, {recursive:true});
const readme = readFileSync(join(root, 'README.md'), 'utf8');
function docs(stage, npm) {
  copy(join(root,'../../LICENSE'),join(stage,'LICENSE'));
  for (const name of ['notices','media']) copy(join(root,name),join(stage,name));
  const prefix = `https://cdn.jsdelivr.net/npm/${pkg.name}@${version}/media/`;
  writeFileSync(join(stage,'README.md'), npm ? readme.replaceAll('](media/', `](${prefix}`) : readme);
}
function bundle(entry) {
  run('bun', ['build', '--target=node', '--format=esm', 'cli.ts', '--outfile', entry]);
  chmodSync(entry, 0o755);
}
function emit(path) {
  const sha = digest(readFileSync(path));
  const file = basename(path);
  copy(path,join(out,file));
  writeFileSync(join(out,file+'.sha256'),`${sha}  ${file}\n`);
  console.log(`${sha}  ${file}`);
}

mkdirSync(out, {recursive:true});
const work = mkdtempSync(join(out, '.build-'));
const dir = join(work, label), npm = join(work, 'npm');
const cores = new Map();
const artifacts = [];
try {
  if (assemble) {
    for (const target of universal ? targets : [host]) cores.set(target, readCore(core(resolve(args[0]), target), target));
  } else {
    mkdirSync(dir);
    const blood = process.env.BLOOD || 'blood';
    const cli = join(dir, 'roam-usage'+suffix(host));
    const binary = join(dir, 'roam-usage-core'+suffix(host));
    for (const phase of ['test','check','lint']) run(blood,[phase]);
    run(blood, ['build', '-o', binary]);
    checkVersion(binary);
    cores.set(host, readFileSync(binary));
    run('bun', ['build', '--compile', '--no-compile-autoload-dotenv', '--no-compile-autoload-bunfig', 'cli.ts', '--outfile', cli]);
    checkVersion(cli);
    bundle(join(dir, 'roam-usage.mjs'));
    docs(dir, false);
    const tar = join(work, `${label}.tar.gz`);
    run('tar',['-czf',basename(tar),label],work);
    artifacts.push(tar);
  }
  if (mode !== '--native') {
    const bin = join(npm, 'bin');
    mkdirSync(bin, {recursive:true});
    bundle(join(npm, pkg.bin['roam-usage']));
    for (const [target, data] of cores) writeCore(core(bin, target), data, false);
    docs(npm, true);
    const manifest = universal ? pkg : {...pkg, os:[process.platform], cpu:[process.arch], ...(host === 'linux-x64' && {libc:['glibc']})};
    artifacts.push(pack(npm, work, manifest));
    if (assemble) artifacts.push(packPlugin(cores, work, !universal));
  }
  run(process.execPath,['smoke.mjs', ...(mode === '--linux' ? ['--linux'] : []), ...artifacts]);
  for (const file of artifacts) emit(file);
  if (!mode) copy(dir, join(out,label));
  if (mode === '--native') writeCore(core(out, host), cores.get(host));
} finally { rmSync(work, {recursive:true,force:true}); }
