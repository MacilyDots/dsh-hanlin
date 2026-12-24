#!/usr/bin/env node
// Deterministic package build for dsh-hanlin.
//
// Reproducibility rules enforced here (and recorded in dist/manifest.json):
//   1. File set comes only from package.json "files" (no globbing of the repo).
//   2. Every text file is normalized to LF before packing; the archive never
//      depends on the checkout's core.autocrlf / core.eol.
//   3. Entries are sorted by path; uid/gid are 0, mode is 0644, mtime is a
//      fixed epoch; gzip level is fixed. The tarball name is
//      dist/<name>-<version>.tgz and every entry lives under "package/".
//
// Usage: node scripts/build-package.mjs [--out <dir>]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

const npmVersion = (() => { try { return execSync('npm --version', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return null } })();
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const outFlag = process.argv.indexOf('--out');
const OUT = path.resolve(ROOT, outFlag !== -1 ? process.argv[outFlag + 1] : 'dist');

const TEXT_EXT = new Set(['.mjs', '.js', '.cjs', '.json', '.md', '.yml', '.yaml', '.svg', '.txt', '.html', '.cmd', '.ps1']);
const FIXED_MTIME = 499162500; // 1985-10-26T08:15:00Z, the npm tarball epoch
const MODE = 0o644;
const GZIP_LEVEL = 9;

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();

function expand(pattern) {
  const normalized = pattern.replace(/\\/g, '/');
  if (!normalized.includes('*')) return [normalized];
  const dir = path.posix.dirname(normalized);
  const base = path.posix.basename(normalized);
  const re = new RegExp('^' + base.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*') + '$');
  const absDir = path.join(ROOT, dir);
  if (!fs.existsSync(absDir)) throw new Error(`files entry directory missing: ${dir}`);
  return fs
    .readdirSync(absDir, { withFileTypes: true })
    .filter((e) => e.isFile() && re.test(e.name))
    .map((e) => path.posix.join(dir, e.name));
}

const isText = (rel, buf) => {
  const ext = path.extname(rel).toLowerCase();
  if (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.gif' || ext === '.ico') return false;
  if (buf.includes(0)) return false;
  return TEXT_EXT.has(ext) || path.basename(rel) === 'LICENSE';
};

function normalize(rel, buf) {
  if (!isText(rel, buf)) return { buf, normalized: false, crlf: 0 };
  const crlf = (buf.toString('utf8').match(/\r\n/g) ?? []).length;
  if (crlf === 0) return { buf, normalized: false, crlf: 0 };
  return { buf: Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8'), normalized: true, crlf };
}

function writeString(header, offset, length, value) {
  const b = Buffer.from(value, 'utf8');
  if (b.length > length) throw new Error(`field overflow: ${value}`);
  b.copy(header, offset);
}

function writeOctal(header, offset, length, value) {
  const s = value.toString(8).padStart(length - 1, '0') + '\0';
  writeString(header, offset, length, s);
}

function tarHeader(name, size) {
  const h = Buffer.alloc(512, 0);
  writeString(h, 0, 100, name);
  writeOctal(h, 100, 8, MODE);
  writeOctal(h, 108, 8, 0);
  writeOctal(h, 116, 8, 0);
  writeOctal(h, 124, 12, size);
  writeOctal(h, 136, 12, FIXED_MTIME);
  writeString(h, 148, 8, '        ');
  h[156] = 0x30; // '0' regular file
  writeString(h, 257, 6, 'ustar\0');
  writeString(h, 263, 2, '00');
  writeString(h, 265, 32, '');
  writeString(h, 297, 32, '');
  writeOctal(h, 329, 8, 0);
  writeOctal(h, 337, 8, 0);
  writeString(h, 345, 155, '');
  let sum = 0;
  for (const byte of h) sum += byte;
  writeString(h, 148, 8, sum.toString(8).padStart(6, '0') + '\0 ');
  return h;
}

function pad512(buf) {
  const rem = buf.length % 512;
  return rem === 0 ? Buffer.alloc(0) : Buffer.alloc(512 - rem, 0);
}

// --- collect + normalize -------------------------------------------------
const rels = [...new Set([...pkg.files.flatMap(expand), 'package.json'])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
const entries = [];
for (const rel of rels) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) throw new Error(`missing packaged file: ${rel}`);
  const raw = fs.readFileSync(abs);
  const { buf, normalized, crlf } = normalize(rel, raw);
  entries.push({ rel, buf, normalized, crlf, size: buf.length, sha256: sha256(buf) });
}

// --- tar -----------------------------------------------------------------
const chunks = [];
for (const e of entries) {
  chunks.push(tarHeader(`package/${e.rel}`, e.size));
  chunks.push(e.buf);
  chunks.push(pad512(e.buf));
}
chunks.push(Buffer.alloc(1024, 0)); // end-of-archive
const tar = Buffer.concat(chunks);
const tgz = zlib.gzipSync(tar, { level: GZIP_LEVEL });

// --- write ---------------------------------------------------------------
fs.mkdirSync(OUT, { recursive: true });
const tgzName = `${pkg.name}-${pkg.version}.tgz`;
const tgzPath = path.join(OUT, tgzName);
fs.writeFileSync(tgzPath, tgz);

const manifest = {
  schemaVersion: 1,
  package: { name: pkg.name, version: pkg.version },
  toolchain: { node: process.version, npm: npmVersion },
  rules: {
    fileSource: 'package.json files',
    lineEnding: 'text files normalized to LF at pack time',
    entryOrder: 'path sort (bytewise)',
    mode: '0644',
    uidGid: 0,
    mtime: FIXED_MTIME,
    gzipLevel: GZIP_LEVEL,
    tarballPrefix: 'package/',
  },
  tarball: { file: tgzName, size: tgz.length, sha256: sha256(tgz) },
  files: entries.map((e) => ({ path: e.rel, size: e.size, sha256: e.sha256, crlfNormalized: e.normalized, crlfPairs: e.crlf })),
};
fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify({ tarball: tgzPath, sha256: manifest.tarball.sha256, files: entries.length, normalized: entries.filter((e) => e.normalized).length }, null, 2));
