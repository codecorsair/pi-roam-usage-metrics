// Build the Windows x64 collector on Linux. Needs Blood, lld-link and Microsoft's C runtime and
// Windows SDK libraries, which xwin fetches from Microsoft. Running this accepts Microsoft's license:
// https://go.microsoft.com/fwlink/?LinkId=2086102
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { writeCore } from './release-lib.mjs';

const version = '0.10.0';
const sha256 = 'd870eb4b2f390878af6da1ccd3cf321d22fcb72720984853b4be732ae597fc88';
const name = `xwin-${version}-x86_64-unknown-linux-musl`;
if (process.argv.length !== 3) throw new Error('Usage: node cross-windows.mjs <nativeRoot>');
const out = resolve(process.argv[2]);
const work = mkdtempSync(join(tmpdir(), 'xwin-'));
const run = (command, args, options) => execFileSync(command, args, { stdio: 'inherit', ...options });
try {
  const archive = join(work, `${name}.tar.gz`);
  run('curl', ['-fsSL', '--retry', '3', `https://github.com/Jake-Shadle/xwin/releases/download/${version}/${name}.tar.gz`, '-o', archive]);
  if (createHash('sha256').update(readFileSync(archive)).digest('hex') !== sha256) throw new Error('xwin checksum mismatch');
  run('tar', ['-xzf', archive, '-C', work]);
  const sdk = join(work, 'sdk');
  run(join(work, name, 'xwin'), ['--accept-license', '--cache-dir', join(work, 'cache'), 'splat', '--output', sdk], { stdio: ['ignore', 'ignore', 'inherit'] });

  // Blood links with lld-link; distribution packages keep the unsuffixed name beside the matching clang.
  const clang = execFileSync('sh', ['-c', 'readlink -f "$(command -v "${BLOOD_CC:-clang}")"'], { encoding: 'utf8' }).trim();
  const llvm = dirname(clang);
  const env = { ...process.env, PATH: existsSync(join(llvm, 'lld-link')) ? `${llvm}:${process.env.PATH}` : process.env.PATH,
    LIB: ['crt/lib/x86_64', 'sdk/lib/um/x86_64', 'sdk/lib/ucrt/x86_64'].map((path) => join(sdk, path)).join(';') };
  const binary = join(work, 'roam-usage-core.exe');
  // At the default level Windows Defender's machine-learning heuristic quarantined the result
  // (Trojan:Win32/Bearfoos.B!ml); at level 2 it did not. Check a new release on Windows.
  run(process.env.BLOOD || 'blood', ['build', '--target', 'x86_64-pc-windows-msvc', '--opt=2', '-o', binary], { cwd: import.meta.dirname, env });
  writeCore(join(out, 'win32-x64', 'roam-usage-core.exe'), readFileSync(binary));
} finally { rmSync(work, { recursive: true, force: true }); }
