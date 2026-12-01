#!/usr/bin/env node
// Compare two independent builds of the same candidate and verify that each
// tarball on disk still matches its own manifest.
//
// usage: node scripts/verify-build.mjs <buildDirA> <buildDirB> [--self-test]
//
// --self-test additionally proves the check is not vacuous: it copies one
// build to a temp dir, flips one byte in the tarball while keeping the
// manifest, and asserts that verification then fails. A failed self-test is a
// verdict failure (exit 1), not a warning. The temp dir is always removed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();
const args = process.argv.slice(2);
const selfTest = args.includes('--self-test');
const [a, b] = args.filter((v) => v !== '--self-test');
if (!a || !b) {
  console.error('usage: node scripts/verify-build.mjs <buildDirA> <buildDirB> [--self-test]');
  process.exit(2);
}

function load(dir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const tgz = fs.readdirSync(dir).find((f) => f.endsWith('.tgz'));
  const tgzPath = path.join(dir, tgz);
  return { dir, manifest, tgz, tgzPath };
}

function diskProblems(side) {
  const problems = [];
  if (!side.tgz) {
    problems.push(`${side.dir}: no .tgz found`);
    return problems;
  }
  const buf = fs.readFileSync(side.tgzPath);
  const actualHash = sha256(buf);
  if (actualHash !== side.manifest.tarball?.sha256) {
    problems.push(`${side.dir}: tarball SHA-256 mismatch (disk ${actualHash}, manifest ${side.manifest.tarball?.sha256})`);
  }
  if (buf.length !== side.manifest.tarball?.size) {
    problems.push(`${side.dir}: tarball size mismatch (disk ${buf.length}, manifest ${side.manifest.tarball?.size})`);
  }
  return problems;
}

const A = load(a);
const B = load(b);
const problems = [];

// 1. Each manifest must describe the bytes actually on disk.
problems.push(...diskProblems(A), ...diskProblems(B));

// 2. The two builds must describe the same package.
if (A.manifest.package.name !== B.manifest.package.name || A.manifest.package.version !== B.manifest.package.version) {
  problems.push(`package identity differs: ${A.manifest.package.name}@${A.manifest.package.version} vs ${B.manifest.package.name}@${B.manifest.package.version}`);
}
if (A.tgz !== B.tgz) problems.push(`tarball name differs: ${A.tgz} vs ${B.tgz}`);
if (A.manifest.tarball.sha256 !== B.manifest.tarball.sha256) {
  problems.push(`manifest tarball SHA-256 differs: ${A.manifest.tarball.sha256} vs ${B.manifest.tarball.sha256}`);
}
if (A.manifest.tarball.size !== B.manifest.tarball.size) {
  problems.push(`manifest tarball size differs: ${A.manifest.tarball.size} vs ${B.manifest.tarball.size}`);
}

// 3. Every packaged path and per-file fingerprint must match.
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
  a: { dir: A.dir, tgz: A.tgz, sha256: A.manifest.tarball.sha256, files: A.manifest.files.length, diskVerified: true },
  b: { dir: B.dir, tgz: B.tgz, sha256: B.manifest.tarball.sha256, files: B.manifest.files.length, diskVerified: true },
  toolchain: { a: A.manifest.toolchain, b: B.manifest.toolchain },
  problems,
  verdict: 'PASS',
};

// 4. Negative self-test: a tampered copy must fail, and that must fail the run.
if (selfTest) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp03-verify-'));
  try {
    const copy = path.join(tmp, 'build');
    fs.mkdirSync(copy);
    fs.copyFileSync(path.join(A.dir, 'manifest.json'), path.join(copy, 'manifest.json'));
    fs.copyFileSync(A.tgzPath, path.join(copy, A.tgz));
    const clean = diskProblems(load(copy));
    const buf = fs.readFileSync(path.join(copy, A.tgz));
    buf[buf.length - 1] = buf[buf.length - 1] ^ 0x01;
    fs.writeFileSync(path.join(copy, A.tgz), buf);
    const tampered = diskProblems(load(copy));
    result.selfTest = {
      unchangedCopy: clean.length === 0 ? 'PASS' : 'FAIL',
      flippedByte: tampered.length === 0 ? 'FAIL' : 'PASS',
      expectedFailure: tampered[0] ?? null,
      tempDirCleaned: false,
    };
    if (result.selfTest.unchangedCopy !== 'PASS' || result.selfTest.flippedByte !== 'PASS') {
      problems.push('self-test failed: tamper detection did not behave as required');
    }
  } catch (e) {
    result.selfTest = { unchangedCopy: 'FAIL', flippedByte: 'FAIL', error: String(e) };
    problems.push(`self-test errored: ${String(e)}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    result.selfTest.tempDirCleaned = !fs.existsSync(tmp);
  }
}

result.verdict = problems.length === 0 ? 'PASS' : 'FAIL';
console.log(JSON.stringify(result, null, 2));
process.exit(problems.length === 0 ? 0 : 1);
