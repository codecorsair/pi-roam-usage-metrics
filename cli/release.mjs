import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pkg from './package.json' with { type: 'json' };

const root = fileURLToPath(new URL('.', import.meta.url));
const blood = process.env.BLOOD || 'blood';
const platform = `${process.platform}-${process.arch}`;
if (platform !== 'linux-x64' || !process.report.getReport().header.glibcVersionRuntime) throw new Error('Release target: Linux x64 glibc');
const version = pkg.version;
const stamp = `roam-usage ${version}`;
if (!/^\d+\.\d+\.\d+$/.test(version) || !readFileSync(join(root, 'package.blood'), 'utf8').includes(`version: "${version}"`)) throw new Error('Check package.blood and package.json versions');
const out = join(root, 'dist');
const label = `roam-usage-v${version}-${platform}`;
const run = (command, args, cwd = root) => execFileSync(command, args, {cwd, stdio:'inherit'});
const capture = (command, args, cwd = root) => execFileSync(command, args, {cwd, encoding:'utf8'}).trim();
mkdirSync(out, { recursive:true });
const work = mkdtempSync(join(out, '.build-'));
const dir = join(work, label), npm = join(work, 'npm');
const cli = join(dir, 'roam-usage');
const entry = join(npm, pkg.bin['roam-usage']);
const copy = (from, to) => cpSync(from, to, {recursive:true});
try {
  mkdirSync(dir);
  mkdirSync(join(npm, 'bin'), {recursive:true});
  for (const phase of ['test','check','lint']) run(blood,[phase]);
  run(blood, ['build', '-o', cli+'-core']);
  if (capture(cli+'-core',['--version']) !== stamp) throw new Error('Update the Blood version string');
  run('bun', ['build', '--compile', '--no-compile-autoload-dotenv', '--no-compile-autoload-bunfig', 'cli.ts', '--outfile', cli]);
  run('bun', ['build', '--target=node', '--format=esm', 'cli.ts', '--outfile', entry]);
  chmodSync(entry, 0o755);
  // Include the application bundle so a standalone user can rebuild with their own Bun runtime.
  copy(entry, join(dir, 'roam-usage.mjs'));
  copy(cli+'-core', join(npm, 'bin/roam-usage-core'));
  // Only the staged manifest can be published. The source tree stays private.
  const {private: _private, ...manifest} = pkg;
  writeFileSync(join(npm, 'package.json'), JSON.stringify(manifest, null, 2)+'\n');
  const readme = readFileSync(join(root, 'README.md'), 'utf8').replaceAll(/roam-usage-v\d+\.\d+\.\d+-linux-x64/g, label);
  for (const stage of [dir, npm]) {
    copy(join(root,'../../LICENSE'),join(stage,'LICENSE'));
    copy(join(root,'notices'),join(stage,'notices'));
    copy(join(root,'media'),join(stage,'media'));
    const prefix = `https://cdn.jsdelivr.net/npm/${pkg.name}@${version}/media/`;
    writeFileSync(join(stage,'README.md'), stage === npm ? readme.replaceAll('](media/', `](${prefix}`) : readme);
  }
  for (const exe of [cli, entry]) if (capture(exe, ['--version']) !== stamp) throw new Error('Wrong version');
  const tar = `${label}.tar.gz`;
  run('tar',['-C', work,'-czf',join(work,tar),label]);
  const [packed] = JSON.parse(capture('npm',['pack','--ignore-scripts','--json','--pack-destination',work],npm));
  if (packed.name !== pkg.name || packed.version !== version || basename(packed.filename) !== packed.filename) throw new Error('Unexpected npm tarball');
  run(process.execPath,['smoke.mjs', join(work,tar), join(work,packed.filename)]);
  for (const file of [tar, packed.filename]) {
    const sha = createHash('sha256').update(readFileSync(join(work,file))).digest('hex');
    copy(join(work,file),join(out,file));
    writeFileSync(join(out,file+'.sha256'),`${sha}  ${file}\n`);
    console.log(`${sha}  ${file}`);
  }
  copy(dir, join(out,label));
} finally { rmSync(work, {recursive:true,force:true}); }
