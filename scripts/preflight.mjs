#!/usr/bin/env node
// Preflight gate for isolated host experiments.
//
// usage: node scripts/preflight.mjs --home <DSH_HOME> --profile <name>
//                                    --allow-root <dir> [--allow-root <dir> ...]
//                                    [--mock <baseURL>]
//
// Exit codes: 0 ok / 2 missing-or-unsafe isolation config / 3 non-local endpoint.
// The gate runs before any host process starts. It never starts the host itself.
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  return i === -1 ? null : argv[i + 1] ?? null;
};
const flags = (name) => argv.reduce((acc, v, i) => (v === name && argv[i + 1] ? [...acc, argv[i + 1]] : acc), []);

const home = flag('--home');
const profile = flag('--profile') ?? 'headless';
const allowRoots = flags('--allow-root');
const mock = flag('--mock');
const problems = [];

const fail = (code, reason) => {
  console.log(JSON.stringify({ ok: false, code, reason, home, profile, mock, allowRoots }, null, 2));
  process.exit(code);
};

// 1. Isolated DSH_HOME under an explicitly allowed experiment root.
if (!home) fail(2, 'missing --home');
if (!path.isAbsolute(home)) fail(2, `DSH_HOME must be absolute: ${home}`);
const resolved = path.resolve(home);
if (!fs.existsSync(resolved)) fail(2, `DSH_HOME does not exist: ${resolved}`);
if (allowRoots.length === 0) fail(2, 'missing --allow-root: refusing to run against an unlisted DSH_HOME');
const insideAllowed = allowRoots.some((root) => {
  const r = path.resolve(root);
  return resolved === r || resolved.startsWith(r + path.sep);
});
if (!insideAllowed) fail(2, `DSH_HOME is not under any allow-root: ${resolved}`);
const defaultHome = path.resolve(process.env.USERPROFILE ?? '', '.dsh');
if (resolved === defaultHome) fail(2, 'DSH_HOME points at the real user profile; refusing');

// 2. Test profile files exist.
const profileDir = path.join(resolved, 'profiles', profile);
for (const f of ['cordis.yml', 'package.json', 'cordis.patch.yml']) {
  if (!fs.existsSync(path.join(profileDir, f))) fail(2, `profile file missing: ${path.join(profileDir, f)}`);
}

// 3. Every baseURL in the profile patch must be loopback.
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const patchText = fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8');
for (const line of patchText.split(/\r?\n/)) {
  const m = line.match(/^\s*baseURL:\s*['"]?([^'"\s]+)['"]?\s*$/);
  if (!m) continue;
  let url;
  try { url = new URL(m[1]); } catch { fail(3, `unparseable baseURL: ${m[1]}`); }
  if (url.protocol !== 'http:' || !LOCAL_HOSTS.has(url.hostname)) {
    fail(3, `non-local baseURL in profile patch: ${m[1]}`);
  }
}

// 4. Optional explicit mock endpoint check.
if (mock) {
  let url;
  try { url = new URL(mock); } catch { fail(3, `unparseable --mock: ${mock}`); }
  if (url.protocol !== 'http:' || !LOCAL_HOSTS.has(url.hostname)) fail(3, `non-local mock endpoint: ${mock}`);
}

console.log(JSON.stringify({
  ok: true,
  home: resolved,
  profile,
  profileDir,
  mock: mock ?? null,
  allowRoots,
  checked: ['isolated-home', 'profile-files', 'loopback-baseURLs'],
}, null, 2));
process.exit(0);
