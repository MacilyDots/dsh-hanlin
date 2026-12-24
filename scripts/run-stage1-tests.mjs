#!/usr/bin/env node
// Stage-one dedicated matrix: short-lock semantics, two-process races, standalone
// security and real child-process lifecycle. No model, network or Python is used.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dir = path.join(root, 'tests', 'stage1')
const files = fs.readdirSync(dir).filter((name) => name.endsWith('.test.mjs')).sort()
let passed = 0
const failed = []
for (const file of files) {
  const result = spawnSync(process.execPath, [path.join(dir, file)], { cwd: root, stdio: 'inherit', env: { ...process.env } })
  if (result.status === 0) passed += 1
  else { failed.push(file); break }
}
console.log(JSON.stringify({ suite: 'stage1-dedicated', status: failed.length ? 'FAIL' : 'PASS', passed, total: files.length, failed }, null, 2))
process.exit(failed.length ? 1 : 0)
