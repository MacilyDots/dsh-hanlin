// AMC-5：结构化事件采集。默认关闭；只采集有客观来源的元数据，不采集正文/凭据。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const sha = (v) => crypto.createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex')
const ALLOWED = new Set(['tool/result', 'tool/error', 'compaction/start', 'compaction/end', 'turn/end'])
const MAX_BYTES = 512 * 1024

export function createEventCollector({ file, fsImpl = fs, now = Date.now, maxEvents = 1000 } = {}) {
  if (typeof file !== 'string' || !file) throw new Error('AMC event collector 需要文件路径')
  const dir = path.dirname(file)
  fsImpl.mkdirSync(dir, { recursive: true })
  let rows = []
  try {
    rows = fsImpl.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)).slice(-maxEvents)
  } catch { rows = [] }
  const seen = new Set(rows.map((r) => r.id))
  let closed = false

  function sanitize(session, event) {
    const sid = session?.id ?? null
    const seq = Number.isSafeInteger(event?.seq) ? event.seq : null
    const type = String(event?.type ?? '')
    if (!sid || seq === null || !ALLOWED.has(type)) return null
    const tool = event?.tool?.name ?? event?.name ?? event?.toolName ?? null
    const status = event?.status ?? event?.result?.status ?? null
    const exitCode = Number.isSafeInteger(event?.exitCode) ? event.exitCode
      : Number.isSafeInteger(event?.result?.exitCode) ? event.result.exitCode : null
    const errorCode = event?.error?.code ?? event?.result?.error?.code ?? null
    // 只保存摘要/哈希，不保存 tool 输出或用户/模型正文。
    const rawDigest = event?.result === undefined ? null : sha(event.result).slice(0, 32)
    return {
      schema: 'amc-event-v1', id: null, sessionId: sid, seq, type, at: now(),
      tool: typeof tool === 'string' ? tool.slice(0, 80) : null,
      status: typeof status === 'string' ? status.slice(0, 40) : null,
      exitCode, errorCode: typeof errorCode === 'string' ? errorCode.slice(0, 80) : null,
      resultDigest: rawDigest,
    }
  }

  function observe(session, event) {
    if (closed) return { ok: false, code: 'CLOSED' }
    const row = sanitize(session, event)
    if (!row) return { ok: false, code: 'IGNORED' }
    row.id = `amc-evt-${sha([row.sessionId, row.seq, row.type, row.tool, row.status, row.errorCode]).slice(0, 20)}`
    if (seen.has(row.id)) return { ok: true, duplicate: true, event: row }
    seen.add(row.id)
    rows.push(row)
    rows = rows.slice(-maxEvents)
    let text = rows.map((r) => JSON.stringify(r)).join('\n') + '\n'
    while (Buffer.byteLength(text, 'utf8') > MAX_BYTES && rows.length > 1) {
      rows.shift(); text = rows.map((r) => JSON.stringify(r)).join('\n') + '\n'
    }
    const tmp = `${file}.${crypto.randomUUID()}.tmp`
    fsImpl.writeFileSync(tmp, text, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    fsImpl.renameSync(tmp, file)
    return { ok: true, event: row }
  }

  return {
    observe,
    list() { return [...rows] },
    close() { closed = true },
    stats() { return { events: rows.length, bytes: Buffer.byteLength(rows.map((r) => JSON.stringify(r)).join('\n'), 'utf8') } },
  }
}
