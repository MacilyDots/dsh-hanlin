#!/usr/bin/env node
// Reconcile a built (or published) tarball against a Git tag.
//
// usage: node scripts/reconcile-release.mjs <repoDir> <tag> <tarball> <outJson>
//
// Text files are compared both raw and with CRLF normalized to LF; binary
// files (NUL bytes or image extensions) are compared raw only and never given
// a line-ending verdict. This keeps the release reconciliation honest about
// the 35-file CRLF difference it was written to explain.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const [repo, tag, tarball, outJson] = process.argv.slice(2);
if (!repo || !tag || !tarball) {
  console.error('usage: node scripts/reconcile-release.mjs <repoDir> <tag> <tarball> <outJson>');
  process.exit(2);
}
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();
const BINARY_EXT = /\.(png|jpe?g|gif|ico|zip|gz|tgz|woff2?|ttf|otf|pdf)$/i;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp03-reconcile-'));
try {
  execFileSync('tar', ['-xzf', tarball, '-C', tmp], { stdio: 'ignore' });
  const pkgDir = path.join(tmp, 'package');
  const walk = (dir, rel) => {
    const out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) out.push(...walk(path.join(dir, e.name), r));
      else out.push(r);
    }
    return out;
  };
  const pkgFiles = walk(pkgDir, '').sort();
  const gitFiles = execFileSync('git', ['-C', repo, 'ls-tree', '-r', '--name-only', tag], { encoding: 'utf8' })
    .split('\n').filter(Boolean);

  const rows = [];
  for (const p of pkgFiles) {
    const buf = fs.readFileSync(path.join(pkgDir, p));
    const binary = BINARY_EXT.test(p) || buf.includes(0);
    const text = binary ? null : buf.toString('utf8');
    const crlf = binary ? null : (text.match(/\r\n/g) ?? []).length;
    const lf = binary ? null : (text.match(/(?<!\r)\n/g) ?? []).length;
    let gitSha = null;
    let rawEqual = null;
    let normalizedEqual = null;
    if (gitFiles.includes(p)) {
      const gitBuf = execFileSync('git', ['-C', repo, 'show', `${tag}:${p}`]);
      gitSha = sha256(gitBuf);
      rawEqual = gitSha === sha256(buf);
      normalizedEqual = binary ? null : gitSha === sha256(Buffer.from(text.replace(/\r\n/g, '\n'), 'utf8'));
    }
    rows.push({ path: p, size: buf.length, sha256: sha256(buf), binary, crlfPairs: crlf, lfPairs: lf, inGit: gitFiles.includes(p), gitSha, rawEqual, normalizedEqual });
  }
  const tgzBuf = fs.readFileSync(tarball);
  const textRows = rows.filter((r) => !r.binary);
  const report = {
    tag,
    tarball: { path: path.resolve(tarball), size: tgzBuf.length, sha256: sha256(tgzBuf) },
    packageFiles: pkgFiles.length,
    binaryFiles: rows.filter((r) => r.binary).length,
    textFiles: textRows.length,
    gitFiles: gitFiles.length,
    inBoth: rows.filter((r) => r.inGit).length,
    rawEqual: rows.filter((r) => r.rawEqual === true).length,
    normalizedEqual: textRows.filter((r) => r.normalizedEqual === true).length,
    rawEqualText: textRows.filter((r) => r.rawEqual === true).length,
    rawEqualBinary: rows.filter((r) => r.binary && r.rawEqual === true).length,
    packageOnly: rows.filter((r) => !r.inGit).map((r) => r.path),
    gitOnly: gitFiles.filter((p) => !pkgFiles.includes(p)),
    diffs: rows.filter((r) => r.rawEqual === false).map((r) => ({
      path: r.path, binary: r.binary, size: r.size, crlfPairs: r.crlfPairs,
      builtSha256: r.sha256, gitSha256: r.gitSha, normalizedEqual: r.normalizedEqual,
    })),
    rows,
  };
  if (outJson) fs.writeFileSync(outJson, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({
    tag: report.tag, tarball: report.tarball, packageFiles: report.packageFiles,
    binaryFiles: report.binaryFiles, textFiles: report.textFiles,
    inBoth: report.inBoth, rawEqual: report.rawEqual, normalizedEqual: report.normalizedEqual,
    rawEqualText: report.rawEqualText, rawEqualBinary: report.rawEqualBinary,
    diffs: report.diffs.map((d) => d.path), packageOnly: report.packageOnly.length, gitOnly: report.gitOnly.length,
  }, null, 2));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
