// Release-time only. Roam installs npm packages with lifecycle scripts disabled.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkHost, checkVersion, host, pack, suffix, writeCore } from '../../services/roam-usage/release-lib.mjs';
import pkg from './package.json' with {type:'json'};

const root = import.meta.dirname;
const service = join(root, '../../services/roam-usage');
const probe = (base, target) => join(base, 'bin', target, 'roam-usage' + suffix(target));

export function packPlugin(cores, out, linux = false) {
  const stage = mkdtempSync(join(tmpdir(), 'usage-package-'));
  try {
    for (const file of readdirSync(root)) {
      if (!/\.(tsx?|css)$/.test(file) && !['README.md','sync-logs.sh','plugin.json','tsconfig.json'].includes(file)) continue;
      cpSync(join(root, file), join(stage, file));
    }
    for (const [target, data] of cores) writeCore(probe(stage, target), data);
    cpSync(join(root, '../../LICENSE'), join(stage, 'LICENSE'));
    for (const notice of ['Blood-LICENSE','Blood-NOTICES.md','UNICODE-LICENSE.txt']) {
      cpSync(join(service,'notices',notice), join(stage,'notices',notice));
    }
    const {scripts, devDependencies, ...runtime} = pkg;
    return pack(stage, out, linux ? {...runtime, os:['linux'], cpu:['x64'], libc:['glibc']} : runtime);
  } finally { rmSync(stage, {recursive:true,force:true}); }
}

if (import.meta.main) {
  checkHost();
  const dir = mkdtempSync(join(tmpdir(), 'usage-build-'));
  try {
    const bin = join(dir, 'roam-usage' + suffix(host));
    execFileSync(process.env.BLOOD || 'blood', ['build', '-o', bin], {cwd:service, stdio:'inherit'});
    checkVersion(bin);
    const data = readFileSync(bin);
    writeCore(probe(root, host), data);
    if (process.argv.includes('--pack')) console.log(packPlugin(new Map([[host, data]]), process.cwd()));
  } finally { rmSync(dir, {recursive:true,force:true}); }
}
