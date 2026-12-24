// Isolated management interface for dsh-hanlin. No HTTP server, no credentials.
// Write commands require --confirm; import/restore requires --maintenance.
// The CLI never falls back to cwd for the data directory.
import fs from 'node:fs'
import path from 'node:path'
import { openMemoryStore, openExperienceStore, checkMemory, userGate, maintenanceGate, currentView, queryBitemporal, compileProjectBrief } from '../core/index.mjs'

const argv = process.argv.slice(2)
const get = (name, fallback = null) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? (argv[i + 1] ?? fallback) : fallback
}
const has = (name) => argv.includes(`--${name}`)
const command = argv[0]
const inlineDataDir = argv.find((arg) => arg.startsWith('--data-dir='))
const dataDirRaw = inlineDataDir ? inlineDataDir.slice('--data-dir='.length) : get('data-dir')
const out = { command, dataDir: dataDirRaw ? path.resolve(dataDirRaw) : null, ok: false }
const WRITE_COMMANDS = new Set(['add', 'verify', 'lock', 'unlock', 'supersede', 'archive', 'reject', 'restore', 'import'])
const COMMANDS = {
  help: '本帮助', status: '库状态', list: '列出条目（--all 含非当前视图）',
  detail: '按 --id 查看条目', 'as-of': '按时点查询（--at --mode）',
  add: '新增（--layer --kind --content --project-id --confirm）',
  verify: '审核生效（--id --confirm）', reject: '拒绝候选（--id --reason --confirm）',
  restore: '提议恢复历史条目（--id --reason --confirm）',
  supersede: '版本替代（--id --content --confirm）',
  lock: '锁定（--id --confirm）', unlock: '解锁（--id --confirm）',
  archive: '归档（--id --confirm）', checkup: '只读体检（重复/过期/冲突）',
  brief: '只读预览项目现行简报（--project）',
  vpe: '经验库状态（行数/审计/暂停原因）',
  import: '维护态导入快照（--file --maintenance --confirm --maintenance-token）',
}

function lockHint() {
  return '运行中的 DSH 持有翰林写锁。请在顶部「翰林」Tab 中管理，或完全退出 DSH 后重试离线 CLI。'
}

if (command === 'help' || command === '--help' || has('help') || argv.length === 0) {
  console.log(JSON.stringify({
    ok: true, usage: 'node tools/manage.mjs <command> --data-dir <绝对路径> [选项]',
    commands: COMMANDS, note: '写命令必须带 --confirm；import/restore 需维护态授权。无 --data-dir 时只显示帮助。',
  }, null, 2))
  process.exitCode = 0
} else if (!dataDirRaw) {
  out.error = '缺少 --data-dir。'
  out.hint = 'CLI 不默认使用 cwd。请传入目标 profile 的 dataDir；运行中的 DSH 请使用「翰林」Tab。'
  console.log(JSON.stringify(out, null, 2))
  process.exitCode = 2
} else if (!path.isAbsolute(dataDirRaw)) {
  out.error = 'dataDir 必须是绝对路径。'
  out.hint = 'CLI 不解析相对路径为 cwd；请传入绝对路径。'
  console.log(JSON.stringify(out, null, 2))
  process.exitCode = 2
} else {
  run()
}

function run() {
  let store
  try {
    if (!WRITE_COMMANDS.has(command) && !fs.existsSync(out.dataDir)) {
      out.error = `数据目录不存在：${out.dataDir}`
      out.hint = '只读命令不创建目录；请检查 --data-dir 或先运行一次写命令。'
      console.log(JSON.stringify(out, null, 2))
      process.exitCode = 1
      return
    }
    // WP2：brief 是纯离线只读预览 —— 直接读 memory.json 快照，不开写锁、不建目录、不写任何文件。
    if (command === 'brief') {
      const projectId = get('project')
      if (!projectId) throw new Error('brief requires --project <projectId>')
      const raw = fs.readFileSync(path.join(out.dataDir, 'memory.json'), 'utf8')
      const snapshot = JSON.parse(raw)
      const entries = Array.isArray(snapshot?.entries) ? snapshot.entries : []
      const nowRaw = get('now')
      const briefNow = nowRaw === null ? Date.now() : Number(nowRaw)
      out.result = { ...compileProjectBrief(entries, { projectId, now: briefNow }), readOnly: true }
      out.ok = out.result?.ok !== false
      console.log(JSON.stringify(out, null, 2))
      process.exitCode = out.ok ? 0 : 1
      return
    }
    if (WRITE_COMMANDS.has(command)) fs.mkdirSync(out.dataDir, { recursive: true })
    const expectedToken = process.env.HANLIN_MAINTENANCE_TOKEN
    const maintenanceAuthorized = has('maintenance') && has('confirm')
      && typeof expectedToken === 'string' && expectedToken.length > 0
      && get('maintenance-token') === expectedToken
    const gate = maintenanceAuthorized ? maintenanceGate({ source: 'hanlin-cli-maintenance' }) : userGate({ source: 'hanlin-cli', confirmed: has('confirm') })
    store = openMemoryStore({ file: path.join(out.dataDir, 'memory.json'), gate })

    if (command === 'status') out.result = store.snapshot()
    else if (command === 'add') {
      if (!has('confirm')) throw new Error('add requires --confirm')
      out.result = store.add({
        layer: get('layer', 'M2'), kind: get('kind', 'Fact'), content: get('content'),
        projectId: get('project-id'), title: get('title'), scope: get('scope'),
      }, { gate })
    }
    else if (command === 'list') out.result = (has('all') ? store.all() : currentView(store.all())).slice(0, Number(get('limit', 50)))
    else if (command === 'detail') out.result = store.all().find((e) => e.id === get('id')) ?? null
    else if (command === 'as-of') out.result = queryBitemporal(store.all(), { t: Number(get('at')), mode: get('mode', 'effective') })
    else if (command === 'verify') {
      if (!has('confirm')) throw new Error('verify requires --confirm')
      out.result = store.verify(get('id'), { reason: get('reason', 'cli confirm') })
    } else if (command === 'lock' || command === 'unlock') {
      if (!has('confirm')) throw new Error(`${command} requires --confirm`)
      out.result = store.setLock(get('id'), command === 'lock', { reason: get('reason', 'cli lock') })
    } else if (command === 'supersede') {
      if (!has('confirm')) throw new Error('supersede requires --confirm')
      out.result = store.supersede(get('id'), { layer: 'M2', kind: 'Fact', content: get('content') }, { reason: get('reason', 'cli supersede') })
    } else if (command === 'archive') {
      if (!has('confirm')) throw new Error('archive requires --confirm')
      out.result = store.archive(get('id'), { reason: get('reason', 'cli archive') })
    } else if (command === 'reject') {
      if (!has('confirm')) throw new Error('reject requires --confirm')
      out.result = store.reject(get('id'), { reason: get('reason', 'cli reject') })
    } else if (command === 'restore') {
      if (!has('confirm')) throw new Error('restore requires --confirm')
      const target = store.all().find((e) => e.id === get('id'))
      if (!target) throw new Error('NOT_FOUND')
      out.result = store.add({
        layer: target.layer, kind: target.kind ?? target.type, title: target.title,
        content: get('content') ?? target.content, projectId: target.projectId, scope: target.scope,
      }, { gate, restoreOf: target.id, reason: get('reason', 'cli restore') })
    } else if (command === 'checkup') {
      out.result = checkMemory(store, { now: Date.now(), isAllowed: () => true })
    } else if (command === 'vpe') {
      const exp = openExperienceStore({ file: path.join(out.dataDir, 'experience.json'), gate })
      try { out.result = exp.state() } finally { exp.close() }
    } else if (command === 'import') {
      if (!maintenanceAuthorized) throw new Error('import requires --maintenance --confirm and a matching maintenance token')
      out.result = store.importSnapshot(JSON.parse(fs.readFileSync(get('file'), 'utf8')))
    } else throw new Error(`unknown command: ${command}`)

    out.ok = out.result?.ok !== false
    if (out.result?.code === 'LOCK_HELD' || /LOCK_HELD|活跃写者/.test(String(out.result?.error ?? ''))) {
      out.ok = false
      out.code = 'LOCK_HELD'
      out.error = out.result?.error ?? '记忆空间已有活跃写者'
      out.hint = lockHint()
    }
  } catch (e) {
    out.error = String(e?.message ?? e)
    if (/LOCK_HELD|活跃写者/.test(out.error)) {
      out.code = 'LOCK_HELD'
      out.hint = lockHint()
    }
  } finally {
    try { store?.close() } catch {}
  }

  console.log(JSON.stringify(out, null, 2))
  process.exitCode = out.ok ? 0 : 1
}
