// Release-time only. Roam installs npm packages with lifecycle scripts disabled.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const service = fileURLToPath(new URL('../../services/roam-usage/', import.meta.url));
const dir = fileURLToPath(new URL(`bin/${process.platform}-${process.arch}/`, import.meta.url));
mkdirSync(dir, {recursive:true});
const bin = dir + 'roam-usage';
execFileSync(process.env.BLOOD || 'blood', ['build', '-o', bin], {cwd:service, stdio:'inherit'});
if (execFileSync(bin,['--version'], {encoding:'utf8'}).trim() !== 'roam-usage 0.1.0') throw new Error('Unexpected probe version');
writeFileSync(bin + '.sha256', createHash('sha256').update(readFileSync(bin)).digest('hex') + '\n');

// Pack only the runtime sources and built assets; never need a compiler on the user's Pi.
if (process.argv.includes('--pack')) {
  const { cpSync, mkdtempSync, readdirSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = fileURLToPath(new URL('.', import.meta.url));
  const stage = mkdtempSync(join(tmpdir(), 'usage-package-'));
  try {
    for (const file of readdirSync(root)) {
      if (!/\.(tsx?|css)$/.test(file) && !['README.md','sync-logs.sh','plugin.json','package.json'].includes(file)) continue;
      cpSync(join(root, file), join(stage, file), { recursive: true });
    }
    for (const suffix of ['', '.sha256']) cpSync(bin + suffix, join(stage, 'bin', `${process.platform}-${process.arch}`, 'roam-usage' + suffix));
    cpSync(join(root, '../../LICENSE'), join(stage, 'LICENSE'));
    execFileSync('npm', ['pack', '--ignore-scripts', '--pack-destination', process.cwd()], {cwd:stage, stdio:'inherit'});
  } finally { rmSync(stage, {recursive:true,force:true}); }
}
