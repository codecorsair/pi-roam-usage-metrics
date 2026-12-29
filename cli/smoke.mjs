// Test the actual release artifacts without source dependencies, network access or real logins.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import pkg from './package.json' with {type:'json'};
import plugin from '../../roam-plugins/usage-metrics/package.json' with {type:'json'};
import { host, readCore, runNpm, stamp, suffix, targets } from './release-lib.mjs';

const linux = process.argv[2] === '--linux';
const paths = process.argv.slice(linux ? 3 : 2).map(p => resolve(p));
const tar = paths.find(p => p.endsWith('.tar.gz'));
const [tgz, pluginTgz] = paths.filter(p => p.endsWith('.tgz'));
assert.ok(tar || tgz);
const windows = process.platform === 'win32';
const cwd = mkdtempSync(join(tmpdir(), 'roam-release-'));
try {
  const fake = join(cwd, 'tools');
  mkdirSync(fake);
  const script = (name, body) => writeFileSync(join(fake, name), '#!/bin/sh\n' + body + '\n', {mode:0o755});
  const sentinel = 'PRIVATE_ACCOUNT_SENTINEL';
  script('claude', `[ "$*" = 'auth status --json' ] || exit 2\necho '{"loggedIn":true,"authMethod":"claude.ai","email":"${sentinel}"}'`);
  script('codex', `echo '${sentinel}' >&2\necho 'Not logged in' >&2\nexit 1`);
  const env = { HOME: cwd, PATH: `${fake}${delimiter}${process.env.PATH}`, OPENROUTER_API_KEY:sentinel };
  if (windows) Object.assign(env, {
    SystemRoot: process.env.SystemRoot, USERPROFILE: cwd, APPDATA: cwd, LOCALAPPDATA: cwd, TEMP: cwd, TMP: cwd,
    ROAM_USAGE_CLAUDE_CLI: join(fake,'claude.exe'), ROAM_USAGE_CODEX_CLI: join(fake,'codex.exe'),
  });
  const run = (cmd, args) => execFileSync(cmd, args, {cwd, env, encoding:'utf8'});
  if (tar) run('tar', ['-xzf', tar]);
  const modules = join(cwd,'node_modules');
  const npmBin = join(modules,pkg.name,'bin');
  if (tgz) {
    const args = ['install','--prefix',cwd,'--offline','--ignore-scripts','--legacy-peer-deps','--no-audit','--no-fund',tgz];
    if (pluginTgz) args.push(pluginTgz);
    runNpm(args, {cwd, env});
    for (const manifest of pluginTgz ? [pkg, plugin] : [pkg]) {
      const installed = JSON.parse(readFileSync(join(modules,manifest.name,'package.json'),'utf8'));
      assert.equal(installed.version,manifest.version);
      assert.ok(!installed.private);
      if (linux) {
        assert.deepEqual(installed.os, ['linux']);
        assert.deepEqual(installed.cpu, ['x64']);
        assert.deepEqual(installed.libc, ['glibc']);
      }
    }
  }
  if (pluginTgz) {
    const root = join(modules,plugin.name);
    assert.equal(JSON.parse(readFileSync(join(root,'plugin.json'),'utf8')).version,plugin.version);
    for (const target of linux ? ['linux-x64'] : targets) {
      const probe = join(root,'bin',target,'roam-usage'+suffix(target));
      const data = readCore(probe,target);
      assert.ok(data.equals(readFileSync(join(npmBin,target,'roam-usage-core'+suffix(target)))));
      if (target === host) assert.equal(run(probe,['--version']).trim(), stamp);
    }
  }
  const history = join(cwd,'.pi/agent/sessions');
  mkdirSync(history,{recursive:true});
  writeFileSync(join(history,'fixture.jsonl'), JSON.stringify({type:'message',timestamp:1700000000000,message:{role:'assistant',content:sentinel,usage:{input:10,output:2}}})+'\n');
  const standalone = join(cwd, `roam-usage-v${pkg.version}-${host}`, 'roam-usage'+suffix(host));
  const npm = windows ? join(npmBin,'roam-usage.mjs') : join(modules,'.bin/roam-usage');
  for (const exe of [tgz && npm, tar && standalone].filter(Boolean)) {
    function invoke(args, code = 0, input = '') {
      const node = windows && exe === npm;
      const proc = spawnSync(node ? process.execPath : exe,node ? [exe,...args] : args,{env,cwd,input,timeout:15000,encoding:'utf8'});
      assert.equal(proc.error, undefined);
      assert.equal(proc.status, code, `${args}: ${proc.stderr}`);
      assert.ok(!(proc.stdout + proc.stderr).includes(sentinel));
      if (code === 2) assert.equal(proc.stdout, '');
      return proc.stdout;
    }
    assert.equal(invoke(['--version']).trim(),`roam-usage ${pkg.version}`);
    assert.match(invoke(['-h']), /History/);
    for (const topic of ['export','inspect','validate','claude-cli','codex-cli','openrouter','claude-statusline','claude','codex','doctor']) {
      assert.match(invoke([topic,'--help']), new RegExp(`Usage: roam-usage ${topic}`));
      assert.equal(invoke(['help',topic]), invoke([topic,'-h']));
    }
    invoke(['bad-command'],2); invoke(['export','--bogus'],2); invoke(['doctor','--bad'],2);
    const result = JSON.parse(invoke(['doctor','--json']));
    assert.equal(result.collector,'installed');
    assert.equal(result.claude,windows ? 'not installed' : 'signed in');
    assert.equal(result.codex,windows ? 'not installed' : 'sign in with ChatGPT');
    assert.match(invoke(['doctor']),windows ? /not installed/ : /codex login/);
    const reading = invoke(['claude-statusline'],0,JSON.stringify({rate_limits:{seven_day:{used_percentage:13,resets_at:Math.floor(Date.now()/1000)+3600}}}));
    assert.equal(JSON.parse(reading).percent,13);
    const file = join(cwd,exe===npm?'npm.gz':'native.gz');
    assert.equal(invoke(['export','--all','-o',file]),'');
    assert.ok(!gunzipSync(readFileSync(file)).toString().includes(sentinel));
    assert.equal(JSON.parse(invoke(['inspect',file])).tokens,12);
    assert.equal(JSON.parse(tar && tgz && !windows ? run(exe===npm?standalone:npm,['validate',file]) : invoke(['validate',file])).records,1);
    invoke(['validate','not-a-file'],1);
    const core = exe === npm ? join(npmBin,host,'roam-usage-core'+suffix(host)) : join(dirname(standalone),'roam-usage-core'+suffix(host));
    renameSync(core,core+'.off');
    assert.equal(JSON.parse(invoke(['doctor','--json'],1)).collector,'unavailable');
    renameSync(core+'.off',core);
  }
  console.log('Passed isolated smoke:', paths.join(', '));
} finally { rmSync(cwd,{recursive:true,force:true}); }
