#!/usr/bin/env node
// 跨平台测试入口：逐个执行 tests/*.mjs 断言脚本。
// 现有测试是独立 node 脚本（assert + process.exit），不是 node:test 格式，
// 所以 `node --test` 不会跑到它们。这里显式逐个 spawn，遇非零立即退出。
//
// 用法:
//   npm test
//   node scripts/run-tests.mjs
//
// 可选环境变量:
//   DSH_TEST_PACKAGE   传给 tests/packaged-boot.mjs 的安装目录
//   DSH_CORDIS_PATH    cordis 提取物路径（v011-regression 需要）
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const testsDir = path.join(root, 'tests')
const files = fs.readdirSync(testsDir).filter((f) => f.endsWith('.mjs')).sort()

let passed = 0
const failed = []
const skipped = []
for (const f of files) {
  // packaged-boot 需要一个已解包的目录；没有 DSH_TEST_PACKAGE 时跳过，
  // 成包启动由 VERIFY 脚本在双构建之后单独执行。
  if (f === 'packaged-boot.mjs' && !process.env.DSH_TEST_PACKAGE) {
    skipped.push(f)
    continue
  }
  // v011-regression 需要官方 cordis 提取物；没有 DSH_CORDIS_PATH 时跳过。
  if (f === 'v011-regression.mjs' && !process.env.DSH_CORDIS_PATH) {
    skipped.push(f)
    continue
  }
  const args = []
  if (f === 'packaged-boot.mjs') args.push(process.env.DSH_TEST_PACKAGE)
  const r = spawnSync(process.execPath, [path.join(testsDir, f), ...args], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env },
  })
  if (r.status === 0) passed += 1
  else {
    failed.push(f)
    // 遇第一个失败立即停：测试之间有共享文件锁语义，继续跑只会产生噪音。
    break
  }
}

console.log(`\n${passed}/${files.length - skipped.length} passed`)
if (skipped.length) console.log(`skipped (需外部参数): ${skipped.join(', ')}`)
if (failed.length) {
  console.error(`failed: ${failed.join(', ')}`)
  process.exit(1)
}
