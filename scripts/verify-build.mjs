#!/usr/bin/env node
// Compare two independent builds of the same candidate.
// usage: node scripts/verify-build.mjs <buildDirA> <buildDirB>
// Exits 0 when tarball SHA-256 and every per-file fingerprint match.
import fs from 'node:fs';
import path from 'node:path';

const [a, b] = process.argv.slice(2);
if (!a || !b) {
  console.error('usage: node scripts/verify-build.mjs <buildDirA> <buildDirB>');
  process.exit(2);
}

const load = (dir) => {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const tgz = fs.readdirSync(dir).find((f) => f.endsWith('.tgz'));
  return { dir, manifest, tgz, tgzPath: path.join(dir, tgz) };
};

const A = load(a);
const B = load(b);
const problems = [];

if (A.manifest.package.name !== B.manifest.package.name || A.manifest.package.version !== B.manifest.package.version) {
  problems.push(`package identity differs: ${A.manifest.package.name}@${A.manifest.package.version} vs ${B.manifest.package.name}@${B.manifest.package.version}`);
}
if (A.tgz !== B.tgz) problems.push(`tarball name differs: ${A.tgz} vs ${B.tgz}`);
if (A.manifest.tarball.sha256 !== B.manifest.tarball.sha256) {
  problems.push(`tarball SHA-256 differs: ${A.manifest.tarball.sha256} vs ${B.manifest.tarball.sha256}`);
}
if (A.manifest.tarball.size !== B.manifest.tarball.size) {
  problems.push(`tarball size differs: ${A.manifest.tarball.size} vs ${B.manifest.tarball.size}`);
}

const mapA = new Map(A.manifest.files.map((f) => [f.path, f]));
const mapB = new Map(B.manifest.files.map((f) => [f.path, f]));
if (mapA.size !== mapB.size) problems.push(`file count differs: ${mapA.size} vs ${mapB.size}`);
for (const [p, fa] of mapA) {
  const fb = mapB.get(p);
  if (!fb) { problems.push(`file only in A: ${p}`); continue; }
  if (fa.sha256 !== fb.sha256) problems.push(`file sha256 differs: ${p}`);
  if (fa.size !== fb.size) problems.push(`file size differs: ${p}`);
}
for (const p of mapB.keys()) if (!mapA.has(p)) problems.push(`file only in B: ${p}`);

const result = {
  a: { dir: A.dir, tgz: A.tgz, sha256: A.manifest.tarball.sha256, files: A.manifest.files.length },
  b: { dir: B.dir, tgz: B.tgz, sha256: B.manifest.tarball.sha256, files: B.manifest.files.length },
  problems,
  verdict: problems.length === 0 ? 'PASS' : 'FAIL',
};
console.log(JSON.stringify(result, null, 2));
process.exit(problems.length === 0 ? 0 : 1);
