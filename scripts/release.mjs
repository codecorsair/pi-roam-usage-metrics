// Gitea CI, on main: if npm lacks a version, tag it and attach the built packages to a release.
// The tag reaches GitHub through the push mirror, where publish.yml stages those packages on npm.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const packed = resolve(process.argv[2] ?? '');
const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repository, GITEA_TOKEN: token } = process.env;
if (!server || !repository || !token) throw new Error('Run from Gitea Actions with GITEA_TOKEN');
const manifests = ['package.json', 'cli/package.json'].map((file) => JSON.parse(readFileSync(join(root, file), 'utf8')));
const tag = `v${manifests[0].version}+cli.${manifests[1].version}`;
const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();

let unreleased = false;
for (const { name, version } of manifests) {
  const { status } = await fetch(`https://registry.npmjs.org/${name}/${version}`);
  if (status === 404) unreleased = true;
  else if (status === 200) console.log(`${name}@${version} is already on npm`);
  else throw new Error(`npm registry answered ${status} for ${name}@${version}`);
}
if (!unreleased) process.exit(0);

const head = git('rev-parse', 'HEAD');
const existing = git('ls-remote', '--tags', 'origin', `refs/tags/${tag}`).split(/\s/)[0];
if (existing && existing !== head) {
  console.log(`${tag} already names another commit; delete it to release this one`);
  process.exit(0);
}
if (!existing) {
  git('tag', tag);
  git('push', 'origin', `refs/tags/${tag}`);
}

const api = `${server}/api/v1/repos/${repository}/releases`;
const headers = { Authorization: `token ${token}` };
async function call(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { ...headers, ...options.headers } });
  if (!response.ok) throw new Error(`${options.method ?? 'GET'} ${url}: ${response.status} ${await response.text()}`);
  return response.json();
}
const found = await fetch(`${api}/tags/${encodeURIComponent(tag)}`, { headers });
if (!found.ok && found.status !== 404) throw new Error(`Release lookup: ${found.status}`);
const release = found.ok ? await found.json() : await call(api, { method: 'POST',
  headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tag_name: tag, name: tag }) });
for (const file of readdirSync(packed).filter((file) => file.endsWith('.tgz'))) {
  if (release.assets?.some((asset) => asset.name === file)) continue;
  const body = new FormData();
  body.set('attachment', new Blob([readFileSync(join(packed, file))]), file);
  await call(`${api}/${release.id}/assets?name=${encodeURIComponent(file)}`, { method: 'POST', body });
  console.log(`Attached ${file} to ${tag}`);
}
