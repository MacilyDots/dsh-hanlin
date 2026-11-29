// 任务级客观判定器：只看产物文本，不调用模型。
import fs from 'node:fs'
import path from 'node:path'

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export function gradeText(task, text) {
  const checks = []
  for (const needle of task.expectAll ?? []) checks.push({ kind: 'all', needle, pass: String(text).includes(needle) })
  for (const needle of task.expectNone ?? []) {
    // 负向词按标识符边界匹配，避免 UNVERIFIED 误命中 VERIFIED。
    const re = new RegExp(`(^|[^A-Za-z0-9_])${escapeRe(needle)}([^A-Za-z0-9_]|$)`)
    checks.push({ kind: 'none', needle, pass: !re.test(String(text)) })
  }
  return { id: task.id, group: task.group, pass: checks.every((c) => c.pass), checks }
}

export function gradeArtifact(task, dir) {
  const file = path.join(dir, task.artifact)
  if (!fs.existsSync(file)) return { id: task.id, group: task.group, pass: false, checks: [{ kind: 'exists', pass: false }] }
  return gradeText(task, fs.readFileSync(file, 'utf8'))
}

export function loadTaskBank(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}
