// Test the actual release artifacts without source dependencies, network access or real logins.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import pkg from './package.json' with {type:'json'};

const [tar, tgz] = process.argv.slice(2).map(p => resolve(p));
const cwd = mkdtempSync(join(tmpdir(), 'roam-release-'));
try {
  const fake = join(cwd, 'tools');
  mkdirSync(fake);
  const script = (name, body) => writeFileSync(join(fake, name), '#!/bin/sh\n' + body + '\n', {mode:0o755});
  const sentinel = 'PRIVATE_ACCOUNT_SENTINEL';
  script('claude', `[ "$*" = 'auth status --json' ] || exit 2\necho '{"loggedIn":true,"authMethod":"claude.ai","email":"${sentinel}"}'`);
  script('codex', `echo '${sentinel}' >&2\necho 'Not logged in' >&2\nexit 1`);
  const env = { HOME: cwd, PATH: `${fake}:${process.env.PATH}`, OPENROUTER_API_KEY:sentinel };
  const run = (cmd, args) => execFileSync(cmd, args, {cwd, env, encoding:'utf8'});
  run('tar', ['-xzf', tar]);
  run('npm', ['install','--prefix',cwd,'--offline','--ignore-scripts','--no-audit','--no-fund',tgz]);
  const history = join(cwd,'.pi/agent/sessions');
  mkdirSync(history,{recursive:true});
  writeFileSync(join(history,'fixture.jsonl'), JSON.stringify({type:'message',timestamp:1700000000000,message:{role:'assistant',content:sentinel,usage:{input:10,output:2}}})+'\n');
  const standalone = join(cwd, `roam-usage-v${pkg.version}-linux-x64`, 'roam-usage');
  const npm = join(cwd, 'node_modules/.bin/roam-usage');
  for (const exe of [npm, standalone]) {
    function invoke(args, code = 0, input = '') {
      const proc = spawnSync(exe,args,{env,cwd,input,timeout:15000,encoding:'utf8'});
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
    assert.equal(result.collector,'installed'); assert.equal(result.claude,'signed in'); assert.equal(result.codex,'sign in with ChatGPT');
    assert.match(invoke(['doctor']),/codex login/);
    const reading = invoke(['claude-statusline'],0,JSON.stringify({rate_limits:{seven_day:{used_percentage:13,resets_at:Math.floor(Date.now()/1000)+3600}}}));
    assert.equal(JSON.parse(reading).percent,13);
    const file = join(cwd,exe===npm?'npm.gz':'native.gz');
    assert.equal(invoke(['export','--all','-o',file]),'');
    assert.ok(!gunzipSync(readFileSync(file)).toString().includes(sentinel));
    assert.equal(JSON.parse(invoke(['inspect',file])).tokens,12);
    assert.equal(JSON.parse(run(exe===npm?standalone:npm,['validate',file])).records,1);
    invoke(['validate','not-a-file'],1);
    const core = exe === npm ? join(cwd,'node_modules',pkg.name,'bin','roam-usage-core') : standalone+'-core';
    renameSync(core,core+'.off');
    assert.equal(JSON.parse(invoke(['doctor','--json'],1)).collector,'unavailable');
    renameSync(core+'.off',core);
  }
  console.log('Passed: isolated npm and standalone installs, help, redaction, doctor, quota and cross-format history');
} finally { rmSync(cwd,{recursive:true,force:true}); }
